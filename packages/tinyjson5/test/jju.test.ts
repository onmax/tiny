// jju's quirks, which tinyjson5/jju keeps.
import { createRequire } from "node:module";
import { describe, expect, it } from "vite-plus/test";
import * as ours from "../src/jju/index.ts";

const theirs = createRequire(import.meta.url)("jju") as typeof ours;

describe("jju", () => {
  it("exports jju's functions but its Node-only utils", () => {
    expect(Object.keys(ours).sort()).toEqual(
      Object.keys(theirs)
        .filter((k) => k !== "utils")
        .sort(),
    );
  });

  it("reads JSON5 into null-prototype objects, and keeps formatting on update", () => {
    const text = "{a: 1, // one\n  'b c': [2, 0x10,],}";
    expect(ours.parse(text)).toEqual(theirs.parse(text));
    expect(Object.getPrototypeOf(ours.parse("{}"))).toBe(Object.getPrototypeOf(theirs.parse("{}")));
    expect(ours.update(text, { a: 3, "b c": [2, 16] })).toBe(
      theirs.update(text, { a: 3, "b c": [2, 16] }),
    );
  });

  it("throws jju's errors, with row and column", () => {
    const error = (api: typeof ours) => {
      try {
        api.parse("{a: 1,\n  b: @}");
      } catch (e) {
        return [String(e), (e as any).row, (e as any).column];
      }
    };
    expect(error(ours)).toEqual(error(theirs));
  });

  it("writes strings and keys as jju does, escapes included", () => {
    const value = { a: "plain", "</": "</script>", é: " \u0001'\"", 1: [true, null] };
    for (const options of [
      {},
      { indent: 2 },
      { quote: '"', quote_keys: true },
      { ascii: true, mode: "json" },
    ] as const)
      expect(ours.stringify(value, options)).toBe(theirs.stringify(value, options));
  });

  it("ignores writes to frozen options, as jju's sloppy-mode code does", () => {
    const frozen = Object.freeze({});
    expect(ours.parse("1", frozen)).toBe(theirs.parse("1", frozen));
    expect(ours.stringify({ a: 1 }, frozen)).toBe(theirs.stringify({ a: 1 }, frozen));
    expect(ours.tokenize("1", frozen).length).toBe(theirs.tokenize("1", frozen).length);
  });

  it("reads options.ascii for each character of a key, as jju does", () => {
    const options = (reads: string[]) => ({
      get ascii() {
        reads.push("ascii");
        return false;
      },
    });
    const a: string[] = [];
    const b: string[] = [];
    expect(ours.stringify({ abc: 1 }, options(a))).toBe(theirs.stringify({ abc: 1 }, options(b)));
    expect(a).toEqual(b);
  });

  it("throws Node's AssertionError where a reviver breaks update's invariants, as jju does", () => {
    const error = (api: typeof ours) => {
      try {
        api.update("[1]", {}, { reviver: (k: string, v: unknown) => (k === "" ? { "0": 1 } : v) });
      } catch (e) {
        const { name, message, code, actual, expected, operator } = e as any;
        return [name, message, code, actual, expected, operator];
      }
    };
    expect(error(ours)).toEqual(error(theirs));
  });

  it.each([
    [
      "changes at every depth",
      '{"a": {"b": [1, {"c": 2}]}, "d": 3}',
      { a: { b: [3, { c: { d: 1 } }, 5], z: 1 }, d: [1] },
    ],
    [
      "additions, changes and deletions",
      "{\n  a: {x: 1}, // one\n  b: 2, /* two */\n  c: [1, 2, 3],\n}",
      { new: 0, a: { x: 2, y: 3 }, c: [4], d: { e: [] } },
    ],
    ["values that get longer and shorter", "[[1, 2], 3, {a: 1}, 4]", [1, [2, 3], 4, { b: 5 }, 6]],
    ["adding a key to an empty multiline object", "{\n  }", { a: 1 }],
    ["repeated keys", "{a: 1, b: 2, a: 3, c: 4}", { a: 5, b: 2, c: 6 }],
    [
      "a repeated key after a longer replacement",
      "{a:1,b:{x:1,x:2},c:3}",
      { a: [1], b: { x: 4 }, c: [3] },
    ],
    [
      "a repeated key with another's child between",
      "{a: {}, b: {y: 5}, a: {y: 3}}",
      { a: { y: 4 }, b: { y: 5 } },
    ],
    [
      "keys that are equal as numbers",
      "{1: 'a', '01': 'b', 0x2: 'c'}",
      { 1: "a", "01": "d", 2: "e" },
    ],
    [
      "keys to delete from the start of nested objects",
      "{\n  // a\n  a: 1,\n  // b\n  b: {/* x */ x: 1, /* y */ y: 2, z: 3},\n  /* c */ c: 3,\n  d: 4\n}",
      { b: { z: 3 }, d: 4, e: 5 },
    ],
    ["reserved keys", "{toString: 1, a: {__proto__: 2, b: 3}}", { toString: 4, a: { b: 5, c: 6 } }],
  ])("updates %s to the text jju does", (_, text, value) => {
    const update = (api: typeof ours) => {
      try {
        return api.update(text, value);
      } catch (e) {
        return String(e);
      }
    };
    expect(update(ours)).toBe(update(theirs));
  });

  it("replaces a value with one of more tokens than fit on the call stack", () => {
    const value = { a: Array.from({ length: 100_000 }, (_, i) => i), b: 2 };
    expect(ours.parse(ours.update('{"a": null, "b": 1}', value))).toEqual(
      ours.parse(JSON.stringify(value)),
    );
  });

  it.each([
    ["values that get longer", { a: [1] }],
    ["values that get longer, with keys to add", { a: [1], b: 1 }],
  ])("updates %s in less time than jju", (_, item) => {
    const object = (value: object) =>
      Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, value]));
    const [text, value] = [JSON.stringify(object({ a: 1 }), null, 2), object(item)];
    const time = (api: typeof ours) => {
      const start = process.cpuUsage();
      const result = api.update(text, value);
      const { user, system } = process.cpuUsage(start);
      return [result, user + system] as const;
    };
    const runs = [time(ours), time(ours), time(ours)];
    const [expected, limit] = time(theirs as typeof ours);
    expect(runs[0]![0]).toBe(expected);
    expect(Math.min(...runs.map(([, took]) => took))).toBeLessThan(limit);
  });

  // Quadratic work takes 256 times as long on 16 times the input, linear 16.
  it.each([
    [
      "changing every value",
      500,
      (n: number) => {
        const object = (value: number) =>
          Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));
        const [text, value] = [JSON.stringify(object(1), null, 2), object(2)];
        return () => ours.update(text, value);
      },
    ],
    ...(
      [
        ["replacing every scalar with an array", 1, [1]],
        ["growing values and adding keys", { a: 1 }, { a: [1], b: 1 }],
        ["growing values and deleting keys", { a: 1, b: 1 }, { a: [1] }],
      ] as const
    ).map(
      ([name, before, after]) =>
        [
          name,
          500,
          (n: number) => {
            const object = (value: unknown) =>
              Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));
            const [text, value] = [JSON.stringify(object(before), null, 2), object(after)];
            return () => ours.update(text, value);
          },
        ] as const,
    ),
    [
      "deleting every key",
      500,
      (n: number) => {
        const text = `{\n${Array.from({ length: n }, (_, i) => `  // note\n  "k${i}": 1,\n`).join("")}}`;
        return () => ours.update(text, { a: 1 });
      },
    ],
    [
      "editing siblings after a nested numeric key collision",
      500,
      (n: number) => {
        const object = (value: object) =>
          Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));
        const text = JSON.stringify({ first: { "1": 1, "01": 2 }, ...object({ a: 1 }) });
        const value = { first: { "1": 3, "01": 2 }, ...object({ a: [1], b: 1 }) };
        return () => ours.update(text, value);
      },
    ],
    [
      "analyzing empty containers",
      1000,
      (n: number) => {
        const text = `[${"[],".repeat(n)}[]]`;
        return () => ours.analyze(text);
      },
    ],
  ] as const)("takes linear time %s", (_, n, prepare) => {
    const fastest = (size: number) => {
      const work = prepare(size);
      return Math.min(
        ...Array.from({ length: 5 }, () => {
          const start = process.cpuUsage();
          work();
          const { user, system } = process.cpuUsage(start);
          return user + system;
        }),
      );
    };
    fastest(n);
    expect(fastest(16 * n) / fastest(n)).toBeLessThan(64);
  });
});
