// Reading takes time linear in the input, whatever the input repeats: byte
// order marks, null bytes, carriage returns, document markers, directives,
// comments, keys, warnings and white space, which the parser or an entry once
// handled with a copy or a search from the start, of the input or the line,
// for each one. Each shape runs against every entry that reads it to the end;
// yaml's `parse` stops at a second document. Writing is held to the same.
import { describe, expect, it } from "vite-plus/test";
import { parseAll } from "../src/index.ts";
import * as jsYaml from "../src/js-yaml/index.ts";
import * as jsYaml5 from "../src/js-yaml-v5/index.ts";
import { lint } from "../src/linter.ts";
import * as std from "../src/std/index.ts";
import * as yaml from "../src/yaml/index.ts";
import yamljs from "../src/yamljs/index.ts";
import { LINEAR, slope } from "./fixtures.ts";

type Read = (text: string) => unknown;
const ENTRIES: Record<string, Read> = {
  tinyaml: parseAll,
  "tinyaml/js-yaml": (text) => jsYaml.loadAll(text),
  "tinyaml/js-yaml-v5": (text) => jsYaml5.loadAll(text),
  "tinyaml/yaml": (text) => yaml.parse(text, { logLevel: "silent" }),
  "tinyaml/yamljs": (text) => yamljs.parse(text),
  // std and yaml warn as they read.
  "tinyaml/std": (text) => std.parseAll(text, { onWarning() {} }),
  linter: lint,
};
const MULTIPLE = Object.keys(ENTRIES).filter((entry) => entry !== "tinyaml/yaml");

const WARNS: Record<string, Read> = {
  "tinyaml/js-yaml": (text) => jsYaml.loadAll(text, null, { onWarning() {} }),
  "tinyaml/std": ENTRIES["tinyaml/std"]!,
};

const B = "﻿";
// Each shape, `n` times, the entries that read it to the end, or how each
// entry that reads it does, where that takes options, and the characters to
// start from, where the work that grows with the square of them is too quick
// to show over the rest at the usual 16,000.
const SHAPES: [string, (n: number) => string, (string[] | Record<string, Read>)?, number?][] = [
  ["byte order marks after `...`", (n) => `${B}a: b c\n...\n`.repeat(n), MULTIPLE],
  ["byte order marks before `---`", (n) => `${B}--- a\n...\n`.repeat(n), MULTIPLE],
  ["byte order marks before a comment and `---`", (n) => `a\n${B}# c\n---\n`.repeat(n), MULTIPLE],
  ["byte order marks in scalars", (n) => `- a${B}b\n`.repeat(n)],
  ["byte order marks in comments", (n) => `- a # c${B}\n`.repeat(n)],
  ["byte order marks that start lines", (n) => `- "a\n  ${B}b"\n`.repeat(n)],
  // The others reject a null byte before they read the input.
  ["null bytes", (n) => `- a\0b\n`.repeat(n), ["tinyaml/yaml", "tinyaml/yamljs"]],
  ["lines before a null byte", (n) => `${"- a\n".repeat(n)}\0`],
  ["CRLF line breaks", (n) => `- a\r\n`.repeat(n)],
  ["CR line breaks", (n) => `- a\r`.repeat(n)],
  ["`---` markers", (n) => `---\na\n`.repeat(n), MULTIPLE],
  ["`...` markers", (n) => `a\n...\n`.repeat(n), MULTIPLE],
  ["empty documents", (n) => `${"...\n".repeat(n)}a\n`, MULTIPLE],
  ["%YAML directives", (n) => `%YAML 1.2\n---\na\n...\n`.repeat(n), MULTIPLE],
  ["%TAG directives", (n) => `%TAG !e! tag:x,2000:\n--- !e!a b\n...\n`.repeat(n), MULTIPLE],
  [
    "unknown directives, each a warning",
    (n) => `${"%FOO bar # c\n".repeat(n)}---\na\n`,
    { ...ENTRIES, ...WARNS },
  ],
  // A document parsed inside another, while it warns.
  [
    "unknown directives, each a warning that parses a document",
    (n) => `${"%FOO bar\n".repeat(n)}---\na\n`,
    { "tinyaml/std": (text) => std.parseAll(text, { onWarning: () => std.parse("x") }) },
  ],
  [
    "unknown tags, each a warning, between tags that parse a document",
    (n) => `- !x a\n- !foo b\n`.repeat(n),
    {
      "tinyaml/yaml": (text) =>
        yaml.parse(text, {
          logLevel: "silent",
          customTags: [{ tag: "!x", resolve: () => yaml.parse("x") }],
        }),
    },
  ],
  [
    "unknown tags on one line, each a warning",
    (n) => `[${"!foo a, ".repeat(n)}]`,
    {
      "tinyaml/yaml": ENTRIES["tinyaml/yaml"]!,
      "tinyaml/yaml without prettyErrors": (text) =>
        yaml.parse(text, { logLevel: "silent", prettyErrors: false }),
    },
  ],
  [
    "unknown tags in an unknown tag's collection, as in CloudFormation",
    (n) => `- !If ["a\uFEFFb", !Ref X]\r\n`.repeat(n),
    ["tinyaml/yaml"],
    4_000,
  ],
  // yaml looks for a `]` past the tags and comments that start it.
  [
    "a second document of tags",
    (n) => `a\n---\n${"!".repeat(n)}`,
    { "tinyaml/yaml": (text) => yaml.parse(text, { logLevel: "error" }) },
  ],
  [
    "spaces inside an unknown directive",
    (n) => `%FOO a${" ".repeat(n)}b\n---\na\n`,
    ["tinyaml/yaml"],
    2_000,
  ],
  [
    "carriage returns inside a line with an error",
    (n) => `a: "x${"\r".repeat(n)}y" z`,
    ["tinyaml/yaml"],
    2_000,
  ],
  [
    "copying a merge of empty mappings",
    (n) => `s: &s [${"{}, ".repeat(n)}]\nm: &m {<<: *s}\nb:\n${"  - <<: *m\n".repeat(n)}`,
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ],
  [
    "counting recursive zero-weight aliases",
    (n) => `a: &a [${"*a, ".repeat(n)}]\nb: [${"*a, ".repeat(n)}]`,
    ["tinyaml/yaml"],
  ],
  [
    "keeping a tagged collection past the merge limit",
    (n) => {
      const keys = Array.from({ length: n }, (_, i) => `k${i}: 1`).join(", ");
      return `a: &a {${keys}}\nb: !x [${"{<<: *a}, ".repeat(n)}]`;
    },
    {
      "tinyaml/yaml": (text) =>
        yaml.parse(text, {
          merge: true,
          maxAliasCount: 2,
          customTags: [{ tag: "!x", collection: "seq", resolve: (node) => node }],
        }),
    },
  ],
  [
    "reusing zero-weight aliases in a merge",
    (n) => `a: &a []\ns: &s [${"*a, ".repeat(n)}]\nb:\n${"  - <<: *s\n".repeat(n)}`,
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ],
  [
    "reusing invalid merge sources mixed with empty mappings in pairs",
    (n) => `s: &s [${"[], {}, ".repeat(n)}]\nb:\n${"  - !!pairs [{<<: *s}]\n".repeat(n)}`,
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ],
  [
    "reusing a sequence of invalid zero-weight merge sources",
    (n) => `sources: &s [${"[], ".repeat(n)}]\nb:\n${"  - <<: *s\n".repeat(n)}`,
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ],
  [
    "merging an indirect alias first read before its mapping has keys",
    (n) => {
      const keys = Array.from({ length: n }, (_, i) => `k${i}: 1`).join("\n");
      return `&root\nfirst: {sources: &s [*root], <<: []}\n${keys}\nb:\n${"  - <<: *s\n".repeat(n)}`;
    },
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ],
  [
    "merging inside custom tags after exceeding the alias limit",
    (n) => {
      const keys = Array.from({ length: n }, (_, i) => `k${i}: 1`).join(", ");
      return `a: &a {${keys}}\nb: [*a, *a]\nc:\n${"  - !x [{<<: *a}]\n".repeat(n)}`;
    },
    {
      "tinyaml/yaml": (text) =>
        yaml.parse(text, {
          merge: true,
          maxAliasCount: 2,
          customTags: [{ tag: "!x", collection: "seq", resolve: () => 1 }],
        }),
    },
  ],
  ...[true, false].map((indirect): (typeof SHAPES)[number] => [
    indirect
      ? "merging aliases through a sequence after a recursive alias"
      : "merging a rejected sequence repeatedly",
    (n) => {
      const sources = indirect
        ? `&root\nself: *root\na: &a {${Array.from({ length: n }, (_, i) => `k${i}: 1`).join(", ")}}\nsources: &s [*a]`
        : `sources: &s [${"{k: 1}, ".repeat(n)}]`;
      return `${sources}\nb:\n${"  - <<: *s\n".repeat(n)}`;
    },
    { "tinyaml/yaml": (text) => yaml.parse(text, { merge: true, maxAliasCount: 2 }) },
  ]),
  ...[
    { suffix: "", prefix: "", item: "<<: *a" },
    { suffix: " after a recursive alias", prefix: "&root\nself: *root\n", item: "<<: *a" },
    { suffix: " from an open mapping", prefix: "&a\n", item: "<<: *a" },
    { suffix: " in pairs", prefix: "", item: "!!pairs [{<<: *a}]" },
  ].map(({ suffix, prefix, item }): (typeof SHAPES)[number] => [
    "merges past the alias limit" + suffix,
    (n) => {
      const keys = Array.from({ length: n }, (_, i) => `k${i}: 1`);
      if (prefix === "&a\n") return `${prefix}${keys.join("\n")}\nb:\n${"  - <<: *a\n".repeat(n)}`;
      return `${prefix}a: &a {${keys.join(", ")}}\nb:\n${`  - ${item}\n`.repeat(n)}`;
    },
    {
      "tinyaml/yaml": (text) =>
        yaml.parse(text, {
          logLevel: "silent",
          merge: true,
          customTags: prefix ? [] : [{ tag: "!unused", collection: "seq", resolve: () => 1 }],
        }),
    },
    3_000,
  ]),
  [
    "aliases and collections a tag discards in an anchored list",
    (n) => `&l\n- &a 1\n${"- *a\n- {<<: 1}\n- !x [1]\n".repeat(n)}`,
    {
      "tinyaml/yaml": (text) =>
        yaml.parse(text, {
          merge: true,
          maxAliasCount: 1e9,
          customTags: [{ tag: "!x", collection: "seq", resolve: () => 1 }],
        }),
    },
  ],
  ["values others read otherwise, on one line", (n) => `[${"yes, ".repeat(n)}]`, { linter: lint }],
  [
    "repeated keys where they may repeat",
    (n) => "a: x\n".repeat(n),
    {
      tinyaml: (text) => parseAll(text, { duplicateKeys: true }),
      "tinyaml/js-yaml": (text) => jsYaml.loadAll(text, null, { json: true }),
      "tinyaml/js-yaml-v5": (text) => jsYaml5.loadAll(text, null, { json: true }),
      "tinyaml/yaml": (text) => yaml.parse(text, { logLevel: "silent", uniqueKeys: false }),
      "tinyaml/yamljs": ENTRIES["tinyaml/yamljs"]!,
      "tinyaml/std": (text) => std.parseAll(text, { allowDuplicateKeys: true }),
    },
  ],
  [
    "repeated keys that share a name",
    (n) => `1: x\n"1": y\n`.repeat(n),
    { "tinyaml/yaml": (text) => yaml.parse(text, { logLevel: "silent", uniqueKeys: false }) },
  ],
  // js-yaml 5 measures the line's indentation at each tab.
  ["tabs in flow after deep indentation", (n) => `${"  ".repeat(n)}[${"a,\t".repeat(n)}a]`],
  ["spaces inside a line of a quoted scalar", (n) => `a: "x${" ".repeat(n)}y\n  z"`],
  [
    "flow sequences closed at their key's column, each a warning",
    (n) => `${"a: [\n  b\n]\n---\n".repeat(n)}`,
    WARNS,
  ],
  ["CR line breaks before warnings", (n) => `${"a: [\r  b\r]\r---\r".repeat(n)}`, WARNS],
  // The others cap how much one merge copies, or copy it as yaml does.
  [
    "a `<<` that lists one mapping over and over",
    (n) =>
      `- &a {${Array.from({ length: n }, (_, i) => `k${i}: 1, `).join("")}}\n- <<: [${"*a, ".repeat(n)}]\n`,
    ["tinyaml/std", "tinyaml/yamljs"],
  ],
  // yamljs takes other white space after a `:` on a key's line.
  ["no-break spaces after `:`", (n) => `a: x${":\u00a0x".repeat(n)}`, undefined, 64_000],
  [
    "no-break spaces after `:`, then a line separator",
    (n) => `a: x${":\u00a0x".repeat(n)}\u2028y`,
    undefined,
    64_000,
  ],
  ["comment lines", (n) => `${"# c\n".repeat(n)}a\n`],
  // yamljs reads the input again, quoted, after the `@` fails it.
  ["spaces inside a plain key", (n) => `a${" ".repeat(n)}b: @c`, ["tinyaml/yamljs"], 1_000],
  ["spaces inside a plain value", (n) => `a: @b${" ".repeat(n)}c`, ["tinyaml/yamljs"], 1_000],
  [
    "indented comments and blank lines",
    (n) => `a: @b\n${"  # c\n\n".repeat(n)}`,
    ["tinyaml/yamljs"],
  ],
  ["trailing comments", (n) => `- a # c\n`.repeat(n)],
  ["lines before an error", (n) => `${"- a\n".repeat(n)}]`],
];

describe.each(SHAPES)("reading %s", (_, text, entries = Object.keys(ENTRIES), chars) => {
  const reads = Array.isArray(entries)
    ? entries.map((entry): [string, Read] => [entry, ENTRIES[entry]!])
    : Object.entries(entries);
  it.each(reads)("takes linear time in %s", (_, read) => {
    const settle = (input: string) => {
      try {
        return read(input);
      } catch (error) {
        return error;
      }
    };
    expect(slope(text, settle, chars)).toBeLessThan(LINEAR);
  });
});

const WRITES: [string, (n: number) => string, Read, chars?: number][] = [
  [
    "blank lines padded with spaces after a long line",
    (n) => `${"word ".repeat(30)}${"\n ".repeat(n)}b`,
    (text) => yaml.stringify({ text }),
    1000,
  ],
  [
    "keys left off a list of those to keep",
    (n) => Array.from({ length: n }, (_, i) => `k${1e6 + i}`).join(" "),
    (text) => {
      const keys = text.split(" ");
      return yaml.stringify(Object.fromEntries(keys.map((key) => [`x${key}`, 1])), keys);
    },
  ],
];

describe("writing with tinyaml/yaml", () => {
  it.each(WRITES)("takes linear time for %s", (_, text, write, chars) => {
    expect(slope(text, write, chars)).toBeLessThan(LINEAR);
  });
});
