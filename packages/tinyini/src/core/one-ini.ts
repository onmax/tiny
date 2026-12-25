// one-ini's EditorConfig INI grammar, as @one-ini/wasm compiles it from
// src/ini.pest with pest:
//
//   ini = { SOI ~ bom? ~ (blank | pair | comment)* ~ section* }
//   blank = _{ "" ~ NEWLINE }
//   pair = { key ~ "=" ~ value ~ eol }
//   comment = ${ indicator ~ comment_value ~ eol }
//   section = { header ~ eol ~ body }
//   body = { (blank | pair | comment)* }
//   header = ${ "[" ~ header_text ~ "]" }
//   header_text = @{ (!header_end ~ char)+ }
//   header_end = !{ "]" ~ eol }
//   key = @{ (!("=" | "[") ~ char) ~ (!key_end ~ char)* }
//   key_end = @{ WHITESPACE* ~ "=" }
//   value = @{ (!value_end ~ char)* }        0.1.x: `+`, at least one char
//   value_end = @{ WHITESPACE+ ~ eol }
//   WHITESPACE = _{ " " | "\t" }
//
// In the rules marked `{` and `!{`, pest skips WHITESPACE between the parts
// of a sequence and between repeats. `ini` doesn't end in EOI, so parsing
// stops without an error at the first line that fits no rule, and the rest
// of the file is ignored.
import { emptyValues } from "./mode.ts";

export const TokenTypes = Object.freeze({
  Key: 0,
  "0": "Key",
  Value: 1,
  "1": "Value",
  Section: 2,
  "2": "Section",
  CommentIndicator: 3,
  "3": "CommentIndicator",
  CommentValue: 4,
  "4": "CommentValue",
});

/**
 * A token's type, as in the `TokenTypes` enum of @one-ini/wasm, so code that
 * writes `parsed[i] as TokenTypes` still compiles.
 */
export type TokenTypes = (typeof TokenTypes)[
  | "Key"
  | "Value"
  | "Section"
  | "CommentIndicator"
  | "CommentValue"];

/** The version one-ini reports. */
export const version = (): string => (emptyValues ? "0.2.1" : "0.1.1");

/**
 * Scans EditorConfig INI from either UTF-8 bytes or a UTF-16 string,
 * returning packed `(type, start, end)` triples.
 */
function makeScan(isBytes: boolean) {
  return (src: any): Uint32Array => {
    const n: number = src.length;
    // A typed array, which no setter on Array.prototype sees, doubled as it fills.
    let out = new Uint32Array(n > 384 ? (n >>> 2) + 96 : 96);
    let len = 0;
    let i = 0;
    let d = 0;
    while (i < n && ((d = isBytes ? src[i] : src.charCodeAt(i)) === 32 || d === 9)) i++;
    if (isBytes) {
      if (i + 2 < n && src[i] === 0xef && src[i + 1] === 0xbb && src[i + 2] === 0xbf) i += 3;
    } else if (i < n && src.charCodeAt(i) === 0xfeff) i++;
    for (;;) {
      while (i < n && ((d = isBytes ? src[i] : src.charCodeAt(i)) === 32 || d === 9)) i++;
      if (i >= n) break;
      const c: number = isBytes ? src[i] : src.charCodeAt(i);
      let j = i;
      let eq = -1;
      while (j < n) {
        d = isBytes ? src[j] : src.charCodeAt(j);
        if (d <= 61) {
          if (d === 10 || d === 13) break;
          if (d === 61 && eq < 0) eq = j;
        }
        j++;
      }
      const next =
        j < n
          ? j +
            (d === 13 && j + 1 < n && (isBytes ? src[j + 1] : src.charCodeAt(j + 1)) === 10 ? 2 : 1)
          : j;
      if (j === i) {
        i = next;
        continue;
      }
      if (len + 6 > out.length) {
        const bigger = new Uint32Array(out.length * 2);
        bigger.set(out);
        out = bigger;
      }
      if (c === 91) {
        let k = j;
        while (k > i + 1 && ((d = isBytes ? src[k - 1] : src.charCodeAt(k - 1)) === 32 || d === 9))
          k--;
        if (k <= i + 2 || (isBytes ? src[k - 1] : src.charCodeAt(k - 1)) !== 93) break;
        out[len++] = 2;
        out[len++] = i + 1;
        out[len++] = k - 1;
        i = next;
        continue;
      }
      if (c !== 61 && eq > i) {
        let ke = eq;
        while (ke > i && ((d = isBytes ? src[ke - 1] : src.charCodeAt(ke - 1)) === 32 || d === 9))
          ke--;
        let vs = eq + 1;
        while (vs < j && ((d = isBytes ? src[vs] : src.charCodeAt(vs)) === 32 || d === 9)) vs++;
        let ve = j;
        while (ve > vs && ((d = isBytes ? src[ve - 1] : src.charCodeAt(ve - 1)) === 32 || d === 9))
          ve--;
        if (emptyValues || ve > vs) {
          out[len++] = 0;
          out[len++] = i;
          out[len++] = ke;
          out[len++] = 1;
          out[len++] = vs;
          out[len++] = ve;
          i = next;
          continue;
        }
      }
      if (c === 35 || c === 59) {
        out[len++] = 3;
        out[len++] = i;
        out[len++] = i + 1;
        out[len++] = 4;
        out[len++] = i + 1;
        out[len++] = j;
        i = next;
        continue;
      }
      break;
    }
    return isBytes ? out.slice(0, len) : out.subarray(0, len);
  };
}

const scanBytes = /*#__PURE__*/ makeScan(true);
const scanText = /*#__PURE__*/ makeScan(false);

interface Node {
  type: string;
  [key: string]: unknown;
}

/** The AST of an EditorConfig INI file, as one-ini's `parse_to_json` returns it. */
export function parse_to_json(contents: string): { version: string; body?: Node[] } {
  const text = utf16(contents);
  const tokens = scanText(text);
  const out = {} as { version: string; body?: Node[] };
  out.version = version();
  const top: Node[] = [];
  let count = 0;
  let section: Node | undefined;
  let body: Node[] | undefined;
  let size = 0;

  // Match serde's assignment order, including for inherited setters: finish
  // a section's children before adding it, and omit empty bodies.
  const finish = () => {
    if (!section) return;
    if (body) section.body = body;
    top[count++] = section;
  };
  for (let k = 0; k < tokens.length;) {
    const type = tokens[k]!;
    const first = text.slice(tokens[k + 1]!, tokens[k + 2]!);
    const node = {} as Node;
    if (type === 2) {
      finish();
      node.type = "Section";
      node.name = first;
      section = node;
      body = undefined;
      size = 0;
      k += 3;
      continue;
    }
    if (type === 0) {
      node.type = "Pair";
      node.key = first;
    } else {
      node.type = "Comment";
      node.indicator = first;
    }
    node.value = text.slice(tokens[k + 4]!, tokens[k + 5]!);
    if (section) (body ??= [])[size++] = node;
    else top[count++] = node;
    k += 6;
  }
  finish();
  if (count) out.body = top;
  return out;
}

/**
 * Rust's error for bytes that aren't UTF-8: where the valid part ends, and
 * how many bytes the bad sequence has, or none if the input ends inside it.
 */
function utf8Error(bytes: Uint8Array): string | undefined {
  const n = bytes.length;
  let i = 0;
  for (; i + 3 < n; i += 4)
    if ((bytes[i]! | bytes[i + 1]! | bytes[i + 2]! | bytes[i + 3]!) > 0x7f) break;
  for (; i < n;) {
    const a = bytes[i]!;
    if (a < 0x80) {
      i++;
      continue;
    }
    const width = a < 0xc2 ? 0 : a < 0xe0 ? 2 : a < 0xf0 ? 3 : a < 0xf5 ? 4 : 0;
    // The second byte's range depends on the first, to rule out overlong
    // forms, surrogates and code points past U+10FFFF.
    const low = a === 0xe0 ? 0xa0 : a === 0xf0 ? 0x90 : 0x80;
    const high = a === 0xed ? 0x9f : a === 0xf4 ? 0x8f : 0xbf;
    let bad = 0;
    if (!width) bad = 1;
    else if (i + 1 >= n) bad = -1;
    else if (bytes[i + 1]! < low || bytes[i + 1]! > high) bad = 1;
    else if (width > 2 && i + 2 >= n) bad = -1;
    else if (width > 2 && (bytes[i + 2]! & 0xc0) !== 0x80) bad = 2;
    else if (width > 3 && i + 3 >= n) bad = -1;
    else if (width > 3 && (bytes[i + 3]! & 0xc0) !== 0x80) bad = 3;
    if (bad > 0) return `invalid utf-8 sequence of ${bad} bytes from index ${i}`;
    if (bad < 0) return `incomplete utf-8 byte sequence from index ${i}`;
    i += width;
  }
  return undefined;
}

/**
 * The tokens of UTF-8 `contents`, three numbers each: the type, from
 * TokenTypes, and the start and end byte offsets. Bytes that aren't UTF-8
 * throw the Error Rust's from_utf8 gives.
 */
export function parse_to_uint32array(contents: Uint8Array): Uint32Array {
  let bytes: Uint8Array;
  const proto = contents && Object.getPrototypeOf(contents);
  if (
    (proto === Uint8Array.prototype ||
      (typeof Buffer !== "undefined" && proto === Buffer.prototype)) &&
    !Object.hasOwn(contents, "length")
  ) {
    bytes = contents;
  } else {
    // wasm-bindgen copies the argument into memory the same way, after a
    // malloc that takes the length as an i32 and traps on a negative one.
    const n = malloc(contents.length * 1);
    bytes = new Uint8Array(Math.max(n, intrinsicLength(contents)));
    bytes.set(contents);
    // The glue reads the length again for the length it passes.
    const end = contents.length | 0;
    if (end >= 0 && end < bytes.length) bytes = bytes.subarray(0, end);
  }
  const error = utf8Error(bytes);
  if (error) throw new Error(error);
  return scanBytes(bytes);
}

const encoder = new TextEncoder();
const TypedArray = Object.getPrototypeOf(Uint8Array.prototype) as object;

/** A typed array's own length, from any realm, or 0 for anything else. */
const intrinsicLength = (value: unknown): number => {
  try {
    // The getter on %TypedArray%.prototype, called with value as `this`.
    return Reflect.get(TypedArray, "length", value) as number;
  } catch {
    return 0;
  }
};

/** The size wasm-bindgen's malloc gets: the length as an i32, which traps if negative. */
function malloc(len: number): number {
  if ((len | 0) < 0) throw new WebAssembly.RuntimeError("unreachable");
  return len | 0;
}

/**
 * The text the WASM module gets: wasm-bindgen copies a string's ASCII
 * start, and has TextEncoder write the rest, which turns a lone surrogate
 * into U+FFFD and throws for what isn't a string.
 */
function utf16(arg: any): string {
  if (typeof arg === "string") return arg.toWellFormed();
  const len = arg.length;
  malloc(len);
  let offset = 0;
  let out = "";
  for (; offset < len; offset++) {
    const code = arg.charCodeAt(offset);
    if (code > 0x7f) break;
    out += String.fromCharCode(code);
  }
  if (offset !== len) {
    if (offset !== 0) arg = arg.slice(offset);
    encoder.encodeInto(arg, new Uint8Array(0));
    out += String(arg).toWellFormed();
  }
  return out;
}
