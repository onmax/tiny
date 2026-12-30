// tinyjson5/comment-json reads JSON with comments without esprima where it
// can, and must build exactly esprima's tokens there.
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import * as ours from "../src/comment-json/index.ts";

const require = createRequire(import.meta.url);
const esprima = require(
  require.resolve("esprima", { paths: [dirname(require.resolve("comment-json"))] }),
);
const tokens = (text: string) => esprima.tokenize(text, { comment: true, loc: true });

describe("comment-json", () => {
  it("tokenizes JSON with comments as esprima does", () => {
    for (const text of [
      '{\r\n  "a": [1, -2.5e+3, true, null, false], // c\n  /* x\r\n y */ "b": {}\n}',
      "// only\n0",
      '"a"/**/:1',
    ])
      expect(ours.tokenize(text)).toEqual(tokens(text));
  });

  it("leaves the rest to esprima, errors included", () => {
    for (const text of ["'a'", "x--", "1 -= 2", "01", "1.", "/a/g", " 1", '"\\n"', " "]) {
      let error: unknown;
      try {
        tokens(text);
      } catch (e) {
        error = e;
      }
      if (error) expect(() => ours.tokenize(text)).toThrow((error as Error).message);
      else expect(ours.tokenize(text)).toEqual(tokens(text));
    }
  });

  it("tokenizes many comments and an escape as esprima does, in linear time", () => {
    const text = (n: number) => `{"a": "\\n",\n${"// b\n/* c */ ".repeat(n)}\n"d": 1}\n--> e`;
    expect(ours.tokenize(text(50))).toEqual(tokens(text(50)));

    const time = (n: number) => {
      const input = text(n);
      let best = Infinity;
      for (let run = 0; run < 5; run++) {
        const start = process.cpuUsage();
        ours.tokenize(input);
        const { user, system } = process.cpuUsage(start);
        best = Math.min(best, user + system);
      }
      return best;
    };
    // 1 when the time grows with the comments, 2 when it grows with their square.
    const slope = () => Math.log(time(16_000) / time(2000)) / Math.log(8);
    expect(Math.min(slope(), slope())).toBeLessThan(1.5);
  }, 60_000);

  it("registers no symbols for an array without comments", () => {
    const plain = () => ours.parse("[3, 1, 2, 5, 4]") as any;
    const operations: [string, ...unknown[]][] = [
      ["slice", 1],
      ["splice", 1, 1],
      ["splice", 1, 0, 6, 7],
      ["shift"],
      ["unshift", 0],
      ["pop"],
      ["reverse"],
      ["sort"],
      ["concat", plain()],
    ];
    const symbolFor = vi.spyOn(Symbol, "for");
    try {
      for (const [name, ...args] of operations) plain()[name](...args);
      expect(symbolFor).not.toHaveBeenCalled();
    } finally {
      symbolFor.mockRestore();
    }
  });

  it("lists the symbols of an array with comments once, however many operations it gets", () => {
    const array = ours.parse("[1, // a\n 2, 3, // b\n 4, 5]") as any;
    const list = vi.spyOn(Object, "getOwnPropertySymbols");
    try {
      while (array.length) {
        array.slice(0, 1);
        array.pop();
      }
      expect(list.mock.calls.filter(([object]) => object === array)).toHaveLength(1);
    } finally {
      list.mockRestore();
    }
  });

  it("moves comments added to an array after an operation without any", () => {
    const theirs = require("comment-json");
    const write = (lib: any) => {
      const array = lib.parse("[3, 1, 2]");
      array.reverse();
      array[Symbol.for("before:0")] = [{ type: "LineComment", value: " two", inline: false }];
      array[Symbol.for("before-all")] = [{ type: "BlockComment", value: "top", inline: false }];
      return [array.slice(0, 2), array.concat([4]), array.sort()].map((value) =>
        lib.stringify(value, null, 2),
      );
    };
    expect(write(ours)).toEqual(write(theirs));
  });

  it("trims only comments when it stringifies nested values", () => {
    const theirs = require("comment-json");
    const nested = `${'[{"a": '.repeat(50)}[1, "b "]${"}]".repeat(50)}`;
    const trimRight = vi.spyOn(String.prototype, "trimRight");
    let trimmed: string;
    try {
      trimmed = ours.stringify(ours.parse(nested), null, 2);
      expect(trimRight.mock.contexts.filter((text) => String(text) !== "")).toEqual([]);
    } finally {
      trimRight.mockRestore();
    }
    expect(trimmed).toBe(theirs.stringify(theirs.parse(nested), null, 2));

    for (const text of [
      "[[1 /* a */], [2 // b\n], [3, // c\n], [ // d\n], [/* e */], [// f\n 4]]",
      '{"a": {"b": 1 /* c */}, "d": {"e": 2 // f\n}, "g": {"h": 3\n\n// i\n\n}, "j": {/* k */ "l": []}}',
    ])
      for (const space of [1, 2, "\t", "]", "\n", "\n1", "ab "])
        expect(ours.stringify(ours.parse(text), null, space)).toBe(
          theirs.stringify(theirs.parse(text), null, space),
        );
  });

  it("keeps comments through parse and stringify", () => {
    const text = '// top\n{\n  "a": 1, // one\n  "b": [2] /* two */\n}';
    expect(ours.stringify(ours.parse(text), null, 2)).toBe(
      require("comment-json").stringify(require("comment-json").parse(text), null, 2),
    );
  });

  it("ignores writes and deletes it can't make on frozen objects, as comment-json's sloppy-mode code does", () => {
    const theirs = require("comment-json");
    for (const api of [ours, theirs]) {
      expect(JSON.stringify(api.assign(Object.freeze({ a: 0 }), { a: 1 }))).toBe('{"a":0}');
      const value = Object.freeze(api.parse('// c\n{"a": 1}'));
      expect(() => api.removeComments(value, { where: "before-all" })).not.toThrow();
    }
  });

  it("sorts a frozen CommentArray as comment-json does: quietly when small, throwing in a merge", () => {
    const theirs = require("comment-json");
    const outcome = (lib: any, length: number) => {
      const array = new lib.CommentArray(...Array.from({ length }, (_, i) => (i + 16) % length));
      try {
        return [...Object.freeze(array).sort((x: number, y: number) => x - y)];
      } catch (e) {
        return String(e);
      }
    };
    for (const length of [2, 3, 32, 64])
      expect(outcome(ours, length), String(length)).toEqual(outcome(theirs, length));
  });

  it("writes a comment a CommentArray inherits through a changed prototype chain", () => {
    const theirs = require("comment-json");
    const write = (lib: any) => {
      const array = new lib.CommentArray(1, 2);
      const proto = Object.getPrototypeOf(lib.CommentArray.prototype);
      const extra = Object.create(proto, {
        [Symbol.for("before-all")]: {
          value: [{ type: "BlockComment", value: "inherited", inline: true }],
        },
      });
      Object.setPrototypeOf(lib.CommentArray.prototype, extra);
      try {
        return lib.stringify(array, null, 2);
      } finally {
        Object.setPrototypeOf(lib.CommentArray.prototype, proto);
      }
    };
    expect(write(ours)).toBe(write(theirs));
  });
});
