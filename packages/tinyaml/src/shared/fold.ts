// Shared by js-yaml 4, js-yaml 5 and @std/yaml. Only js-yaml 5 treats tabs as indentation.

// YAML 1.1 readers take these as booleans.
export const COMPAT = /^(?:[yYnN]|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF)$/;

const indented = (line: string, tabs: boolean) => line[0] === " " || (tabs && line[0] === "\t");

// Greedy: the longest piece within width, else the shortest one over it.
// Breaks never leave a line starting with a space, which would read as more-indented.
function foldLine(line: string, width: number, tabs: boolean): string {
  if (line.length <= width || indented(line, tabs)) return line;
  let start = 0;
  let curr = 0;
  let result = "";
  const spaces = tabs ? / [^ \t]/g : / [^ ]/g;
  while (spaces.test(line)) {
    const index = spaces.lastIndex - 2;
    if (index - start > width) {
      const end = curr > start ? curr : index;
      result += `${line.slice(start, end)}\n`;
      start = end + 1;
    }
    curr = index;
  }
  return (
    result +
    (line.length - start > width && curr > start
      ? `${line.slice(start, curr)}\n${line.slice(curr + 1)}`
      : line.slice(start))
  );
}

// In folded style k line breaks read back as k-1, except next to more-indented
// lines and at the start, so those get no extra break.
export function fold(text: string, width: number, tabs = false): string {
  if (!text.includes("\n")) return foldLine(text, width, tabs);
  let result = "";
  let prevIndented = true;
  const lines = /(\n+|^)([^\n]*)/g;
  for (let match; (match = lines.exec(text));) {
    const line = match[2]!;
    const more = indented(line, tabs);
    result +=
      match[1]! + (!prevIndented && !more && line ? "\n" : "") + foldLine(line, width, tabs);
    prevIndented = more;
  }
  return result;
}
