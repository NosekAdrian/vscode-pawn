import { MarkupContent, MarkupKind } from "vscode-languageserver";

export const markdown = (value: string): MarkupContent => ({ kind: MarkupKind.Markdown, value });

/** Rewrites the XML tags used by the open.mp includes to their JavaDoc counterparts. */
const xmlToJavaDoc = (text: string) =>
  text
    .replace(/<library[^>]*>[\s\S]*?<\/library>|<seealso[^>]*\/?>|<\/seealso>/g, "")
    .replace(/<param name="([^"]*)">/g, "\n@param $1 ")
    .replace(/<returns>/g, "\n@return ")
    .replace(/<(summary|remarks)>|<\/(summary|remarks|param|returns)>|<br\s*\/?>/g, "\n\n")
    .replace(/<\/?c>/g, "`")
    .replace(/<\/?(b|em|i|u|a|p|ul|li|paramref|format)\b[^>]*>/g, "");

/** Turns a raw block comment into Markdown: plain paragraphs, then a list of parameters, then the result. */
export const formatDoc = (raw: string): string => {
  const start = raw.indexOf("/*");
  if (start === -1) return "";
  const body = raw
    .slice(start)
    .replace(/^\/\*+/, "")
    .replace(/\*+\/[\s\S]*$/, "")
    .replace(/\r/g, "")
    .replace(/^[ \t]*\*(?!\*)[ \t]?/gm, "");

  const text: string[] = [];
  const params: string[] = [];
  const returns: string[] = [];
  let target = text;
  let joinNext = false;

  for (const rawLine of xmlToJavaDoc(body).split("\n")) {
    const line = rawLine.trim();
    const param = /^@param\s+(\S+)\s*(.*)$/.exec(line);
    const result = /^@returns?\b\s*(.*)$/.exec(line);
    if (param) {
      target = params;
      params.push(`- \`${param[1]}\`: ${param[2].trim()}`);
      joinNext = true;
    } else if (result) {
      target = returns;
      returns.push(result[1].trim());
      joinNext = true;
    } else if (line === "") {
      // A blank line ends the paragraph; text after a finished tag is a description again.
      if (target === params) target = text;
      joinNext = false;
    } else if (joinNext && !/^([-*]|\d+\.)\s/.test(line)) {
      // A wrapped line continues the previous one.
      target[target.length - 1] = `${target[target.length - 1]} ${line}`.trim();
    } else {
      target.push(line);
      joinNext = true;
    }
  }

  const sections = [text.join("\n\n"), params.join("\n")];
  const result = returns.filter((line) => line !== "").join("\n\n");
  if (result !== "") sections.push(`**Returns:** ${result}`);
  return sections.filter((section) => section !== "").join("\n\n");
};
