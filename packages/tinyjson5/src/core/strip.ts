// strip-json-comments' state machine, which tracks double-quoted strings and
// nothing else, as one pass that jumps from one quote or slash to the next.
// strip-json-comments 3 is the default; the mode picks 2 or 5 where they
// differ: 2 sees a quote as escaped by exactly one backslash, and 5 blanks
// every character but ASCII spaces, tabs and line breaks, keeps a comment
// that never ends, and can blank trailing commas.
import { setMode, strip2, strip5, type Mode } from "./mode.ts";

export function strip(
  text: string,
  whitespace: unknown,
  trailingCommas: unknown,
  mode: Mode,
): string {
  const outerMode = setMode(mode);
  try {
    // A trailing comma can only change the text since the previous one.
    let prefix = "";
    let result = "";
    let offset = 0;
    // Where a comma waiting to be called trailing is in `result`, or -1.
    let comma = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 47 /* / */) {
        const d = text.charCodeAt(i + 1);
        const block = d === 42; /* * */
        if (block || d === 47) {
          let end = text.indexOf(block ? "*/" : "\n", i + 2);
          if (end < 0) {
            if (strip5 && block) break;
            end = text.length;
          } else if (block) end += 2;
          result += text.slice(offset, i);
          if (whitespace) {
            const comment = text.slice(i, end);
            // Most comments need only spaces. Preserve other whitespace where it occurs.
            result += (strip5 ? /[\t\r\n]/ : /[^\S ]/).test(comment)
              ? comment.replace(strip5 ? /[^ \t\r\n]/g : /\S/g, " ")
              : " ".repeat(comment.length);
          }
          offset = end;
          i = end - 1;
          continue;
        }
      }
      if (strip5 && trailingCommas) {
        if (comma >= 0 && c !== 32 && c !== 9 && c !== 13 && c !== 10) {
          if (c === 125 /* } */ || c === 93 /* ] */) {
            result += text.slice(offset, i);
            offset = i;
            prefix += result.slice(0, comma) + (whitespace ? " " : "");
            result = result.slice(comma + 1);
          }
          comma = -1;
        } else if (c === 44 /* , */) comma = result.length + i - offset;
      }
      if (c === 34 /* " */ && !escaped(text, i)) {
        do i = text.indexOf('"', i + 1);
        while (i >= 0 && escaped(text, i));
        // A string that never ends runs to the end of the text, as it is.
        if (i < 0) break;
      }
    }
    return prefix + result + text.slice(offset);
  } finally {
    if (outerMode) setMode(outerMode);
  }
}

function escaped(text: string, at: number): boolean {
  if (strip2) return text.charCodeAt(at - 1) === 92 && text.charCodeAt(at - 2) !== 92;
  let odd = false;
  while (text.charCodeAt(--at) === 92 /* \ */) odd = !odd;
  return odd;
}
