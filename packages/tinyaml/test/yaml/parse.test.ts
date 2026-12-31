import * as yaml from "yaml";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import YAML, { parse, YAMLError, YAMLParseError, YAMLWarning } from "../../src/yaml/index.ts";
import { stringifyKey } from "../../src/yaml/stringify.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

// yaml's parse or tinyaml's, with options either takes.
type Parse = (src: string, options: any) => any;

// Warnings go to process.emitWarning, as in yaml.
function warnings(): () => unknown[] {
  const spy = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  return () => spy.mock.calls.map((call) => call[0]);
}

describe("parse", () => {
  it("resolves YAML 1.2 core schema values", () => {
    expect(
      parse(
        "a: ~\nb: True\nc: 0o17\nd: 0x1F\ne: 1.5e3\nf: .inf\ng: yes\nh: 2001-12-14\ni:\nj: 1_000",
      ),
    ).toEqual({
      a: null,
      b: true,
      c: 15,
      d: 31,
      e: 1500,
      f: Infinity,
      g: "yes",
      h: "2001-12-14",
      i: null,
      j: "1_000",
    });
  });

  it("returns null for empty input and throws for several documents", () => {
    expect(parse("")).toBe(null);
    expect(parse("# just a comment\n")).toBe(null);
    expect(parse("--- a\n...\n")).toBe("a");
    const error = (() => {
      try {
        parse("a\n---\nb");
      } catch (e) {
        return e;
      }
    })() as YAMLParseError;
    expect(error).toBeInstanceOf(YAMLParseError);
    expect(error).toBeInstanceOf(YAMLError);
    expect(error.code).toBe("MULTIPLE_DOCS");
    expect(error.message).toBe(
      "Source contains multiple documents; please use YAML.parseAllDocuments() at line 2, column 1:\n\na\n---\n^\n",
    );
    // yaml counts a `...` with no document before it as an empty one.
    expect(() => parse("...\nfoo")).toThrow(/multiple documents/);
  });

  it("finds a second document where yaml does, and reports where it starts", () => {
    // yaml's span runs on to where the second document's node ends, so only
    // its start and the first line of its message count.
    const outcome = (fn: Parse, input: string, options: object) => {
      const seen = warnings();
      try {
        return { value: fn(input, options), warnings: seen() };
      } catch (e) {
        const { name, code, pos, linePos, message } = e as YAMLParseError;
        const [start] = pos;
        return {
          name,
          code,
          start,
          at: linePos?.[0],
          message: message.split("\n")[0],
          warnings: seen(),
        };
      } finally {
        vi.restoreAllMocks();
      }
    };
    for (const input of [
      // Markers in scalars, comments, flow collections and block scalars.
      "...  ",
      "a ---\nb ...",
      "# ---\na # ...\n",
      "'a\n  ---'\n",
      "[a,\n  ---]\n",
      "|\n  ---\n  ...\n",
      "%YAML 1.2\n---\na\n...\n",
      // Where the second document's node ends.
      "a\n--- b # c\n\n",
      "a\n--- [x] # c\n\nz",
      "a\n---\n- x\n # y\n# z\n # w\n",
      "a\n---\nk: v\n  # c\n\n  # d\n",
      "a\n--- |\n x\n # c\n\n",
      "a\n---\nk: v\nj:   \n",
      "a\n---  \n\n",
      "a\n--- # c\n\n# d\n",
      "a\n--- &x\n",
      "a\r\n--- b\r\n",
      "a\r\n---\r\n- x\r\n  # c\r\n",
      "...  \r\n﻿a",
      // The empty documents a `...` with none open counts.
      "...\n...\n",
      "a\n...\n...\n",
      "a\n...\n... x",
      "a\n...\n%YAML 1.2\n...\n",
      // Errors and warnings from the second document on.
      "a\n---\n[\n",
      "a\n---\nb: c: d\n",
      "a\n---\n*x\n",
      "a\n---\n- x\n- y\nz\n",
      "...\n%YAML 1.2\n?",
      "a\n...\n%FOO\n---\n!x b\n",
      // Errors in the directives of a second document, or after them.
      "a\n...\n%YAML bad\n---\nb",
      "a\n...\n%YAML bad\n%FOO\n---\nb",
      "a\n...\n%TAG ! x\n%TAG ! y\n#c\n\n---\nb",
      "a\n...\n%YAML 1.2\n---\n]",
      "a\n...\n%FOO\n--- !x ]",
      // Directives no document follows.
      "a\n...\n%FOO\n",
      "a\n...\n%YAML 1.3 # c\n",
      "...\n%FOO\n#c",
    ])
      for (const options of [{}, { prettyErrors: false }])
        expect(outcome(parse, input, options), JSON.stringify(input)).toEqual(
          outcome(yaml.parse, input, options),
        );
    // A `]` or `}` that starts one is an error of the first, in other words.
    for (const input of ["a\n...\n]\nb", "a\n--- \n}\n"]) {
      const { code, start } = outcome(yaml.parse, input, {});
      expect(outcome(parse, input, {}), JSON.stringify(input)).toMatchObject({ code, start });
    }
    // The empty node of a `...` that ends no document is resolved, which
    // the json schema rejects.
    for (const input of ["...\n", "...\n...\n", "...\na"])
      expect(outcome(parse, input, { schema: "json" }), JSON.stringify(input)).toEqual(
        outcome(yaml.parse, input, { schema: "json" }),
      );
    // Where it's to be silent, yaml returns the first, and converts no other.
    for (const input of [
      "a\n---\nb",
      "...\n...\n",
      "...\nfoo",
      "a\n--- # c\n",
      "a\n---\n[&x a, *x]",
      "a\n---\n]",
      "a\n---\n{x: 1, x: 2}",
      "a: 1\n---\n<<: 2",
      "a\n...\n%YAML bad\n---\nb",
    ]) {
      const options = { logLevel: "silent" as const, maxAliasCount: 1, merge: true };
      expect(parse(input, options), JSON.stringify(input)).toEqual(yaml.parse(input, options));
    }
    const anchors = (fn: Parse) => {
      const seen: unknown[] = [];
      fn("&a [x]\n---\n&b [y, *b]", {
        logLevel: "silent",
        onAnchor: (value: unknown, count: number) => seen.push([value, count]),
      });
      return seen;
    };
    expect(anchors(parse)).toEqual(anchors(yaml.parse));
  });

  it("reads directives after the first document as yaml does, none where it's to be silent", () => {
    warnings();
    for (const input of [
      "a\n...\n%YAML bad\n",
      "a\n...\n%YAML bad",
      "a\n...\n%TAG bad\n# c",
      "a\n...\n%FOO\n%YAML\n",
      "a\n... # c\n%YAML 1.2 x # c",
      "a\n---\nb\n...\n%TAG !x!",
      "%YAML 1.2\n---\na\n...\n%TAG !x! y z\n\n",
    ])
      expect(parse(input, { logLevel: "silent" }), JSON.stringify(input)).toEqual(
        yaml.parse(input, { logLevel: "silent" }),
      );
    // A later %YAML or %TAG directive replaces an earlier one.
    for (const input of [
      "a\n...\n%YAML 1.2\n%YAML 1.1\n",
      "a\n...\n%TAG ! !x\n%TAG ! !y\n",
      "a\n...\n%YAML 9.9\n%FOO\n",
      "%YAML 1.1\n%YAML 1.2\n---\nyes",
      "%TAG ! !x\n%TAG ! !y\n---\n!a b",
    ])
      expect(parse(input), JSON.stringify(input)).toEqual(yaml.parse(input));
  });

  it("throws YAMLParseErrors with yaml's codes, positions and excerpts", () => {
    const error = (() => {
      try {
        parse("a: 1\na: 2");
      } catch (e) {
        return e;
      }
    })() as YAMLParseError;
    expect(error).toMatchObject({
      name: "YAMLParseError",
      code: "DUPLICATE_KEY",
      pos: [5, 6],
      linePos: [
        { line: 2, col: 1 },
        { line: 2, col: 2 },
      ],
      message: "Map keys must be unique at line 2, column 1:\n\na: 1\na: 2\n^\n",
    });
    expect(() => parse('key: "open')).toThrow(YAMLParseError);
    expect(() => parse("a: 1\na: 2", { prettyErrors: false })).toThrow(/^Map keys must be unique$/);
    expect(() => parse("*nope")).toThrow(ReferenceError);
  });

  it("takes a reviver, and options in either position", () => {
    const reviver = (key: unknown, value: unknown) =>
      typeof value === "number" ? value * 2 : value;
    expect(parse("a: 1\nb: [2]", reviver)).toEqual({ a: 2, b: [4] });
    expect(parse("a: 1", { schema: "failsafe" })).toEqual({ a: "1" });
    expect(parse("a: 1", reviver, { schema: "failsafe" })).toEqual({ a: "1" });
  });

  it("supports the json, failsafe and yaml-1.1 schemas", () => {
    expect(parse('{"a": [1, true, null]}', { schema: "json" })).toEqual({ a: [1, true, null] });
    expect(() => parse("a: 1", { schema: "json" })).toThrow(/Unresolved plain scalar "a"/);
    expect(parse("a: 1\nb:", { schema: "failsafe" })).toEqual({ a: "1", b: "" });
    expect(parse("y: n\no: 0777\nt: 1:30\n<<: {m: 1}", { schema: "yaml-1.1" })).toEqual({
      true: false,
      o: 511,
      t: 90,
      m: 1,
    });
    expect(parse("%YAML 1.1\n---\nyes")).toBe(true);
    expect(parse("d: 2001-12-14", { version: "1.1" })).toEqual({
      d: new Date(Date.UTC(2001, 11, 14)),
    });
  });

  it("merges << keys when asked to", () => {
    const src = "base: &b {x: 1, y: 2}\nm:\n  <<: *b\n  y: 3";
    expect(parse(src)).toEqual({ base: { x: 1, y: 2 }, m: { "<<": { x: 1, y: 2 }, y: 3 } });
    expect(parse(src, { merge: true })).toEqual({ base: { x: 1, y: 2 }, m: { x: 1, y: 3 } });
    expect(() => parse("<<: 1", { merge: true })).toThrow(
      "Merge sources must be maps or map aliases",
    );
  });

  it("merges any number of mappings", () => {
    const sources = Array(101).fill("{}").join(",");
    for (const input of [`{<<: [${sources}]}\n`, `<<: [${sources}]\n`]) {
      expect(parse(input, { merge: true })).toEqual(yaml.parse(input, { merge: true }));
      expect(parse(input, { version: "1.1" })).toEqual({});
    }
  });

  it("copies what a merge reads, but aliases, as yaml does", () => {
    const src = "a: &x {p: &r {k: 1}, q: [1], s: *b}\nb:\n  <<: *x\nc: *r\nd: *x\n";
    const v = parse(`z: &b [0]\n${src}`, { merge: true });
    expect(v.b).toEqual(v.a);
    expect(v.b.q).not.toBe(v.a.q);
    expect(v.b.p).not.toBe(v.a.p);
    // The anchor in the merged mapping names its copy from then on.
    expect(v.c).toBe(v.b.p);
    expect(v.d).toBe(v.a);
    expect(v.b.s).toBe(v.z);
    const old = parse("a: &x {p: [1]}\nb:\n  <<: *x\n", { version: "1.1" });
    expect(old.b.p).not.toBe(old.a.p);
  });

  it("allows duplicate keys with uniqueKeys: false", () => {
    expect(parse("a: 1\na: 2", { uniqueKeys: false })).toEqual({ a: 2 });
  });

  it("reads integers as BigInt with intAsBigInt", () => {
    expect(parse("- 12345678901234567890\n- 0x10\n- 1.5", { intAsBigInt: true })).toEqual([
      12345678901234567890n,
      16n,
      1.5,
    ]);
  });

  it("resolves explicit tags, and keeps unknown ones with a warning", () => {
    const warned = warnings();
    expect(
      parse('- !!int "12"\n- !!str 1\n- !!float 1\n- !foo 123\n- !foo [1]\n- !!binary aGk='),
    ).toEqual([12, "1", "1", "123", [1], Buffer.from("hi")]);
    expect(warned()).toHaveLength(3);
    expect(warned()[0]).toBeInstanceOf(YAMLWarning);
    expect(warned()[0]).toMatchObject({ code: "TAG_RESOLVE_FAILED" });
    expect((warned()[1] as Error).message).toMatch(/^Unresolved tag: !foo at line 4/);
    expect(parse("!!set {a, b}")).toEqual(new Set(["a", "b"]));
    expect(parse("!!omap [1: a, b: 2]")).toEqual(
      new Map<unknown, unknown>([
        [1, "a"],
        ["b", 2],
      ]),
    );
    expect(() => parse("!!set {a: 1}")).toThrow(/Set items must all have null values/);
  });

  it("decodes a tag's suffix after a declared prefix only, as yaml does", () => {
    const read = (parse: (text: string) => unknown, text: string) => {
      vi.restoreAllMocks();
      const warned = warnings();
      try {
        return { value: parse(text), warnings: warned().map((w) => (w as Error).message) };
      } catch (e) {
        return { error: (e as Error).message, warnings: warned().map((w) => (w as Error).message) };
      }
    };
    for (const text of [
      "!a%21 x",
      "!a%ff x",
      "- !a%2C [x]",
      "!!%69nt 1",
      "%TAG ! tag:x,2000:\n--- !a%21 x",
      "%TAG ! !\n--- !a%21 x",
      "%TAG !e! tag:x%21/\n--- !e!a%21 x",
      "%TAG !e! %ff\n--- !e!a x",
    ])
      expect(read(parse, text), text).toEqual(read(yaml.parse, text));
  });

  it("doesn't warn with logLevel error or silent", () => {
    const warned = warnings();
    parse("!foo x", { logLevel: "error" });
    parse("!foo x", { logLevel: "silent" });
    parse("!foo x", { logLevel: undefined });
    expect(warned()).toHaveLength(0);
  });

  it("warns where yaml does, in its order", () => {
    const warned = warnings();
    for (const input of [
      "!foo x",
      "- !foo [!bar a]\n- !!binary {a: 1}\n",
      "a: !<tag:x> b",
      "%FOO bar # c\n---\na",
      "%YAML 1.3\r\n---\r\na",
      "%YAML 1.01\n---\na",
      "\uFEFF%FOO\n---\na",
      "- &a: x\n- *a:\n",
      // The excerpt takes the line before, blank or not.
      "\n!x value",
      "\r\n!x value",
      " \n!x value",
      "\n\n!x value",
      "a:\n\n  !x value",
      "\uFEFF\n!x value",
      "\uFEFF!x value",
    ]) {
      const read = (parse: (src: string) => unknown) => {
        parse(input);
        return warned().map((w) => {
          const { name, code, pos, linePos, message } = w as YAMLWarning;
          return { name, code, pos, linePos, message };
        });
      };
      const theirs = read(yaml.parse);
      vi.clearAllMocks();
      expect(read(parse), input).toEqual(theirs);
      expect(theirs.length, input).toBeGreaterThan(0);
      vi.clearAllMocks();
    }
  });

  it("reads an option set to undefined as yaml does, over the default", () => {
    warnings();
    expect(parse("a: 0o7\nb: 0b1", { version: "1.1", schema: undefined })).toEqual({
      a: 7,
      b: "0b1",
    });
    expect(parse("!!binary aGk=", { resolveKnownTags: undefined })).toBe("aGk=");
    expect(() => parse("a", { version: undefined })).toThrow(
      "Expected '1.1', '1.2' or null as first argument, but found: undefined",
    );
    expect(() => parse("a", { version: null as never })).toThrow(/null YAML version/);
    expect(parse("%YAML 1.2\n---\na", { version: undefined })).toBe("a");
  });

  it("takes the version from the last %YAML directive yaml supports", () => {
    const options = [{}, { version: "1.1" }, { version: "1.0" }];
    for (const input of [
      "﻿%YAML 1.1\n---\nyes",
      "﻿# c\n%YAML 1.1\n---\nyes",
      "%YAML 1.1\n%YAML 1.3\n---\nyes",
      "%YAML 1.3\n%YAML 1.1\n---\nyes",
      "%YAML 1.1\n%YAML 1.2\n---\nyes",
      "%TAG ! !x\n%YAML\t1.1 # c\n---\nyes",
      "%YAML 2.0\n---\nyes",
      "%YAMLX 1.1\n---\nyes",
      "# %YAML 1.1\n---\nyes",
      "# c\u2028%YAML 1.1\n---\nyes",
      // A byte order mark may start any line before the document.
      "# c\n\uFEFF%YAML 1.1\n---\nyes",
      "# c\r\n\uFEFF%YAML 1.1\r\n---\r\nyes",
      "\uFEFF\n\uFEFF# c\n\uFEFF%YAML 1.1\n---\nyes",
      "%YAML 1.1\n\uFEFF# c\n\uFEFF---\nyes",
      "\uFEFF\uFEFF%YAML 1.1\n---\nyes",
      " \n\t# c\n%YAML 1.1\n---\nyes",
      // A comment needs white space before it, and white space after the
      // version is trimmed.
      "%YAML 1.1 #c#d\n---\nyes",
      "%YAML 1.1\u00a0\n---\nyes",
      "%YAML 1.1\u2028 #c\n---\nyes",
      "%YAML\u00a01.1\n---\nyes",
    ])
      for (const o of options) {
        const read = (fn: Parse) => {
          try {
            return fn(input, { ...o, logLevel: "error" });
          } catch (e) {
            return (e as Error).message;
          }
        };
        expect(read(parse), input).toEqual(read(yaml.parse));
      }
  });

  it("reads its options in yaml's order and count", () => {
    // Through a getter and every trap, with an option neither library knows.
    const options = (log: string[], target: Record<string, unknown>) => {
      Object.defineProperty(target, "version", {
        get: () => (log.push("version"), "1.2"),
        enumerable: true,
      });
      return new Proxy(Object.assign(target, { other: 0 }), {
        get: (t, key, r) => (log.push(`get ${String(key)}`), Reflect.get(t, key, r)),
        has: (t, key) => (log.push(`has ${String(key)}`), Reflect.has(t, key)),
        ownKeys: (t) => (log.push("ownKeys"), Reflect.ownKeys(t)),
        getOwnPropertyDescriptor: (t, key) => (
          log.push(`descriptor ${String(key)}`),
          Reflect.getOwnPropertyDescriptor(t, key)
        ),
      });
    };
    const runs: [string, Record<string, unknown>][] = [
      ["a: &x 1\nb: *x", { maxAliasCount: 5, onAnchor: () => {} }],
      ["%YAML 1.1\n---\nyes", { reviver: (_: unknown, v: unknown) => v }],
      ["a\n---\nb", { logLevel: "error" }],
      ["a\n---\nb", { logLevel: "silent" }],
      ["a: [", { prettyErrors: false }],
      ["", { schema: "core", merge: true }],
    ];
    for (const [input, target] of runs) {
      const reads = (fn: Parse) => {
        const log: string[] = [];
        try {
          fn(input, options(log, { ...target }));
        } catch {}
        return log;
      };
      expect(reads(parse), input).toEqual(reads(yaml.parse));
    }
    // yaml takes the version's default from its first read, and the schema's
    // from its copy of the options for the document.
    for (const [input, value] of [
      ["yes", "yes"],
      ["%YAML 1.3\n---\nyes", true],
    ] as const) {
      let n = 0;
      const version = {
        get version() {
          return ++n === 1 ? "1.1" : "1.2";
        },
        logLevel: "error" as const,
      };
      expect(parse(input, version), input).toBe(value);
      expect(n).toBe(3);
      n = 0;
      expect(yaml.parse(input, version as never), input).toBe(value);
      expect(n).toBe(3);
    }
  });

  it("writes collection keys as flow YAML, with a warning", () => {
    const warned = warnings();
    expect(parse("[a, b]: 1\n{c: d}: 2")).toEqual({ "[ a, b ]": 1, "{ c: d }": 2 });
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toMatch(/^Keys with collection values will be stringified/);
  });

  it("writes collection keys inside others as yaml does", () => {
    warnings();
    for (const input of [
      "? {[a, b]: c}\n: d\n",
      '? {[a]: b}\n: first\n? {"[ a ]": b}\n: second\n',
      '? {[a]: b, "[ a ]": c}\n: first\n? {"[ a ]": c}\n: second\n',
      '? {"[ a ]": c, [a]: b}\n: first\n? {[a]: b}\n: second\n',
      "? [{[x]: y}]\n: z\n",
      "{{{a: 1}: 1}: 1}",
      "{{{{a: 1}: 1}: 1}: 1}",
    ])
      expect(parse(input), input).toEqual(yaml.parse(input));
    // Quoting each key in the next made this one's text 2 ** 200 long.
    const [key] = Object.keys(parse(`${"? ".repeat(200)}a`));
    expect(key!.length).toBeLessThan(1e6);
  });

  it("rejects collection keys nested deep enough to fill the heap", () => {
    warnings();
    const code = (input: string) => {
      try {
        parse(input);
      } catch (error) {
        expect(error).toBeInstanceOf(YAMLParseError);
        return (error as YAMLParseError).code;
      }
    };
    // Each level holds the text of every level inside it: 1,500 levels, 3 KB
    // of input, took over 4 GB.
    for (const [open, close] of [
      ["? ", ""],
      ["? - ", ""],
      ["{", ": 1}"],
    ]) {
      const nest = (n: number) => `${open!.repeat(n)}a${close!.repeat(n)}`;
      expect(code(nest(150)), open).toBeUndefined();
      expect(code(nest(450)), open).toBe("RESOURCE_EXHAUSTION");
      expect(code(nest(1500)), open).toBe("RESOURCE_EXHAUSTION");
    }
    // Many keys in a row add up like one deeper key.
    const row = (n: number) =>
      Array.from({ length: n }, (_, i) => `${"? - ".repeat(80)}a${i}\n`).join("");
    expect(code(row(4))).toBeUndefined();
    expect(code(row(40))).toBe("RESOURCE_EXHAUSTION");
    // One key that nests only values copies no other.
    const wide = `? ${"[".repeat(400)}a${"]".repeat(400)}\n: 1\n`;
    expect(code(wide)).toBeUndefined();
  });

  it("charges indentation for each multiline key inside nested sequences", () => {
    warnings();
    const maps = parse(`- {[${"a,".repeat(40)}]: 1}\n`.repeat(2));
    let key: unknown = maps;
    for (let i = 0; i < 20; i++) key = [key];
    let copied = 0;
    const text = stringifyKey(key, (length) => {
      copied += length;
    });
    expect(copied).toBe(text.length);
  });

  it("reserves scalar indentation before expanding multiline keys", () => {
    for (const prefix of ["a", "#", "\0"]) {
      let key: unknown = prefix + "\na".repeat(1000);
      for (let i = 0; i < 100; i++) key = [key];
      const stop = new Error("budget exhausted");
      expect(() =>
        stringifyKey(key, (length) => {
          if (length === 400) throw stop;
        }),
      ).toThrow(stop);
    }
  });

  it("tells scalar keys apart by their values before they become strings", () => {
    warnings();
    for (const input of [
      ": !x a\n!!str : b\n",
      ': a\n"": b\n',
      '1: a\n"1": b\n',
      '1: a\n"1": b\n1: c\n',
      'true: a\n"true": b\n',
      ".nan: a\n.nan: b\n",
      "1: a\n0x1: b\n",
      '{1: a, "1": b, 1: c}',
    ])
      for (const options of [{}, { uniqueKeys: false }]) {
        const outcome = (fn: (input: string, options: { uniqueKeys?: boolean }) => unknown) => {
          try {
            return { value: fn(input, options) };
          } catch (e) {
            return { message: (e as Error).message };
          }
        };
        expect(outcome(parse), input).toEqual(outcome(yaml.parse));
      }
  });

  it("compares keys with a uniqueKeys function, as yaml does", () => {
    // yaml passes its nodes, tinyaml { value }.
    const value = (node: object) => ("value" in node ? node.value : undefined);
    const same = {
      never: () => false,
      always: () => true,
      value: (a: object, b: object) => value(a) === value(b),
      lower: (a: object, b: object) =>
        String(value(a)).toLowerCase() === String(value(b)).toLowerCase(),
    };
    type Equal = (a: object, b: object) => boolean;
    for (const input of [
      "a: 1\na: 2",
      "a: 1\nb: 2",
      'a: 1\n"1": b\n1: c',
      "A: 1\na: 2",
      "{a: 1, A: 2}",
      "[a: 1, a: 2]",
    ])
      for (const [name, equal] of Object.entries(same)) {
        const outcome = (fn: (input: string, options: { uniqueKeys: Equal }) => unknown) => {
          let calls = 0;
          try {
            const result = fn(input, { uniqueKeys: (a, b) => (calls++, equal(a, b)) });
            return { value: result, calls };
          } catch (e) {
            // yaml reads on after the first error, tinyaml doesn't.
            return { message: (e as Error).message };
          }
        };
        expect(outcome(parse), `${input} ${name}`).toEqual(outcome(yaml.parse));
      }
  });

  it("limits alias expansion with maxAliasCount", () => {
    const laughs = ["a: &a [x, x]"];
    for (let i = 1; i < 8; i++) {
      const prev = String.fromCharCode(96 + i);
      laughs.push(
        `${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [*${prev}, *${prev}, *${prev}]`,
      );
    }
    const src = laughs.join("\n");
    expect(() => parse(src)).toThrow(
      "Excessive alias count indicates a resource exhaustion attack",
    );
    expect(Object.keys(parse(src, { maxAliasCount: -1 }))).toHaveLength(8);
    expect(() => parse("a: &a [1]\nb: *a", { maxAliasCount: 0 })).toThrow(
      "Alias resolution is disabled",
    );
  });

  it("weighs each alias by its anchor's node, as yaml does", () => {
    const repeat = (n: number, line: (i: number) => string) =>
      Array.from({ length: n }, (_, i) => line(i)).join("\n");
    const agree = (text: string, options?: { maxAliasCount: number }) => {
      let expected: unknown;
      try {
        yaml.parse(text, options);
        expected = "ok";
      } catch (e) {
        expected = (e as Error).message;
      }
      let actual: unknown;
      try {
        parse(text, options);
        actual = "ok";
      } catch (e) {
        actual = (e as Error).message;
      }
      expect(actual, text.slice(0, 80)).toBe(expected);
    };
    let nested = "[0]";
    for (let i = 0; i < 12; i++) nested = `[&a${i} ${nested}, *a${i}]`;
    agree(nested);
    // Scalars count too, an alias in an anchor weighs as many as its count
    // when that anchor is first aliased, and empty collections nothing.
    agree(`a: &x 1\n${repeat(99, (i) => `b${i}: *x`)}`);
    agree(`a: &x 1\n${repeat(100, (i) => `b${i}: *x`)}`);
    agree(`a: &x 1\nb: &y [${Array(50).fill("*x").join(", ")}]\nc: *y\n`);
    agree(`a: &x 1\nb: &y [*x]\n${repeat(40, (i) => `x${i}: *x`)}\nc: *y\nd: *y\n`);
    agree(`a: &x 1\nb: &y [*x]\n${repeat(40, (i) => `x${i}: *x`)}\nc: *y\n`);
    agree(`a: &e []\n${repeat(150, (i) => `b${i}: *e`)}`);
    agree(`a: &e [[]]\n${repeat(150, (i) => `b${i}: *e`)}`);
    agree(`a: &e [1]\n${repeat(150, (i) => `b${i}: *e`)}`);
    agree(`a: &a [*a, 1]\n${repeat(60, (i) => `b${i}: *a`)}`);
    agree("a: &x 1\nb: *x\nc: *x\n", { maxAliasCount: 2 });
    agree("a: &x 1\nb: *x\nc: *x\n", { maxAliasCount: 3 });
    // An anchor's weight counts what's in its node after the alias too, and
    // in its nested anchored collections, whether or not they're done.
    agree("&a [&b [0],*a,*b]", { maxAliasCount: 3 });
    agree(`&a [&b [0],*a,${Array(50).fill("*b").join(",")}]`);
    agree("&a [&b [*a,0]]", { maxAliasCount: 1 });
    agree(`&a [&b [*a,0],${Array(101).fill("*a").join(",")}]`);
    agree("&a1 [&a3 [null,*a1,*a3],0]", { maxAliasCount: 3 });
    agree("&a0 [*a0,&a0 {k0: *a0}]", { maxAliasCount: 2 });
    agree("&a0 {k0: &a3 [*a3,*a0]}", { maxAliasCount: 2 });
    const cyclic = parse("&a [&b [0],*a,*b]", { maxAliasCount: 3 }) as unknown[];
    expect(cyclic[1]).toBe(cyclic);
    expect(cyclic[2]).toBe(cyclic[0]);
    // yaml reports what it finds reading the document first.
    agree(`a: &x 1\n${repeat(100, (i) => `b${i}: *x`)}\na: 2\n`);
    agree(`a: &x 1\n${repeat(100, (i) => `b${i}: *x`)}\n---\nb: 1\n`);
  });

  it("stops counting aliases at once on an expanding graph", () => {
    let nested = "[0]";
    for (let i = 0; i < 64; i++) nested = `[&a${i} ${nested}, *a${i}]`;
    // 28 levels used to take seconds. The best of three runs, so a pause of
    // the process doesn't count as parser work.
    let fastest = Infinity;
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      expect(() => parse(nested)).toThrow("Excessive alias count");
      fastest = Math.min(fastest, performance.now() - start);
    }
    expect(fastest).toBeLessThan(1000);
    // An alias costs a step per anchored collection it's in, while it's under
    // the limit, so eight times the input takes about eight times as long,
    // not 64. A warm-up run and the best of five, and a bound of 32, since a
    // busy CI runner can slow one side two or three times.
    const spread = (n: number) =>
      `- &s x\n${Array.from({ length: n }, (_, i) => `- &r${i} [*s]`).join("\n")}`;
    const best = (text: string) => {
      parse(text, { maxAliasCount: -1 });
      let fastest = Infinity;
      for (let run = 0; run < 5; run++) {
        const begin = performance.now();
        expect(() => parse(text, { maxAliasCount: 1000 })).toThrow("Excessive alias count");
        parse(text, { maxAliasCount: -1 });
        fastest = Math.min(fastest, performance.now() - begin);
      }
      return fastest;
    };
    expect(parse(spread(20_000), { maxAliasCount: -1 })).toHaveLength(20_001);
    expect(best(spread(40_000)) / best(spread(5_000))).toBeLessThan(32);
  });

  it("disables every alias with maxAliasCount: 0", () => {
    for (const value of ["text", "1", "null", "", "[1]"])
      expect(() => parse(`a: &a ${value}\nb: *a`, { maxAliasCount: 0 })).toThrow(
        new ReferenceError("Alias resolution is disabled"),
      );
    expect(parse("a: &a 1", { maxAliasCount: 0 })).toEqual({ a: 1 });
  });

  it("counts lines in a lineCounter as yaml does", () => {
    for (const input of [
      "",
      "a",
      "a: 1\nb: 2\n",
      "\uFEFFa: 1\r\nb: |\r\n  x\r\n\r\n  y\r\n",
      "a: 'x\n  y'\nb: \"p\n\n  q\"\nc: d\n  e\n",
      "# c\n%YAML 1.1\n---\n- [a,\n  b]\n...\n",
    ]) {
      const counters = [new yaml.LineCounter(), new yaml.LineCounter()];
      parse(input, { lineCounter: counters[0] } as never);
      yaml.parse(input, { lineCounter: counters[1] });
      expect(counters[0]!.lineStarts, JSON.stringify(input)).toEqual(counters[1]!.lineStarts);
    }
    const counter = new yaml.LineCounter();
    parse("a: 1\nb: 2\n", { lineCounter: counter, prettyErrors: false } as never);
    expect(counter.linePos(5)).toEqual({ line: 2, col: 1 });
  });

  it("drops one leading byte order mark and keeps marks in scalar content", () => {
    for (const text of [
      "\uFEFFa: x\n",
      "\uFEFF\uFEFFa: x\n",
      "\uFEFF# comment\r\n\uFEFFa: x\r\n",
      "\uFEFFa: |\n  \uFEFFtext\n",
    ])
      expect(parse(text), JSON.stringify(text)).toEqual(yaml.parse(text));
  });

  it("points into the source through CRLFs and byte order marks", () => {
    warnings();
    const at = (text: string) => {
      try {
        parse(text);
      } catch (e) {
        return (e as YAMLParseError).pos;
      }
    };
    for (const text of [
      "\uFEFFa: 1\na: 2",
      "\uFEFFa: 1\r\na: 2",
      "%FOO\r\n---\r\na: 1\r\na: 2",
      "\uFEFF]",
      "a\n...\n\uFEFF]",
    ])
      expect(at(text), JSON.stringify(text)).toEqual(yaml.parseDocument(text).errors[0]?.pos);
    expect(at("\uFEFFa: [1")).toEqual([6, 7]);
    // yaml points at the key's start and spans to the `:`, with \n too.
    expect(at("a\r\nb: [\r\n")).toEqual([4, 5]);
    // From past the byte order mark that starts the second document.
    expect(at("a\r\n...\r\n\uFEFFb: c\r\n")).toEqual([9, 10]);
  });

  it("supports custom scalar tags", () => {
    const regexp = {
      tag: "!re",
      resolve: (str: string) => new RegExp(str),
    };
    expect(parse("!re ^a+$", { customTags: [regexp] })).toEqual(/^a+$/);
    expect(parse("- !!timestamp 2001-12-14", { customTags: ["timestamp"] })).toEqual([
      new Date(Date.UTC(2001, 11, 14)),
    ]);
  });

  it("keeps a key a custom tag resolves to undefined, as yaml does", () => {
    const customTags = [{ tag: "!u", resolve: () => undefined }];
    expect(parse("!u x: 1", { customTags })).toEqual({ undefined: 1 });
    expect(yaml.parse("!u x: 1", { customTags })).toEqual({ undefined: 1 });
  });

  it("has a default export like yaml's namespace", () => {
    expect(YAML.parse("a: 1")).toEqual({ a: 1 });
    expect(typeof YAML.stringify).toBe("function");
  });

  it("reads a flow node's properties across lines, as yaml does", () => {
    // tinyaml's carets mark one character, not the whole property.
    const outcome = (parse: (text: string) => unknown, text: string) => {
      try {
        return { value: parse(text) };
      } catch (e) {
        return { code: (e as YAMLParseError).code, message: (e as Error).message.split("\n")[0] };
      }
    };
    for (const text of [
      "[!!str \n &c c]",
      "[&a \n &b c]",
      "[!!str \n !!str c]",
      "[&a \n !!str c]",
      "[&a\n &b c]",
      "{a: &a \n &b c}",
      "[!!str # c\n &c c]",
      "[!!str \n &c \n c]",
      "[&a \n !!str \n &b c]",
      "{&a \n !!str k: v}",
      "{? &a \n &b k: v}",
      "[&a \n !!str ]",
      "[&a &b c]",
      "- !!str \n  &c c",
      "a: !!str \n  &c c",
      "- &a \n  &b c",
      "a: &a \n  &b c",
      "? &a \n  &b c",
      "- &a \n  !!str &b c",
      "- &a # c\n  &b |\n  x",
      "- &a \n  &b - x",
      "- &a \n  !!str \n  &b c",
      "a: &a \n  &b k: v",
      "&a \n&b c",
    ])
      expect(outcome(parse, text), text).toEqual(outcome(yaml.parse, text));
  });

  it("finds the lines a flow sequence's implicit key spans as yaml does", () => {
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const outcome = (fn: Parse, text: string) => {
      try {
        return fn(text, {});
      } catch {
        return "throws";
      }
    };
    for (const text of [
      // Lines its properties end count only in a collection around it.
      "[!k\n [a]: b]",
      "[!k\n a: b]",
      "[[!k\n a]: b]",
      "[[a: !k\n b]: c]",
      "[[!k\n a: b]]",
      // Lines in a collection count, but not those right after one in it.
      "[[a,\n b]: c]",
      "[[a\n]: c]",
      "[{a: b\n}: c]",
      '[[a, "x\n y"]: c]',
      "[[[a,\n b]]: c]",
      "[[a, [b]\n]: c]",
      "[[[[b]\n]]: d]",
      "[{a: [b]\n}: d]",
      "[[a]\n : b]",
      "[!k [a]\n: b]",
      '["a"\n: c]',
      // And so in a block key.
      "x: 1\n[a,\n b]: c",
      "x: 1\n[[a]\n]: c",
      "[[a]\n]: c",
      "[!k\n a]: b",
    ])
      expect(outcome(parse, text), JSON.stringify(text)).toEqual(outcome(yaml.parse, text));
  });

  it("reads any character as text, as yaml does", () => {
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const contexts = [
      (x: string) => `a${x}b: c${x}`,
      (x: string) => `[a${x}b, {c${x}: d}]`,
      (x: string) => `- '${x}'\n- "${x}\n  ${x}"`,
      (x: string) => `|\n a${x}b\n`,
      (x: string) => `# ${x}\n&a${x} a # ${x}`,
      (x: string) => `%FOO ${x}\n--- !<a${x}b> c`,
    ];
    for (let code = 0; code < 0xa0; code++) {
      if (code === 9 || code === 10 || code === 13 || (code > 31 && code < 127)) continue;
      for (const context of contexts) {
        const text = context(String.fromCharCode(code));
        expect(parse(text), JSON.stringify(text)).toEqual(yaml.parse(text));
      }
    }
  });

  it("warns about scalars the compat schema reads as another type", () => {
    const warned = warnings();
    const read = (parse: Parse, input: string, options: yaml.ParseOptions) => {
      const value = parse(input, { prettyErrors: false, ...options });
      const out = warned().map((w) => {
        const { code, pos, message } = w as YAMLWarning;
        return { code, pos, message };
      });
      vi.clearAllMocks();
      return { value, out };
    };
    for (const [input, options] of [
      ["yes\n", { compat: "yaml-1.1" }],
      ["a: yes # yes\nyes : no\n0b11: [on, y, '1_000', 1_000]\n12:30: {2001-12-14: 010}\n", {}],
      ["? yes\n: no\n", {}],
      ["- !!str yes\n- 'no'\n- n\n", {}],
      ["<<: {a: 1}\nb: <<\n", { merge: true }],
      ["<<: {a: 1}\nb: <<\n", {}],
      ["a: yes\nb: 010\n", { version: "1.1", compat: "core" }],
      ["a: yes\nb: 010\n", { compat: ["bool"] }],
      ["a:\nb: c\n", { compat: "json" }],
      ["%TAG !e! tag:yaml.org,2002:\n---\na: yes\n", {}],
      ["a: x\n", { compat: [{ tag: "!x", default: true, test: /^x$/, resolve: () => 1 }] }],
    ] as [string, yaml.ParseOptions][]) {
      const opts = { compat: "yaml-1.1", ...options };
      const theirs = read(yaml.parse, input, opts);
      expect(read(parse, input, opts), input).toEqual(theirs);
      expect(theirs.out.length, input).toBeGreaterThan(0);
    }
    expect(() => parse("a", { compat: "nope" })).toThrow('Unknown schema "nope"');
  });

  it("reads keys only tags give their original values in !!set, !!omap and !!pairs", () => {
    for (const input of [
      '!!set {1: null, "1": null}\n',
      'a: {1: foo}\nb: !!set {"1": null}\n',
      '!!omap [{1: one}, {"1": two}]\n',
      "!!omap [~, {}]\n",
      "!!omap [a, {b: c}, [1], {[2]: 3}]\n",
      "!!pairs [null, ~, a, 1, {}, {b: c}, {2: d}]\n",
      "!!set {? [1, 2]}\n",
    ]) {
      const outcome = (parse: (input: string) => unknown) => {
        try {
          return { value: parse(input) };
        } catch (e) {
          return { message: (e as Error).message };
        }
      };
      warnings();
      expect(outcome(parse), input).toEqual(outcome(yaml.parse));
    }
  });

  it("resolves a custom tag with default: 'key' only for keys", () => {
    const special = {
      tag: "!special",
      default: "key" as const,
      test: /^special$/,
      resolve: () => 42,
    };
    for (const input of [
      "value: special\n",
      "special\n",
      "special: v\n",
      "? special\n: w\n",
      "{special: v, k: special}\n",
      "[special, special: v]\n",
      "a: &x special\n*x : 1\n",
      "a: special\n'special': 1\n",
      "a: special\n? []\n: 1\n",
    ]) {
      warnings();
      expect(parse(input, { customTags: [special] }), input).toEqual(
        yaml.parse(input, { customTags: [special] }),
      );
    }
    // An alias as a key isn't the merge key before it.
    const input = "x: &b k\ny: {<<: {a: 1}, *b : 2}\nz: <<\n? *b\n: 3\n";
    expect(parse(input, { merge: true })).toEqual(yaml.parse(input, { merge: true }));
  });

  it("passes collection tags yaml's nodes, in part", () => {
    warnings();
    const tag = (collection: "map" | "seq", resolve: (node: any) => unknown) => ({
      customTags: [{ tag: "!t", collection, resolve }],
    });
    const seq = "!t [a, 1, [x], {k: v}]";
    const map = "!t {a: 1, 2: b, c: [x], n: }";
    for (const [input, options] of [
      ["!t [a, b]", tag("seq", (node) => node.items.map((i: any) => i.value).join(","))],
      ["!t [a, b]", tag("seq", () => undefined)],
      [seq, tag("seq", (node) => node)],
      [seq, tag("seq", (node) => [0, "1", 4, -1].map((i) => [node.get(i), node.has(i)]))],
      [seq, tag("seq", (node) => [node.get(0, true).value, node.get(3).get("k"), node.toJSON()])],
      [seq, tag("seq", (node) => node.items.map(String))],
      [map, tag("map", (node) => [node.get("a"), node.get(2), node.get("2"), node.has("n")])],
      [map, tag("map", (node) => [node.get("n"), node.get("c").items[0].value, node.toJSON()])],
      ["!t {1: a, '1': b}", tag("map", (node) => node.items.map((p: any) => p.key.value))],
      ["!t {a: !t {b: 1}}", tag("map", (node) => ({ wrapped: node.toJSON() }))],
      [
        "a: !t [1]",
        tag("seq", () => {
          throw new Error("boom");
        }),
      ],
      ["!t a", { customTags: [{ tag: "!t", resolve: (...args: unknown[]) => args[2] }] }],
    ] as [string, yaml.ParseOptions][]) {
      const outcome = (parse: Parse) => {
        try {
          return { value: parse(input, options) };
        } catch (e) {
          const { message, code, pos } = e as YAMLParseError;
          return { message, code, pos };
        }
      };
      const theirs = outcome(yaml.parse);
      // yaml passes its internal _directives too.
      if (theirs.value?._directives) delete theirs.value._directives;
      expect(outcome(parse), input).toEqual(theirs);
    }
  });

  it("calls onAnchor with each anchored value and its count", () => {
    warnings();
    for (const [input, options] of [
      ["a: &a {x: 1}\nb: *a\n", {}],
      ["a: &a 1\nb: &b [2]\nc: *a\nd: *a\n", {}],
      ["a: &a 1\nb: *a\nc: &a 2\nd: *a\ne: *a\n", {}],
      ["a: &a\n  b: &b [1, &c 2]\nc: *b\nd: *c\n", {}],
      ["&r [1, *r]\n", {}],
      ["a: &a\nb: *a\nc: &s !!set {x: }\nd: *s\n", {}],
      ["a: &a 1\nb: *a\n", { maxAliasCount: -1 }],
      ["a: &a {x: &x [1]}\nc: *x\nb:\n  <<: *a\n  y: *x\nd: *x\n", { merge: true }],
      ["o: &o [1]\na: &a {x: *o, y: &y [2], z: *y}\nb: {<<: *a}\nc: *o\n", { merge: true }],
    ] as [string, yaml.ParseOptions][]) {
      const seen = (parse: Parse) => {
        const calls: [unknown, number][] = [];
        const value = parse(input, {
          ...options,
          onAnchor: (v: unknown, count: number) => calls.push([v, count]),
        });
        // Which part of the value each anchored one is.
        const where = (v: unknown, at: unknown = value, path = ""): string | undefined => {
          if (v === at) return path || "/";
          if (!at || typeof at !== "object" || typeof v !== "object") return undefined;
          for (const [k, x] of Object.entries(at)) {
            const found = x !== at && where(v, x, `${path}/${k}`);
            if (found) return found;
          }
        };
        return { value, calls: calls.map(([v, count]) => [v, count, where(v)]) };
      };
      expect(seen(parse), input).toEqual(seen(yaml.parse));
    }
  });

  describe("with tags and merges, as yaml converts its nodes", () => {
    // The value, or the error, and onAnchor's calls. Symbols and Maps show
    // as strings and entries, which toEqual can compare.
    const outcome = (parse: Parse, input: string, options: any) => {
      const calls: unknown[] = [];
      const show = (value: unknown): unknown =>
        typeof value === "symbol"
          ? String(value)
          : value instanceof Map
            ? [...value].map(([k, v]) => [show(k), show(v)])
            : value instanceof Set
              ? [...value].map(show)
              : value;
      try {
        const value = parse(input, {
          ...options,
          onAnchor: (...args: unknown[]) => calls.push(args),
        });
        return { value: show(value), calls };
      } catch (e) {
        const { name, message, code, pos } = e as YAMLParseError;
        return { name, message, code, pos };
      }
    };
    const agree = (cases: [string, any][]) => {
      warnings();
      for (const [input, options] of cases)
        expect(outcome(parse, input, options), input).toEqual(outcome(yaml.parse, input, options));
    };
    const tag = (collection: "map" | "seq", resolve: (node: any) => unknown, more = {}) => ({
      customTags: [{ tag: "!x", collection, resolve }],
      ...more,
    });
    const pairs = (node: any) =>
      node.items.map((p: any) => [String(p.key?.value), p.value?.value ?? String(p.value)]);
    const key = { customTags: [{ tag: "!key", default: "key", test: /^KEY$/, resolve: () => 42 }] };

    it("gives a collection tag each pair as written", () => {
      agree([
        ['!x {1: a, "1": b}', tag("map", pairs)],
        ["!x {a: 1, b: 2, a: 3}", tag("map", pairs, { uniqueKeys: false })],
        ['!x {null: 1, "": 2, ~: 3}', tag("map", pairs, { uniqueKeys: false })],
        ['!x {b: x, "1": y, 1: z, c: w}', tag("map", pairs)],
        ["!!set {b, 1, a, '0'}", {}],
        ['!!pairs [1: a, "1": b, ~: c]', {}],
        ['!!omap [1: a, "1": b]', {}],
      ]);
    });

    it("reads a key's anchor as the key a tag reads", () => {
      agree([
        ["&a KEY: 1\nb: *a", key],
        ["{&a KEY: 1, b: *a}", key],
        ["? &a KEY\n: 1\nb: *a", key],
        ["[&a KEY: 1, *a]", key],
        ["[&a KEY, *a]", key],
        ["a: &a KEY\nKEY: *a", key],
      ]);
    });

    it("checks a tagged collection's pairs before merging them", () => {
      const merge = { merge: true };
      agree([
        ["!!set {<<: {a: null}}", merge],
        ["!!set {<<: {a: }, b: }", merge],
        ["!!set {<<: [{a: }], b: }", merge],
        ["!!set {<<: }", merge],
        ["!!omap [<<: {a: 1}]", merge],
        ["!!omap [<<: {a: 1}, <<: {b: 2}]", merge],
        ["!!omap [<<: 1]", merge],
        ["!!omap [a: {<<: 1}]", merge],
        ["!!pairs [<<: [{a: 1}, {a: 2, b: 3}]]", merge],
        ["!!pairs [<<: 1]", merge],
        ["!x {<<: {a: 1}, b: 2}", tag("map", pairs, merge)],
        ["!x [{<<: {a: 1}, b: 2}]", tag("seq", (node) => node.items[0].items.map(String), merge)],
        ["!x [{<<: {a: 1}, b: 2}]", tag("seq", (node) => node.toJSON(), merge)],
        ["a: {<<: 1}\nb: !!set {x: 1}", merge],
        ["c: {<<: 1}\na: &a [1]\nb: [*a, *a, *a]", { merge: true, maxAliasCount: 2 }],
        ["a: &a [1]\nb: [*a, *a, *a]\nc: {<<: 1}", { merge: true, maxAliasCount: 2 }],
        ["a: &a !!timestamp 2001-01-01\nb: {<<: *a}", merge],
        ["a: &a !!omap [x: 1]\nb: {<<: *a}", merge],
        ["a: &a !x {y: 1}\nb: {<<: *a}", tag("map", () => ({ z: 2 }), merge)],
        ["a: &a !x {y: 1}\nb: {<<: *a}", tag("map", (node) => node, merge)],
      ]);
    });

    it("leaves out what a collection tag discards", () => {
      const drop = (more = {}) => tag("seq", () => 42, more);
      agree([
        ["!x [&a 1, *a]", drop({ maxAliasCount: 1 })],
        ["!x [&a 1, *a]", drop()],
        ["!x [&a 1, *a]", drop({ maxAliasCount: 0 })],
        ["a: &c !x [&a 1, *a]\nb: *c\nd: *c", drop()],
        ["!x [{<<: 1}]", drop({ merge: true })],
        ["a: !x [&a 1, *a]", tag("seq", (node) => node)],
        ["a: &a [1]\nb: !x [*a]", drop()],
        ["a: &a {k: 1}\nb: !x [{<<: *a}, *a]\nc: *a", drop({ merge: true })],
      ]);
    });

    it("points warnings at tags in and around each other as yaml does", () => {
      const seen = warnings();
      for (const input of [
        "- !a [b, !c d, !e {f: !g h}]\n- !i [!j k]\n",
        "- !a [b,\r\n !c d,\r\n !e {f: !g h}]\r\n- !i [\r\n  !j k]\r\n",
        "\uFEFF!a [b,\r\n !c d]\r\n",
        "%FOO a  b \t # c\n%BAR\t \n---\n!a [!b c]",
      ]) {
        const told = (parse: Parse) => {
          const from = seen().length;
          parse(input, {});
          return (seen().slice(from) as YAMLWarning[]).map(({ message, code, pos, linePos }) => ({
            message,
            code,
            pos,
            linePos,
          }));
        };
        expect(told(parse), input).toEqual(told(yaml.parse));
      }
    });

    it("merges in a !!pairs item as in a mapping", () => {
      const merge = { merge: true };
      agree([
        ['!!pairs [<<: {1: first, "1": second}]', merge],
        ["!!pairs [<<: [{a: 1}, {b: 2}]]", merge],
        ["a: &a {x: 1}\nb: !!pairs [<<: [*a, {x: 2, y: 3}], c]", merge],
        ["!!pairs [<<: []]", merge],
      ]);
      // A merge copies what it reads.
      const shared = (parse: Parse) => {
        const { base, copy } = parse("base: &b {x: {v: 1}}\ncopy: !!pairs [<<: *b]", merge);
        return base.x === copy[0].x;
      };
      expect(shared(parse)).toBe(shared(yaml.parse));
    });

    it("checks a merge of nothing against a collection tag", () => {
      const merge = { merge: true };
      agree([
        ["!!set {<<: []}", merge],
        ["!!omap [{x: 1, <<: []}]", merge],
        ["!!omap [<<: []]", merge],
        ["{<<: [], c: 3, <<: [{a: 1}, {b: 2}]}", merge],
        ["!x {<<: [], a: 1}", tag("map", pairs, merge)],
      ]);
    });

    it("gives a collection tag null for a pair without a value", () => {
      const nulls = (node: any) =>
        node.items.map((p: any) =>
          (p.items ?? [p]).map((q: any) => [q.key === null, q.value === null]),
        );
      agree([
        ...["!x {a}", "!x {a: }", "!x {: a}", "!x {? : x}", "!x\n? : x", "!x {a, b: , c}"].map(
          (input): [string, any] => [input, tag("map", nulls)],
        ),
        ["!x\n? a\n? b\n: 1", tag("map", nulls)],
        ["!x {? }", tag("map", nulls)],
        ...["!x [a: ]", "!x [? a]", "!x [{a}]", "!x [a]"].map((input): [string, any] => [
          input,
          tag("seq", nulls),
        ]),
        ["!x {a, b: }", tag("map", (node) => [node.get("a"), node.has("a"), node.get("a", true)])],
        ["!!set {a, b}", {}],
        ["!!set\n? a\n? b: \n", {}],
        ["!!omap [{a}, ? b]", {}],
        ["!!pairs [{a}, ? b, c: ]", {}],
      ]);
    });

    it("merges the first of the keys that share a name", () => {
      const merge = { merge: true };
      agree([
        ['base: &a {1: first, "1": second}\ncopy: {<<: *a}', merge],
        ["base: &a {~: 1, true: 2, [a, b]: 3, {x: 1}: 4}\ncopy: {<<: *a}", merge],
        ["base: &a {a: 1, a: 2}\ncopy: {<<: *a}", { ...merge, uniqueKeys: false }],
        ['a: &a {1: x}\nb: &b {"1": y}\nc: {<<: [*b, *a]}\nd: {<<: [*a, *b]}', merge],
        ['a: &a {<<: {1: x}, "1": y}\nc: {<<: *a}', merge],
        ['a: &a {"1": y, <<: {1: x}}\nc: {<<: *a}', merge],
        ['copy: {<<: {1: first, "1": second}}', merge],
      ]);
    });

    it("merges nothing from a !!set, where yaml splits each member", () => {
      const input = "{<<: !!set {abc}}";
      expect(parse(input, { merge: true })).toEqual({});
      expect(yaml.parse(input, { merge: true })).toEqual({ a: "b" });
    });

    it("gets null from a sequence, and undefined from a mapping", () => {
      agree([
        ["!x [null]", tag("seq", (node) => [node.get(0)])],
        [
          "!x [null, ~, 1, '']",
          tag("seq", (node) => [
            ...[0, 1, 5, "1", null, -1, "0"].map((i) => [node.get(i), node.has(i)]),
            node.get(0, true).value,
          ]),
        ],
        [
          "!x {a: null, b: , 1: x, null: y, ~: z}",
          tag(
            "map",
            (node) => [
              ...["a", "b", 1, "1", null, "null", "zz", undefined].map((k) => [
                node.get(k),
                node.has(k),
              ]),
              node.get("a", true).value,
            ],
            { uniqueKeys: false },
          ),
        ],
      ]);
    });
  });

  it("revives only the entries an array had", () => {
    const reviver = function (this: any, key: unknown, value: unknown) {
      if (key === "0") this.push(10);
      return typeof value === "number" ? value + 1 : value;
    };
    expect(parse("[1, 2]\n", reviver)).toEqual(yaml.parse("[1, 2]\n", reviver));
    const remover = function (this: any, key: unknown, value: unknown) {
      if (key === "a") {
        delete this.b;
        this.c = 5;
      }
      return typeof value === "number" ? value + 1 : value;
    };
    expect(parse("a: 1\nb: 2\n", remover)).toEqual(yaml.parse("a: 1\nb: 2\n", remover));
  });

  it("rejects a tab that indents a later entry, as yaml does", () => {
    const error = (read: Parse, text: string) => {
      try {
        return read(text, {});
      } catch (e) {
        const { name, code, linePos } = e as YAMLParseError;
        return { name, code, linePos };
      }
    };
    for (const text of ["a:\n  - b\n \t- c", "a:\n  ? b\n \t: c", "- - a\n \t- b", "  a:\n \t- b"])
      expect(error(parse, text), JSON.stringify(text)).toEqual(error(yaml.parse, text));
  });

  it("rejects too little indentation after an escaped line break, as yaml does", () => {
    for (const text of ['a: "x\\\ny"', '- "x\\\ny"']) {
      expect(() => yaml.parse(text), text).toThrow(yaml.YAMLParseError);
      expect(() => parse(text), text).toThrow(YAMLParseError);
    }
    expect(parse('a: "x\\\n y"')).toEqual(yaml.parse('a: "x\\\n y"'));
  });

  it("rejects a `<<` item of !!pairs with nothing to merge, as yaml does", () => {
    const outcome = (fn: Parse, text: string, options: object) => {
      try {
        return fn(text, options);
      } catch (e) {
        return [Object.getPrototypeOf(e) === Error.prototype, (e as Error).message];
      }
    };
    for (const options of [{}, { merge: true }, { version: "1.1" }])
      for (const text of [
        "!!pairs [!!merge <<]",
        "!!pairs [<<]",
        "!!pairs\n- <<\n- a\n",
        "!!pairs [&x <<, b]",
        '!!pairs ["<<"]',
        "!!pairs [<<: {a: 1}]",
        "- <<\n- !!pairs ['<<']",
        "!!omap [<<]",
      ])
        expect(outcome(parse, text, options), text).toEqual(outcome(yaml.parse, text, options));
    expect(outcome(parse, "!!pairs [<<]", { merge: true })).toEqual([
      true,
      "Merge sources must be maps or map aliases",
    ]);
  });

  it("agrees with yaml on assorted documents", () => {
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const docs = [
      "a:\n  - b\n  - c: d\n    e: |\n      text\n      more\n",
      "- >-\n  folded\n  text\n\n  para\n- 'single ''quoted'''\n- \"esc\\t\\u263A\"",
      "anchors:\n  - &x {k: v}\n  - *x\nflow: {a: [1, 2], b: {c: null}}",
      "? complex\n: value\n? [a]\n: b",
      "%TAG !e! tag:example.com,2000:\n---\n- !e!foo bar",
      "key: value # comment\n# another\nother: 'x'",
    ];
    for (const doc of docs) expect(parse(doc)).toEqual(yaml.parse(doc));
  });
});
