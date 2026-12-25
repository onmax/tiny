// A one-pass JSON5 parser over character codes. In json5 mode it accepts and
// rejects the same inputs as json5 2.2.3, builds the same values, and reports
// errors at the same line and column with the same message. In the lean mode
// it follows the unreleased json5 3 instead: no warnings, a reviver that
// works as JSON.parse's does, line terminators as ECMAScript has them in
// error positions, and the `bigint` and `jsonc` options.
import { json5, lean, setMode, v1, type Mode } from "./mode.ts";
import { formatChar, isIdContinue, isIdStart } from "./unicode.ts";

export type Reviver = (this: any, key: string, value: any) => any;

export interface ParseOptions {
  /** Return integers outside the safe range as BigInts. */
  bigint?: boolean;
  /** Accept only JSON with comments: no JSON5 syntax, trailing commas, or extra whitespace. */
  jsonc?: boolean;
}

let src = "";
let pos = 0;
let len = 0;
let fastSet = false;
// Columns json5 1.0.2 counts past the end of input, one per hex digit an
// escape still wanted there.
let pastEnd = 0;
// The lean mode's options, for the call in progress.
let bigint: boolean | undefined = false;
let jsonc: boolean | undefined = false;

/** Parses `text` the way `mode` says. */
export function parse(
  text: string,
  reviver: Reviver | null | undefined,
  mode: Mode,
  options?: ParseOptions,
): unknown {
  // Converting the text can run a toString that parses too, so it comes
  // before any of this call's state is set.
  const source = String(text);
  const outerMode = setMode(mode);
  try {
    if (lean) {
      bigint = options?.bigint;
      jsonc = options?.jsonc;
    }
    let root: unknown;
    if (source.length > 1024 && !(lean && bigint) && !(json5 && /[\u2028\u2029]/.test(source)))
      try {
        root = JSON.parse(source);
      } catch {}
    if (root === undefined) {
      if (v1) pastEnd = 0;
      src = source;
      pos = 0;
      len = src.length;
      fastSet = len > 1024;
      if (fastSet) {
        const ds = Object.getOwnPropertyDescriptors(Object.prototype);
        for (const k in ds) if (k !== "__proto__" && !ds[k]!.writable) fastSet = false;
      }
      try {
        root = parseText();
      } finally {
        src = "";
      }
    }
    return typeof reviver === "function" ? internalize({ "": root }, "", reviver) : root;
  } finally {
    if (outerMode) setMode(outerMode);
  }
}

function parseText(): unknown {
  // Open containers, innermost last. `parent` and `inArray` mirror its top.
  const stack: (Record<string, unknown> | unknown[])[] = [];
  let parent: Record<string, unknown> | unknown[] | undefined;
  let inArray = false;
  let key = "";
  let root: unknown;

  for (;;) {
    // A value is expected here.
    skip();
    const c = src.charCodeAt(pos);
    const open = c === 123 /* { */ || c === 91; /* [ */
    const value = open ? (pos++, c === 123 ? {} : []) : scalar(c);

    if (!parent) root = value;
    else if (inArray) (parent as unknown[]).push(value);
    else setKey(parent as Record<string, unknown>, key, value);

    if (open) {
      if (parent) stack.push(parent);
      parent = value as Record<string, unknown> | unknown[];
      inArray = c === 91;
      skip();
      const d = src.charCodeAt(pos);
      if (d !== (inArray ? 93 : 125)) {
        if (!inArray) key = propertyName(d);
        continue;
      }
      pos++;
      // Closing an empty container falls through to the close loop below.
      parent = stack.pop();
      inArray = Array.isArray(parent);
    }

    // After a value: commas and closing brackets until the next value.
    for (;;) {
      skip();
      if (!parent) {
        if (pos < len) fail(pos);
        return root;
      }
      const d = src.charCodeAt(pos);
      if (d === 44 /* , */) {
        pos++;
        skip();
        const e = src.charCodeAt(pos);
        if (inArray ? e !== 93 : e !== 125) {
          if (!inArray) key = propertyName(e);
          break;
        }
        if (lean && jsonc) fail(pos);
      } else if (d !== (inArray ? 93 : 125)) fail(pos);
      pos++;
      parent = stack.pop();
      inArray = Array.isArray(parent);
    }
  }
}

// Reads a property name and the colon after it. `c` is the code at `pos`.
function propertyName(c: number): string {
  let name: string;
  if (c === 34 || (c === 39 && !(lean && jsonc))) name = string(c);
  else if (lean && jsonc) fail(pos);
  else if (c === 92 /* \ */ || isIdStart(c < 0x80 ? c : (src.codePointAt(pos) ?? -1)))
    name = identifier();
  else fail(pos);
  skip();
  if (src.charCodeAt(pos) !== 58 /* : */) fail(pos);
  pos++;
  return name;
}

// Plain assignment on a fresh `{}` matches Object.defineProperty unless
// `key` is `"__proto__"` or Object.prototype has a setter or read-only key.
function setKey(object: Record<string, unknown>, key: string, value: unknown): void {
  if (fastSet ? key === "__proto__" : Object.hasOwn(Object.prototype, key))
    Object.defineProperty(object, key, own(value));
  else object[key] = value;
}

// Whitespace and comments, as json5's default lexer state skips them.
function skip(): void {
  while (pos < len) {
    const c = src.charCodeAt(pos);
    if (
      c === 32 ||
      (c >= 9 && c <= 13 && (!(lean && jsonc) || (c !== 11 && c !== 12))) ||
      (!(lean && jsonc) && c >= 160 && /\s/.test(src[pos]!))
    ) {
      pos++;
      continue;
    }
    if (c !== 47 /* / */) return;
    const next = pos + 1 < len ? src.charCodeAt(pos + 1) : 0;
    if (next === 42 /* * */) {
      const end = src.indexOf("*/", pos + 2);
      if (end < 0) fail(len);
      pos = end + 2;
    } else if (next === 47) {
      pos += 2;
      while (pos < len) {
        const d = src.charCodeAt(pos);
        if (d === 10 || d === 13 || (!(lean && jsonc) && (d === 0x2028 || d === 0x2029))) break;
        pos++;
      }
    } else fail(pos + 1);
  }
}

function scalar(c: number): unknown {
  if (lean && jsonc && "'+.IN".includes(src[pos]!)) fail(pos);
  if (c === 34 || c === 39) return string(c);
  if (c === 110) return (literal("null"), null);
  if (c === 116) return (literal("true"), true);
  if (c === 102) return (literal("false"), false);
  let sign = 1;
  if (c === 45 /* - */ || c === 43 /* + */) {
    if (c === 45) sign = -1;
    c = src.charCodeAt(++pos);
    if (lean && jsonc ? !isDigit(c) : !(c === 46 || isDigit(c) || c === 73 || c === 78)) fail(pos);
  }
  if (c === 73 /* I */) {
    literal("Infinity");
    return sign * Infinity;
  }
  if (c === 78 /* N */) {
    literal("NaN");
    return NaN;
  }
  const start = pos;
  // Whether the literal is an integer that the `bigint` option applies to.
  let integer = false;
  if (c === 46 /* . */) {
    pos++;
    if (!isDigit(src.charCodeAt(pos))) fail(pos);
    digits();
  } else if (c === 48 /* 0 */) {
    pos++;
    const d = src.charCodeAt(pos);
    if (!(lean && jsonc) && (d === 120 || d === 88) /* x X */) {
      const digitsAt = ++pos;
      while (isHex(src.charCodeAt(pos))) pos++;
      // json5 1.0.2 tests the end of input as the string "undefined", whose
      // "d", "e" and "f" are hex digits, and appends it until the string is
      // too long.
      if (v1 && pos >= len) throw new RangeError("Invalid string length");
      if (pos === digitsAt) fail(pos);
      return number(sign, start, true);
    }
    if (d === 46) fraction();
  } else if (c >= 49 && c <= 57) {
    digits();
    if (src.charCodeAt(pos) === 46) fraction();
    else integer = true;
  } else fail(pos);
  const e = src.charCodeAt(pos);
  if (e === 101 || e === 69 /* e E */) {
    integer = false;
    pos++;
    const s = src.charCodeAt(pos);
    if (s === 43 || s === 45) pos++;
    if (!isDigit(src.charCodeAt(pos))) fail(pos);
    digits();
  }
  return number(sign, start, integer);
}

// The digits after a decimal point, which JSON requires one of.
function fraction(): void {
  pos++;
  if (lean && jsonc && !isDigit(src.charCodeAt(pos))) fail(pos);
  digits();
}

function number(sign: number, start: number, integer: boolean): number | bigint {
  const text = src.slice(start, pos);
  const value = Number(text);
  if (lean && bigint && integer && !Number.isSafeInteger(value))
    return sign < 0 ? -BigInt(text) : BigInt(text);
  return sign * value;
}

function digits(): void {
  while (isDigit(src.charCodeAt(pos))) pos++;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isHex(c: number): boolean {
  return isDigit(c) || ((c | 32) >= 97 && (c | 32) <= 102);
}

function literal(word: string): void {
  for (let k = 1; k < word.length; k++)
    if (src.charCodeAt(pos + k) !== word.charCodeAt(k)) fail(pos + k);
  pos += word.length;
}

function string(quote: number): string {
  let out = "";
  let start = ++pos;
  while (pos < len) {
    const c = src.charCodeAt(pos);
    if (c === quote) return out + src.slice(start, pos++);
    if (c === 92 /* \ */) {
      out += src.slice(start, pos++);
      out += escape();
      start = pos;
      continue;
    }
    if (c === 10 || c === 13 || (lean && jsonc && c < 32)) fail(pos);
    if (json5 && (c === 0x2028 || c === 0x2029)) {
      fastSet = false;
      console.warn(
        v1
          ? `JSON5: '${String.fromCharCode(c)}' is not valid ECMAScript; consider escaping`
          : `JSON5: '${formatChar(String.fromCharCode(c))}' in strings is not valid ECMAScript; consider escaping`,
      );
    }
    pos++;
  }
  fail(len);
}

function escape(): string {
  const c = src.charCodeAt(pos);
  // JSON's escapes. At the end of input `src[pos]` is undefined, which fails too.
  if (lean && jsonc && !'"\\/bfnrtu'.includes(src[pos]!)) fail(pos);
  const simple = "bfnrtv".indexOf(src[pos]!);
  if (simple >= 0) return (pos++, "\b\f\n\r\t\v"[simple]!);
  if (c === 48 /* 0 */) {
    if (isDigit(src.charCodeAt(++pos))) fail(pos);
    return "\0";
  }
  if (c === 120 || c === 117 /* x u */) return (pos++, String.fromCharCode(hex(c === 120 ? 2 : 4)));
  if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) {
    if (c === 13 && src.charCodeAt(pos + 1) === 10) pos++;
    return (pos++, "");
  }
  if ((c >= 49 && c <= 57) || c !== c) fail(pos);
  const cp = src.codePointAt(pos)!;
  pos += cp > 0xffff ? 2 : 1;
  return String.fromCodePoint(cp);
}

function hex(count: number): number {
  let value = 0;
  for (let k = 0; k < count; k++) {
    const c = src.charCodeAt(pos);
    // json5 1.0.2 reads the end of input as the hex digits of "undefined",
    // which parseInt then stops at: no digits is NaN, else the ones it read.
    if (v1 && pos >= len) {
      if (k === 0) throw new RangeError("Invalid code point NaN");
      pastEnd = count - k;
      return value;
    }
    if (!isHex(c)) fail(pos);
    value = value * 16 + (c <= 57 ? c - 48 : (c | 32) - 87);
    pos++;
  }
  return value;
}

function identifier(): string {
  let out = "";
  let start = pos;
  let first = true;
  while (pos < len) {
    const c = src.charCodeAt(pos);
    if (c === 92 /* \ */) {
      out += src.slice(start, pos++);
      if (src.charCodeAt(pos) !== 117 /* u */) fail(pos);
      pos++;
      const cp = hex(4);
      if (!(first ? isIdStart(cp) : isIdContinue(cp))) invalidIdentifier();
      out += String.fromCharCode(cp);
      start = pos;
    } else {
      const cp = c < 0x80 ? c : src.codePointAt(pos)!;
      if (!(first ? isIdStart(cp) : isIdContinue(cp))) break;
      pos += cp > 0xffff ? 2 : 1;
    }
    first = false;
  }
  return out + src.slice(start, pos);
}

// The line and column json5 reports for `width` code units read at `at`:
// columns count code units, and reading past the end counts as one. In json5
// 2.2.3 only "\n" starts a line, and a "\n" counts as the first character of
// the next. In the lean mode, as in json5 3, "\n", "\r", "\r\n", U+2028 and
// U+2029 each end a line, and count as its last character.
function position(at: number, width: number): [line: number, column: number] {
  let line = 1;
  let lineStart = 0;
  if (json5) {
    const end = at + width;
    for (let k = src.indexOf("\n"); k >= 0 && k < end; k = src.indexOf("\n", k + 1)) {
      line++;
      lineStart = k + 1;
    }
  } else
    for (let k = 0; k < at; k++) {
      const c = src.charCodeAt(k);
      if (c === 10 || c === 0x2028 || c === 0x2029 || (c === 13 && src.charCodeAt(k + 1) !== 10)) {
        line++;
        lineStart = k + 1;
      }
    }
  return [line, at + width - lineStart];
}

function fail(at: number): never {
  const cp = src.codePointAt(at);
  const [line, column] = position(
    cp === undefined ? len : at,
    cp === undefined || cp <= 0xffff ? 1 : 2,
  );
  throw syntaxError(
    cp === undefined
      ? "invalid end of input"
      : `invalid character '${formatChar(String.fromCodePoint(cp))}'`,
    line,
    cp === undefined && v1 ? column + pastEnd : column,
  );
}

function invalidIdentifier(): never {
  const [line, column] = position(pos, 0);
  throw syntaxError("invalid identifier character", line, (v1 ? column + pastEnd : column) - 5);
}

function syntaxError(message: string, line: number, column: number): SyntaxError {
  const error = new SyntaxError(`JSON5: ${message} at ${line}:${column}`) as SyntaxError & {
    lineNumber: number;
    columnNumber: number;
  };
  error.lineNumber = line;
  error.columnNumber = column;
  return error;
}

// json5's reviver walk: arrays by index, objects with for...in in json5 2.2.3
// and by their own keys, as JSON.parse walks them, in the lean mode. The
// loop bodies stay inline so deep input recurses no deeper than json5 does.
function internalize(holder: any, name: string, reviver: Reviver): unknown {
  const value = holder[name];
  if (value != null && typeof value === "object") {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const key = String(i);
        // Deleting leaves a hole, as json5 does.
        update(value, key, internalize(value, key, reviver));
      }
    } else if (lean) {
      for (const key of Object.keys(value)) update(value, key, internalize(value, key, reviver));
    } else {
      for (const key in value) update(value, key, internalize(value, key, reviver));
    }
  }
  return reviver.call(holder, name, value);
}

// json5 2.2.3 runs in sloppy mode (delete fails silently, define throws);
// json5 1.0.2 is strict (delete throws); lean ignores failed updates.
function update(object: any, key: string, value: unknown): void {
  if (value === undefined) {
    if (v1) delete object[key];
    else Reflect.deleteProperty(object, key);
  } else (lean ? Reflect : Object).defineProperty(object, key, own(value));
}

function own(value: unknown): PropertyDescriptor {
  return { value, writable: true, enumerable: true, configurable: true };
}
