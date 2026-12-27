import * as vscode from "vscode";
import type { format as astyleFormat } from "astyle";

let format: typeof astyleFormat | undefined;

/**
 * Loads astyle on first use. Its loader calls fetch() on a file path when streaming
 * compilation is available, which fails in Node 18+, so streaming is hidden while it loads.
 */
const loadAstyle = (): typeof astyleFormat => {
  if (format === undefined) {
    const wasm = (globalThis as any).WebAssembly;
    const streaming = wasm.instantiateStreaming;
    wasm.instantiateStreaming = undefined;
    try {
      format = require("astyle").format as typeof astyleFormat;
    } finally {
      wasm.instantiateStreaming = streaming;
    }
  }
  return format;
};

/** Splits code into tokens without the whitespace between them; strings are kept as they are. */
const tokenize = (code: string) =>
  (code.match(/"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\/\/.*|\/\*[\s\S]*?\*\/|\w+|\S/g) || []).map((token) =>
    /^\/[/*]/.test(token) ? token.replace(/\s+/g, "") : token
  );

/** True when both texts differ only in whitespace. */
const isSameCode = (a: string, b: string) => {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  return tokensA.length === tokensB.length && tokensA.every((token, i) => token === tokensB[i]);
};

interface RegexCodeFix {
  expr: RegExp;
  replacement: string;
}

const beforeFix: RegexCodeFix[] = [
  { expr: /(^[ \t]+#|^#)/gm, replacement: "//pawnd_tag_hash_$1" },
  { expr: /\f|\v|\t*(new|static|const)\s*\n\s*((.|\s)*?)\s*;/gm, replacement: "$1 $2;" },
  { expr: /case\s*(\S*)\s*:\s*(\w+\s*.*;)/gm, replacement: "case $1pawnd_switch_case_signle_line$2" },
  { expr: /extract\s*(.*)->\s*(.*?);/gm, replacement: "pawnd_sscanf_extract_$1___$2___" },
  { expr: /([^\s:]):([^\s:])(?=(?:[^"]*"[^"]*")*[^"]*$)/gm, replacement: "$1pawnd_tag_semicolon$2" },
  { expr: /([^\s:])::([^\s:])(?=(?:[^"]*"[^"]*")*[^"]*$)/gm, replacement: "$1pawnd_tag_two_semicolon$2" },
  { expr: /([^\s:])@([^\s:])(?=(?:[^"]*"[^"]*")*[^"]*$)/gm, replacement: "$1pawnd_tag_at$2" },
  { expr: /\bconst\b/gm, replacement: "pawnd_tag_const" },
];

const afterFix: RegexCodeFix[] = [
  { expr: /\bpawnd_tag_const\b/gm, replacement: "const" },
  { expr: /case(.*)pawnd_switch_case_signle_line/gm, replacement: "case$1: " },
  { expr: /pawnd_sscanf_extract_(.*?)___(.*?)___/gm, replacement: "extract $1-> $2;" },
  { expr: /pawnd_tag_semicolon/gm, replacement: ":" },
  { expr: /pawnd_tag_two_semicolon/gm, replacement: "::" },
  { expr: /pawnd_tag_at/gm, replacement: "@" },
  { expr: />(\s+)\nhook/gm, replacement: ">\nhook" },
  { expr: /static(\s+)const/gm, replacement: "static const" },
  { expr: /\.\s\./gm, replacement: ".." },
  { expr: /^[ \t]+\/\/pawnd_tag_hash_|^\/\/pawnd_tag_hash_/gm, replacement: "" },
  { expr: /CMD(.*):\r\n(.*)\(/gim, replacement: "CMD$1:$2(" },
  { expr: /CMD(.*):\n(.*)\(/gim, replacement: "CMD$1:$2(" },
  { expr: /\b(static|const|new) (\w+):[ \t]+/gm, replacement: "$1 $2:" },
];

const formatPawn = async (content: string) => {
  const original = content;
  const brace_style = vscode.workspace.getConfiguration().get("pawn.language.brace_style") as
    | "Allman"
    | "Attach"
    | "K&R"
    | "Stroustrup"
    | "Google"
    | null;

  for (const key in beforeFix) {
    const element = beforeFix[key];
    content = content.replace(element.expr, element.replacement);
  }

  const style = () => {
    if (brace_style === "Allman") return "allman";
    else if (brace_style === "K&R") return "kr";
    else if (brace_style === "Stroustrup") return "stroustrup";
    else if (brace_style === "Google") return "google";
    else return "allman";
  };

  // "Attach" only fixes indentation (tabs) and brace placement; alignment and spacing stay as written.
  const attachConfig = [
    "--style=attach",
    "--indent=force-tab",
    "--indent-switches",
    "--indent-col1-comments",
    "--indent-after-parens",
    "--keep-one-line-blocks",
    "--keep-one-line-statements",
    "--attach-return-type",
  ];

  const defaultConfig = [
    `--style=${style()}`,
    "--indent-switches",
    "--indent-preproc-define",
    "--indent-col1-comments",
    "--indent-preproc-block",
    "--indent-after-parens",
    "--pad-comma",
    "--pad-oper",
    "--unpad-paren",
    "--pad-header",
    "--attach-return-type",
  ];

  const formatterConfig = brace_style === "Attach" ? attachConfig : defaultConfig;
  content = await loadAstyle()(content, formatterConfig.join(" "));
  for (const key in afterFix) {
    const element = afterFix[key];
    content = content.replace(element.expr, element.replacement);
  }
  if (!isSameCode(original, content)) {
    vscode.window.showWarningMessage("Pawn: formatting would change the code, so the file was left as it is.");
    return original;
  }
  return content;
};

const PawnDocumentFormattingEditProvider = {
  async provideDocumentFormattingEdits(document: vscode.TextDocument) {
    const edits: vscode.TextEdit[] = [];
    let content = document.getText();
    content = await formatPawn(content);
    const range = new vscode.Range(new vscode.Position(0, 0), document.lineAt(document.lineCount - 1).range.end);
    edits.push(new vscode.TextEdit(range, content));
    return edits;
  },
  async provideDocumentRangeFormattingEdits(document: vscode.TextDocument, range: vscode.Range) {
    // A fragment alone has no surrounding blocks to take the indentation from, so the whole file
    // is formatted and only the selected lines are used. That needs lines to stay where they were.
    const before = document.getText().split(/\r?\n/);
    const after = (await formatPawn(document.getText())).split(/\r?\n/);
    if (before.length !== after.length) {
      vscode.window.showInformationMessage("Pawn: this file needs formatting as a whole (Format Document).");
      return [];
    }
    const edits: vscode.TextEdit[] = [];
    for (let line = range.start.line; line <= range.end.line; line++) {
      if (before[line] !== after[line]) edits.push(new vscode.TextEdit(document.lineAt(line).range, after[line]));
    }
    return edits;
  },
};

export default PawnDocumentFormattingEditProvider;
