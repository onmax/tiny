// jsonc-parser's quirks, which tinyjson5/jsonc-parser keeps, and its enums.
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";
import * as ours from "../src/jsonc-parser/index.ts";

const theirs = createRequire(import.meta.url)("jsonc-parser") as typeof import("jsonc-parser");

describe("jsonc-parser", () => {
  it("exports the same names, and enums that map both ways", () => {
    expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
    for (const name of ["ScanError", "SyntaxKind", "ParseErrorCode"] as const)
      expect(JSON.stringify(ours[name])).toBe(JSON.stringify(theirs[name]));
  });

  it("starts a comment's value one character early", () => {
    const scanner = ours.createScanner("a //x");
    scanner.scan();
    scanner.scan();
    expect(scanner.scan()).toBe(12);
    expect(scanner.getTokenValue()).toBe(" //x");
    expect(ours.stripComments("1//x\n2", "*")).toBe(theirs.stripComments("1//x\n2", "*"));
  });

  it("returns a primitive string for boxed text without comments", () => {
    const text = Object('{"a": 1}');
    expect(ours.stripComments(text)).toBe(theirs.stripComments(text));
  });

  it("preserves comment line breaks and per-character replacement patterns", () => {
    for (const text of ['{"a": 1}', '"// literal"', "1//😀\n2", "\r\n/*a\rb\nc*/", "/*open"]) {
      for (const replacement of [undefined, " ", "xy", "$&", "$$", "$'"]) {
        expect(ours.stripComments(text, replacement)).toBe(theirs.stripComments(text, replacement));
      }
    }
  });

  it('assigns "__proto__", so it sets the prototype', () => {
    const pad = " ".repeat(1030);
    for (const prefix of ["", pad]) {
      for (const text of [
        '{"__proto__": {"polluted": 1}}',
        '{"\\u005f_proto__": {"polluted": 1}}',
      ]) {
        const value = ours.parse(prefix + text);
        expect(Object.hasOwn(value, "__proto__")).toBe(false);
        expect(value.polluted).toBe(1);
      }
    }
    Object.defineProperty(Object.prototype, "__tinyjson5_ro__", {
      value: 1,
      writable: false,
      configurable: true,
    });
    try {
      for (const prefix of ["", pad])
        expect(() => ours.parse(prefix + '{"__tinyjson5_ro__": 2}')).toThrow(TypeError);
    } finally {
      delete (Object.prototype as Record<string, unknown>).__tinyjson5_ro__;
    }
  });

  it("indents by 200 characters with undefined, as its table runs out at 199", () => {
    const text = "[".repeat(51) + "]".repeat(51);
    const options = { tabSize: 4, insertSpaces: true };
    expect(ours.format(text, undefined, options)).toEqual(theirs.format(text, undefined, options));
    const edits = ours.format(text, undefined, options);
    expect(ours.applyEdits(text, edits)).toBe(theirs.applyEdits(text, edits));
    expect(edits.some((edit) => edit.content === undefined)).toBe(true);
  });

  it("reads tabSize as jsonc-parser does, twice when its table has no such indent", () => {
    const options = (reads: string[]) => ({
      insertSpaces: true,
      get tabSize() {
        reads.push("tabSize");
        return reads.length === 1 ? 24 : 2;
      },
    });
    const a: string[] = [];
    const b: string[] = [];
    expect(ours.format("[1]", undefined, options(a))).toEqual(
      theirs.format("[1]", undefined, options(b)),
    );
    expect(a).toEqual(b);
    for (const tabSize of ["length", 2.5, -1] as never[])
      expect(ours.format("[1]", undefined, { tabSize, insertSpaces: true })).toEqual(
        theirs.format("[1]", undefined, { tabSize, insertSpaces: true }),
      );
  });

  it("indents past its table as jsonc-parser does, and below level zero", () => {
    const deep = "[".repeat(300) + "1,\n\n2" + "]".repeat(300);
    const cases = [deep, "[\n\n[1]]]\n\n]]\n\n", " \t  [\n\n1,\n\n2]"];
    for (const text of cases)
      for (const tabSize of [2, 25, 2.5, -1, "length"] as never[])
        for (const insertSpaces of [true, false])
          for (const keepLines of [true, false])
            for (const range of [undefined, { offset: 2, length: text.length - 2 }]) {
              const options = { tabSize, insertSpaces, keepLines };
              expect(ours.format(text, range, options)).toEqual(
                theirs.format(text, range, options),
              );
            }
  });

  it("builds a deep line's indent in one call, not a step for each level", () => {
    const text = "[".repeat(300) + "1,2,3" + "]".repeat(300);
    const repeat = vi.spyOn(String.prototype, "repeat");
    try {
      ours.format(text, undefined, { tabSize: 2, insertSpaces: true });
      expect(repeat.mock.calls.filter(([count]) => count === 300)).toHaveLength(3);
    } finally {
      repeat.mockRestore();
    }
  });

  it("uses the first line ending even when it spans a block before the selection", () => {
    for (const eol of ["\r\n", "\r", "\n"]) {
      const prefix = "//".padEnd(4095, "x") + eol;
      const text = prefix + "[1,2]\n";
      const range = { offset: prefix.length, length: 5 };
      expect(ours.format(text, range, {})).toEqual(theirs.format(text, range, {}));
    }
  });

  it("formats a range that starts before the text as jsonc-parser does", () => {
    const range = { offset: -5, length: 10 };
    expect(ours.format("\n [1]", range, {})).toEqual(theirs.format("\n [1]", range, {}));
  });

  it("finds the same node at shared edges, in gaps and in incomplete trees", () => {
    for (const text of ['["a""b", 3, 4]', '{"a": [1, 2], /*c*/ "b": 3}', '{"x":, "y": [4, 5']) {
      const root = ours.parseTree(text)!;
      for (let offset = -1; offset <= text.length + 1; offset++)
        for (const right of [false, true])
          expect(ours.findNodeAtOffset(root, offset, right)).toBe(
            theirs.findNodeAtOffset(root, offset, right),
          );
    }
  });

  it("keeps insertion order at equal offsets and leaves the input edits untouched", () => {
    const edits = [
      { offset: 3, length: 1, content: "" },
      { offset: 1, length: 0, content: "x" },
      { offset: 1, length: 0, content: "y" },
      { offset: 1, length: 2, content: "z" },
    ];
    const original = edits.slice();
    expect(ours.applyEdits("abcde", edits)).toBe("axyze");
    expect(edits).toEqual(original);
    expect(() => ours.applyEdits("abc", edits)).toThrow("Overlapping edit");
    expect(() => ours.applyEdits("abcde", edits.concat(edits))).toThrow("Overlapping edit");
  });

  it("matches modify when inserting undefined or non-JSON values into an array", () => {
    const opts = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
    for (const [text, path, value] of [
      ["[]", [-1], undefined],
      ["[1]", [-1], undefined],
      ["[]", [0], () => {}],
      ["[1]", [0], Symbol("x")],
    ] as const)
      expect(ours.modify(text, [...path], value, opts)).toEqual(
        theirs.modify(text, [...path], value, opts),
      );
  });

  it("names error codes without reading the exported enum", () => {
    const codes = ours.ParseErrorCode as Record<number, string>;
    const name = codes[1];
    codes[1] = "changed";
    try {
      expect(ours.printParseErrorCode(1 as never)).toBe("InvalidSymbol");
    } finally {
      codes[1] = name!;
    }
  });

  it("scans from NaN as jsonc-parser does", () => {
    const scanner = ours.createScanner("1");
    scanner.setPosition(NaN);
    expect(scanner.scan()).toBe(11);
  });

  it("captures visitor callbacks once and invokes them unbound", () => {
    const makeVisitor = (log: string[]) => {
      const visitor: Omit<ours.JSONVisitor, "onError"> = {
        onComment(this: unknown, offset, length) {
          log.push(`comment:${this === undefined}:${offset}:${length}`);
          delete visitor.onComment;
        },
        onSeparator(this: unknown, char) {
          log.push(`sep:${this === undefined}:${char}`);
          delete visitor.onSeparator;
        },
        onObjectProperty(this: unknown, prop) {
          log.push(`prop:${this === undefined}:${prop}`);
          delete visitor.onObjectProperty;
        },
        onLiteralValue(this: unknown, val) {
          log.push(`lit:${this === undefined}:${String(val)}`);
          delete visitor.onLiteralValue;
        },
      };
      return visitor;
    };
    const oursLog: string[] = [];
    const theirsLog: string[] = [];
    ours.visit('/*a*/ /*b*/ {"x": 1, "y": 2}', makeVisitor(oursLog));
    theirs.visit('/*a*/ /*b*/ {"x": 1, "y": 2}', makeVisitor(theirsLog));
    expect(oursLog).toEqual(theirsLog);
    expect(oursLog.filter((entry) => entry.startsWith("comment:")).length).toBe(2);
  });
});
