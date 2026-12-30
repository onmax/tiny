import { describe, expect, it } from "vite-plus/test";
import { scan } from "../src/detect.ts";
import { apply, plan } from "../src/migrate.ts";
import { FOUR, installed, project, read, slope, type Files } from "./fixture.ts";

const RANGES = {
  tinyaml: "^1.2.0",
  tinyjson5: "^1.2.0",
  tinyini: "^1.2.0",
  tinylinkify: "^1.2.0",
};

const migrate = (root: string, names: string[]) => {
  const result = plan(scan(root), names, RANGES);
  apply(root, result);
  return result;
};

describe("plan", () => {
  it("points each import at the drop-in for the installed version", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0", json5: "^1.0.0", ini: "^1.3.0" } },
      ...installed("js-yaml", "4.1.0"),
      ...installed("json5", "1.0.2"),
      ...installed("ini", "1.3.8"),
      "src/a.ts": `import yaml from "js-yaml";\nimport JSON5 from 'json5';\nimport { join } from "node:path";\n`,
      "src/b.cjs": `const ini = require("ini");\nmodule.exports = () => import("json5");\n`,
      "src/c.js": `export const name = "js-yaml";\n`,
    });
    const result = migrate(root, ["js-yaml", "json5", "ini"]);
    expect(read(root, "src/a.ts")).toBe(
      `import yaml from "tinyaml/js-yaml";\nimport JSON5 from 'tinyjson5/json5-v1';\nimport { join } from "node:path";\n`,
    );
    expect(read(root, "src/b.cjs")).toBe(
      `const ini = require("tinyini/ini-v1");\nmodule.exports = () => import("tinyjson5/json5-v1");\n`,
    );
    expect(read(root, "src/c.js")).toBe(`export const name = "js-yaml";\n`);
    expect(result.edits.map(({ file, changes }) => ({ file, changes }))).toEqual([
      {
        file: "src/a.ts",
        changes: [
          { line: 1, from: "js-yaml", to: "tinyaml/js-yaml" },
          { line: 2, from: "json5", to: "tinyjson5/json5-v1" },
        ],
      },
      {
        file: "src/b.cjs",
        changes: [
          { line: 1, from: "ini", to: "tinyini/ini-v1" },
          { line: 2, from: "json5", to: "tinyjson5/json5-v1" },
        ],
      },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it("migrates escaped specifiers and import.meta.resolve before removing the original", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "escaped.js": String.raw`import { load } from 'js\u002dyaml';`,
      "resolved.mjs": `export const yaml = await import(import.meta.resolve("js-yaml"));`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(read(root, "escaped.js")).toBe(`import { load } from 'tinyaml/js-yaml';`);
    expect(read(root, "resolved.mjs")).toBe(
      `export const yaml = await import(import.meta.resolve("tinyaml/js-yaml"));`,
    );
    expect(result.skipped).toEqual([]);
    expect(JSON.parse(read(root, "package.json")).dependencies).toEqual({ tinyaml: "^1.2.0" });
  });

  it("keeps escaped imports when the source cannot be parsed", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "flow.js": String.raw`// @flow
import yaml from "js\u002dyaml";
const config: {| name: string |} = { name: "app" };`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(result.edits).toEqual([]);
    expect(result.manifests).toEqual([]);
    expect(result.skipped).toEqual([
      { file: "flow.js", reason: expect.stringContaining("can't parse it:") },
    ]);
    expect(JSON.parse(read(root, "package.json")).dependencies).toEqual({ "js-yaml": "^4.1.0" });
  });

  it.each([
    String.raw`\x6as-yaml`,
    String.raw`js\x2Dyaml`,
    String.raw`\u006As-yaml`,
    String.raw`\u{6a}s-yaml`,
    String.raw`js-yam\u{00006C}`,
    String.raw`js\-\yaml`,
    String.raw`\152s\55yam\154`,
    String.raw`js\055yaml`,
    "js-\\\nyaml",
    "js\\\r\n\\\r-\\\u2028\\\u2029yaml",
    "\\\njs-yaml\\\n",
  ])("finds js-yaml written as %j", (spelling) => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "a.cjs": `const { load } = require("${spelling}");\n`,
    });
    migrate(root, ["js-yaml"]);
    expect(read(root, "a.cjs")).toBe(`const { load } = require("tinyaml/js-yaml");\n`);
  });

  it("doesn't parse a file with escapes that names no library", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "a.js": String.raw`let = = "js\nyaml";`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(result.skipped).toEqual([]);
    expect(result.manifests).toHaveLength(1);
  });

  it("searches each file once, however many packages depend on a library", () => {
    const growth = slope((packages) => {
      const files: Files = {};
      for (let i = 0; i < packages; i++) {
        files[`packages/p${i}/package.json`] = FOUR;
        files[`packages/p${i}/a.js`] = `// ${"js-".repeat(1000)}\n`;
      }
      const scanned = scan(project(files));
      return () => plan(scanned, Object.keys(FOUR.dependencies), RANGES);
    });
    expect(growth).toBeLessThan(1.5);
  });

  it("migrates only the libraries picked", () => {
    const root = project({
      "package.json": { dependencies: { yaml: "^2.0.0", jju: "^1.4.0" } },
      "a.mjs": `import YAML from "yaml";\nimport { parse } from "jju";\n`,
    });
    migrate(root, ["jju"]);
    expect(read(root, "a.mjs")).toBe(
      `import YAML from "yaml";\nimport { parse } from "tinyjson5/jju";\n`,
    );
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      dependencies: { tinyjson5: "^1.2.0", yaml: "^2.0.0" },
    });
  });

  it("reports an import of a subpath with no drop-in, leaves it, and keeps the original", () => {
    const root = project({
      "package.json": { dependencies: { yaml: "^2.8.0", "@std/yaml": "^1.0.0" } },
      "a.ts": `import { parse } from "yaml";\nimport { Pair } from "yaml/types";\nimport { stringify } from "@std/yaml/stringify";\n`,
    });
    const result = migrate(root, ["yaml", "@std/yaml"]);
    expect(read(root, "a.ts")).toBe(
      `import { parse } from "tinyaml/yaml";\nimport { Pair } from "yaml/types";\nimport { stringify } from "tinyaml/std";\n`,
    );
    expect(result.skipped).toEqual([
      {
        file: "a.ts",
        line: 2,
        specifier: "yaml/types",
        reason: "tinyaml/yaml has no equivalent of yaml/types",
      },
    ]);
    expect(result.manifests).toEqual([
      expect.objectContaining({ removed: ["@std/yaml"], kept: ["yaml"] }),
    ]);
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      dependencies: { tinyaml: "^1.2.0", yaml: "^2.8.0" },
    });
  });

  it("keeps require calls that read missing exports by key", () => {
    const kept = [
      'const first = require("yaml")["parseDocument"];',
      'const { ["parseDocument"]: second } = require("yaml");',
      "let third;",
      '({ parseDocument: third } = require("yaml"));',
      'const fourth = require("yaml")[`parseDocument`];',
      'require("yaml")[("parseDocument")]("x");',
      '(require("yaml"))["parseDocument"]("x");',
      'const { [("parseDocument")]: fifth } = require("yaml");',
    ];
    const root = project({
      "package.json": { dependencies: { yaml: "^2.8.0" } },
      "a.cjs": [...kept, 'const parse = require("yaml")["parse"];'].join("\n"),
    });
    const result = migrate(root, ["yaml"]);
    expect(read(root, "a.cjs")).toBe(
      [...kept, 'const parse = require("tinyaml/yaml")["parse"];'].join("\n"),
    );
    expect(result.skipped).toEqual(
      [1, 2, 4, 5, 6, 7, 8].map((line) => ({
        specifier: "yaml",
        file: "a.cjs",
        line,
        reason: "tinyaml/yaml doesn't export parseDocument",
      })),
    );
    expect(result.manifests[0]?.kept).toEqual(["yaml"]);
  });

  it("reports an import of a name the drop-in doesn't export", () => {
    const root = project({
      "package.json": { dependencies: { yaml: "^2.8.0", jju: "^1.4.0" } },
      "a.ts": `import { parse, parseDocument } from "yaml";\nimport jju from "jju";\nconst { stringify } = require("yaml");\n`,
    });
    const result = migrate(root, ["yaml", "jju"]);
    expect(read(root, "a.ts")).toBe(
      `import { parse, parseDocument } from "yaml";\nimport jju from "jju";\nconst { stringify } = require("tinyaml/yaml");\n`,
    );
    expect(result.skipped).toEqual([
      expect.objectContaining({ line: 1, reason: "tinyaml/yaml doesn't export parseDocument" }),
      expect.objectContaining({ line: 2, reason: "tinyjson5/jju doesn't export default" }),
    ]);
    expect(result.manifests).toEqual([
      expect.objectContaining({
        removed: [],
        added: [{ name: "tinyaml", range: "^1.2.0", field: "dependencies" }],
        kept: ["yaml", "jju"],
      }),
    ]);
  });

  it("reports a require() of a drop-in whose only export is its default", () => {
    const root = project({
      "package.json": { dependencies: { "strip-json-comments": "^3.1.1" } },
      "a.cjs": `const strip = require("strip-json-comments");\nconst { default: strip2 } = require("strip-json-comments");\n`,
      "b.mjs": `import strip from "strip-json-comments";\n`,
    });
    const result = migrate(root, ["strip-json-comments"]);
    expect(read(root, "a.cjs")).toBe(
      `const strip = require("strip-json-comments");\nconst { default: strip2 } = require("tinyjson5/strip-json-comments");\n`,
    );
    expect(read(root, "b.mjs")).toBe(`import strip from "tinyjson5/strip-json-comments";\n`);
    expect(result.skipped).toEqual([
      {
        file: "a.cjs",
        line: 1,
        specifier: "strip-json-comments",
        reason:
          "require() of tinyjson5/strip-json-comments gives { default }, so the function is under .default",
      },
    ]);
  });

  it("moves a require() of linkify-it, whose drop-in require() returns the constructor too", () => {
    const root = project({
      "package.json": { dependencies: { "linkify-it": "^5.0.0", "@types/linkify-it": "^5.0.0" } },
      ...installed("linkify-it", "5.0.2"),
      "a.cjs": `const LinkifyIt = require("linkify-it");
const { match } = require("linkify-it");
`,
      "b.mjs": `import LinkifyIt from "linkify-it";
`,
    });
    const result = migrate(root, ["linkify-it"]);
    expect(read(root, "a.cjs")).toBe(
      `const LinkifyIt = require("tinylinkify/linkify-it");
const { match } = require("linkify-it");
`,
    );
    expect(read(root, "b.mjs")).toBe(`import LinkifyIt from "tinylinkify/linkify-it";
`);
    expect(result.skipped).toEqual([
      {
        file: "a.cjs",
        line: 2,
        specifier: "linkify-it",
        reason: "tinylinkify/linkify-it doesn't export match",
      },
    ]);
  });

  it("keeps a mock where an import it stands in for stays", () => {
    const root = project({
      "package.json": { devDependencies: { yaml: "^2.8.0", "js-yaml": "^4.1.0" } },
      "a.test.ts": `import { parse } from "yaml";\nimport { parseDocument } from "yaml";\nimport { load } from "js-yaml";\nvi.mock("yaml");\nvi.mock("js-yaml");\n`,
      "b.test.ts": `import { parse } from "yaml";\nimport { parseDocument } from "yaml";\n`,
    });
    const result = migrate(root, ["yaml", "js-yaml"]);
    expect(read(root, "a.test.ts")).toBe(
      `import { parse } from "yaml";\nimport { parseDocument } from "yaml";\nimport { load } from "tinyaml/js-yaml";\nvi.mock("yaml");\nvi.mock("tinyaml/js-yaml");\n`,
    );
    // Without a mock, each import moves on its own.
    expect(read(root, "b.test.ts")).toBe(
      `import { parse } from "tinyaml/yaml";\nimport { parseDocument } from "yaml";\n`,
    );
    const mocked = "a mock of yaml in this file stands in for an import of it that stays";
    expect(result.skipped.map(({ file, line, reason }) => ({ file, line, reason }))).toEqual([
      { file: "a.test.ts", line: 1, reason: mocked },
      { file: "a.test.ts", line: 2, reason: "tinyaml/yaml doesn't export parseDocument" },
      { file: "a.test.ts", line: 4, reason: mocked },
      { file: "b.test.ts", line: 2, reason: "tinyaml/yaml doesn't export parseDocument" },
    ]);
  });

  it("keeps npm aliases to other packages even when a parent uses the original", () => {
    const root = project({
      "package.json": { dependencies: { ini: "npm:ini@^3.0.0" } },
      "main.js": 'import ini from "ini";',
      "app/package.json": { dependencies: { ini: "npm:@example/config@^3.0.0" } },
      "app/node_modules/ini/package.json": { name: "@example/config", version: "3.0.1" },
      "app/main.js": 'import ini from "ini";',
      "z/package.json": { dependencies: { ini: "npm:other@^3.0.0" } },
      "z/main.js": 'import ini from "ini";',
    });
    const result = migrate(root, ["ini"]);
    expect(result.manifests.map((edit) => edit.file)).toEqual(["package.json"]);
    expect(result.edits.map((edit) => edit.file)).toEqual(["main.js"]);
    expect(result.skipped.map((skip) => skip.reason)).toEqual([
      "ini is an alias for @example/config, in app/package.json",
      "ini is an alias for other, in z/package.json",
    ]);
  });

  it("leaves imports a nearer package.json has only as a peer dependency", () => {
    const root = project({
      "package.json": { private: true, devDependencies: { "js-yaml": "^4.1.0" } },
      "packages/lib/package.json": { peerDependencies: { "js-yaml": "^4.0.0" } },
      "packages/lib/index.js": `import { load } from "js-yaml";\n`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(read(root, "packages/lib/index.js")).toBe(`import { load } from "js-yaml";\n`);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        file: "packages/lib/index.js",
        reason:
          "js-yaml is also a peer dependency, which this package's users install, in packages/lib/package.json",
      }),
    ]);
  });

  it("keeps an original a package.json script runs", () => {
    const root = project({
      "package.json": {
        scripts: { build: "json5 -c config.json5 && vite build", test: "vitest" },
        devDependencies: { json5: "^2.2.3" },
      },
      "a.mjs": `import JSON5 from "json5";\n`,
    });
    const result = migrate(root, ["json5"]);
    expect(read(root, "a.mjs")).toBe(`import JSON5 from "tinyjson5/json5";\n`);
    expect(result.skipped).toEqual([
      {
        file: "package.json",
        reason: `the "build" script runs json5, and tinyjson5 has no command-line tool for it`,
      },
    ]);
    expect(JSON.parse(read(root, "package.json")).devDependencies).toEqual({
      json5: "^2.2.3",
      tinyjson5: "^1.2.0",
    });
  });

  it.each(["/[{]/.test(s)", "/* { */ flag"])(
    "leaves an ambiguous opening tag alone with %s",
    (condition) => {
      const code = `<div data-x={${condition} ? "<script>import 'js-yaml';</script>" : ""}></div><script>import 'js-yaml'</script>`;
      const root = project({
        "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
        "a.astro": code,
        "b.ts": `import "js-yaml";`,
      });
      const result = migrate(root, ["js-yaml"]);
      expect(read(root, "a.astro")).toBe(code);
      expect(read(root, "b.ts")).toBe(`import "tinyaml/js-yaml";`);
      expect(result.skipped).toMatchObject([{ file: "a.astro" }]);
      expect(JSON.parse(read(root, "package.json")).dependencies).toEqual({
        "js-yaml": "^4.1.0",
        tinyaml: "^1.2.0",
      });
    },
  );

  it("keeps an original a component's markup names", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "a.svelte": `<script>\n  import { load } from "js-yaml";\n</script>\n{#await import("js-yaml") then yaml}{/await}\n`,
      "b.vue": `<script setup>\nimport { load } from "js-yaml";\n</script>\n<template><p>js-yaml</p></template>\n`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(read(root, "a.svelte")).toContain(`import { load } from "tinyaml/js-yaml";`);
    expect(read(root, "b.vue")).toContain(`import { load } from "tinyaml/js-yaml";`);
    expect(result.skipped).toEqual([
      {
        file: "a.svelte",
        reason: "it names js-yaml outside its <script> blocks, which tinyswap doesn't rewrite",
      },
    ]);
    expect(JSON.parse(read(root, "package.json")).dependencies).toEqual({
      "js-yaml": "^4.1.0",
      tinyaml: "^1.2.0",
    });
  });

  it.each([
    String.raw`<!-- <script>import "js\x2dyaml";</script> -->`,
    String.raw`{#await import('js\u002dyaml') then yaml}{/await}`,
    '{#await import(`js-yaml/lib/${flag ? "type" : "schema"}.js`) then mod}{/await}',
    "{#await import(`js-yaml/\\u006cib/${suffix}`) then mod}{/await}",
    "{#await import(`js\\x2dyaml/lib/${suffix}`) then mod}{/await}",
  ])("keeps only the dependency named in skipped markup %s", (markup) => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "^4.1.0", json5: "^2.2.3" } },
      "a.svelte": `<script>import "js-yaml"; import "json5";</script>${markup}`,
    });
    migrate(root, ["js-yaml", "json5"]);
    expect(read(root, "a.svelte")).toBe(
      `<script>import "tinyaml/js-yaml"; import "tinyjson5/json5";</script>${markup}`,
    );
    expect(JSON.parse(read(root, "package.json")).dependencies).toEqual({
      "js-yaml": "^4.1.0",
      tinyaml: "^1.2.0",
      tinyjson5: "^1.2.0",
    });
  });

  it("keeps every original markup could import when no package.json owns it", () => {
    const root = project({
      "package.json": { private: true },
      "a/package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "b/package.json": { dependencies: { "js-yaml": "^5.0.0" } },
      "c/x.svelte": `{#await import("js-yaml") then yaml}{/await}\n`,
    });
    migrate(root, ["js-yaml"]);
    expect(JSON.parse(read(root, "a/package.json")).dependencies).toEqual({ "js-yaml": "^4.1.0" });
    expect(JSON.parse(read(root, "b/package.json")).dependencies).toEqual({ "js-yaml": "^5.0.0" });
  });

  it("reports a file it can't parse, and leaves it", () => {
    const root = project({
      "package.json": { dependencies: { ini: "^7.0.0" } },
      "a.js": `import ini from "ini";\nconst = ;\n`,
    });
    const result = migrate(root, ["ini"]);
    expect(read(root, "a.js")).toBe(`import ini from "ini";\nconst = ;\n`);
    expect(result.skipped).toEqual([
      { file: "a.js", reason: expect.stringMatching(/^can't parse it: .* at line 2$/) },
    ]);
    expect(JSON.parse(read(root, "package.json"))).toEqual({ dependencies: { ini: "^7.0.0" } });
  });

  it("keeps aliases that override dependencies or look like version ranges", () => {
    const root = project({
      "package.json": {
        dependencies: { ini: "^3", yaml: "npm:x", json5: "npm:other~name@^2", "js-yaml": "npm:4" },
        optionalDependencies: { ini: "npm:other@^3" },
      },
      "node_modules/ini/package.json": { name: "other", version: "3.0.0" },
      "node_modules/yaml/package.json": { name: "x", version: "2.0.0" },
      "package-lock.json": {
        packages: { "node_modules/js-yaml": { name: "4", version: "4.1.0" } },
      },
      "main.js": 'import "ini"; import "yaml"; import "json5"; import "js-yaml";',
    });
    const result = migrate(root, ["ini", "yaml", "json5", "js-yaml"]);
    expect(result.edits).toEqual([]);
    expect(result.manifests).toEqual([]);
  });

  it("keeps a workspace alias when the parent has the original installed", () => {
    const root = project({
      "package.json": { private: true },
      ...installed("js-yaml", "4.1.0"),
      ...installed("yaml", "2.0.0"),
      ...installed("ini", "3.0.0"),
      ...installed("json5", "2.0.0"),
      "child/package.json": {
        devDependencies: {
          "js-yaml": "npm:3d-force-graph",
          yaml: "npm:x",
          ini: "npm:4",
          json5: "npm:~1",
        },
      },
      "child/main.js": 'import "js-yaml"; import "yaml"; import "ini"; import "json5";',
      "package-lock.json": {
        packages: { "child/node_modules/js-yaml": { name: "3d-force-graph", version: "1.0.0" } },
      },
    });
    const result = migrate(root, ["js-yaml", "yaml", "ini", "json5"]);
    expect(result.edits).toEqual([]);
    expect(result.manifests).toEqual([]);
  });

  it("keeps an installed package whose name looks like a wildcard range", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "npm:4.*" } },
      "node_modules/js-yaml/package.json": { name: "4.*", version: "4.1.0" },
      "main.js": 'import "js-yaml";',
    });
    const result = migrate(root, ["js-yaml"]);
    expect(result.edits).toEqual([]);
    expect(result.manifests).toEqual([]);
  });

  it("keeps npm aliases even when the workspace installation is stale", () => {
    const projects: Files[] = [
      { "package.json": { packageManager: "npm@11.0.0" } },
      {
        "package.json": { private: true },
        "package-lock.json": {
          packages: { "child/node_modules/js-yaml": { name: "4", version: "1.0.0" } },
        },
      },
    ];
    for (const metadata of projects) {
      const root = project(
        {
          ...metadata,
          "child/package.json": { dependencies: { "js-yaml": "npm:4" } },
          ...installed("js-yaml", "4.1.0", "child/"),
          "child/main.js": 'import "js-yaml";',
        },
        { git: true },
      );
      const result = migrate(root, ["js-yaml"]);
      expect(result.edits).toEqual([]);
      expect(result.manifests).toEqual([]);
    }
  });

  it("respects each nested project's own package manager", () => {
    const root = project(
      {
        "package.json": { private: true },
        "a/package.json": { packageManager: "npm@11.0.0", dependencies: { "js-yaml": "npm:4" } },
        "b/package.json": { dependencies: { "js-yaml": "npm:4" } },
        "b/package-lock.json": {
          packages: { "node_modules/js-yaml": { name: "4", version: "1.0.0" } },
        },
        ...installed("js-yaml", "4.1.0", "a/"),
        ...installed("js-yaml", "4.1.0", "b/"),
        "a/main.js": 'import "js-yaml";',
        "b/main.js": 'import "js-yaml";',
      },
      { git: true },
    );
    const result = migrate(root, ["js-yaml"]);
    expect(result.edits).toEqual([]);
    expect(result.manifests).toEqual([]);
  });

  it("does not reactivate an overridden dependency when migrating the optional one", () => {
    const root = project({
      "package.json": { dependencies: { ini: "^1" }, optionalDependencies: { ini: "^3" } },
      "main.js": 'import "ini";',
    });
    migrate(root, ["ini"]);
    expect(read(root, "main.js")).toBe('import "tinyini/ini-v2";');
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      optionalDependencies: { tinyini: RANGES.tinyini },
    });
  });

  it("uses the locked version for Yarn npm ranges", () => {
    for (const range of ["4.*", "~4.1.0", "4.1.0 || 4.1.1", "4.1.0||4.1.1", "4.1.0 - 4.1.2"]) {
      const root = project({
        "package.json": { dependencies: { "js-yaml": `npm:${range}` } },
        "yarn.lock": `"js-yaml@npm:${range}":\n  version: 4.1.0\n`,
        "main.js": 'import "js-yaml";',
      });
      const result = migrate(root, ["js-yaml"]);
      expect(read(root, "main.js")).toBe('import "tinyaml/js-yaml";');
      expect(result.manifests).toHaveLength(1);
    }
  });

  it("uses the installed version for a Yarn npm prerelease", () => {
    const root = project({
      "package.json": { dependencies: { "js-yaml": "npm:5.0.0-beta.1" } },
      ...installed("js-yaml", "5.0.0-beta.1"),
      "main.js": 'import "js-yaml";',
    });
    migrate(root, ["js-yaml"]);
    expect(read(root, "main.js")).toBe('import "tinyaml/js-yaml-v5";');
  });

  it("leaves imports a nearer package.json owns at a version with no drop-in", () => {
    const root = project({
      "package.json": { private: true, dependencies: { "js-yaml": "^4.1.0" } },
      "packages/legacy/package.json": { dependencies: { "js-yaml": "^3.14.0" } },
      "packages/legacy/index.js": `import { safeLoad } from "js-yaml";\n`,
      "index.js": `import { load } from "js-yaml";\n`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(read(root, "packages/legacy/index.js")).toBe(`import { safeLoad } from "js-yaml";\n`);
    expect(read(root, "index.js")).toBe(`import { load } from "tinyaml/js-yaml";\n`);
    expect(result.skipped).toEqual([
      {
        file: "packages/legacy/index.js",
        line: 1,
        specifier: "js-yaml",
        reason:
          "js-yaml ^3.14.0 has no drop-in: tinyaml covers 4 and 5, in packages/legacy/package.json",
      },
    ]);
    expect(JSON.parse(read(root, "packages/legacy/package.json"))).toEqual({
      dependencies: { "js-yaml": "^3.14.0" },
    });
  });

  it("uses the nearest package.json's version in a workspace", () => {
    const root = project({
      "package.json": { private: true, devDependencies: { "js-yaml": "^4.1.0" } },
      "packages/app/package.json": { dependencies: { "js-yaml": "^5.0.0" } },
      "packages/app-tools/package.json": { dependencies: { react: "^19.0.0" } },
      "packages/app/index.js": `import { load } from "js-yaml";\n`,
      "packages/app-tools/index.js": `import yaml from "js-yaml";\n`,
      "scripts/build.js": `import yaml from "js-yaml";\n`,
    });
    migrate(root, ["js-yaml"]);
    expect(read(root, "packages/app/index.js")).toBe(
      `import { load } from "tinyaml/js-yaml-v5";\n`,
    );
    expect(read(root, "packages/app-tools/index.js")).toBe(`import yaml from "tinyaml/js-yaml";\n`);
    expect(read(root, "scripts/build.js")).toBe(`import yaml from "tinyaml/js-yaml";\n`);
    expect(JSON.parse(read(root, "packages/app/package.json"))).toEqual({
      dependencies: { tinyaml: "^1.2.0" },
    });
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      private: true,
      devDependencies: { tinyaml: "^1.2.0" },
    });
  });

  it("counts both versions one package.json asks for as a disagreement", () => {
    const root = project({
      "packages/a/package.json": {
        dependencies: { "js-yaml": "^4.1.0" },
        devDependencies: { "js-yaml": "^5.0.0" },
      },
      "tools/a.js": `import "js-yaml";\n`,
    });
    const { edits, skipped } = migrate(root, ["js-yaml"]);
    expect(edits).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(JSON.parse(read(root, "packages/a/package.json"))).toEqual({
      dependencies: { "js-yaml": "^4.1.0" },
      devDependencies: { "js-yaml": "^5.0.0" },
    });
  });

  it("skips an import no package.json above it decides, when they disagree", () => {
    const root = project({
      "package.json": { private: true },
      "a/package.json": { dependencies: { "js-yaml": "^4.1.0" } },
      "b/package.json": { dependencies: { "js-yaml": "^5.0.0" } },
      "c/index.js": `require("js-yaml");\n`,
    });
    const result = migrate(root, ["js-yaml"]);
    expect(read(root, "c/index.js")).toBe(`require("js-yaml");\n`);
    expect(JSON.parse(read(root, "a/package.json")).dependencies).toEqual({ "js-yaml": "^4.1.0" });
    expect(JSON.parse(read(root, "b/package.json")).dependencies).toEqual({ "js-yaml": "^5.0.0" });
    expect(result.skipped).toEqual([
      expect.objectContaining({ file: "c/index.js", line: 1, specifier: "js-yaml" }),
    ]);
  });
});

describe("package.json", () => {
  it("swaps each original for its tiny package in the same field, and drops its types", () => {
    const root = project({
      "package.json": `{
    "name": "app",
    "dependencies": {
        "ini": "^4.1.3",
        "zod": "^4.0.0"
    },
    "devDependencies": {
        "@types/ini": "^4.1.1",
        "@types/js-yaml": "^4.0.9",
        "js-yaml": "^4.1.0",
        "jsonc-parser": "^3.3.1",
        "vitest": "^4.0.0"
    }
}
`,
    });
    const result = migrate(root, ["ini", "js-yaml", "jsonc-parser"]);
    expect(read(root, "package.json")).toBe(`{
    "name": "app",
    "dependencies": {
        "tinyini": "^1.2.0",
        "zod": "^4.0.0"
    },
    "devDependencies": {
        "tinyaml": "^1.2.0",
        "tinyjson5": "^1.2.0",
        "vitest": "^4.0.0"
    }
}
`);
    expect(result.manifests).toEqual([
      expect.objectContaining({
        file: "package.json",
        removed: ["ini", "@types/ini", "js-yaml", "@types/js-yaml", "jsonc-parser"],
        added: [
          { name: "tinyini", range: "^1.2.0", field: "dependencies" },
          { name: "tinyaml", range: "^1.2.0", field: "devDependencies" },
          { name: "tinyjson5", range: "^1.2.0", field: "devDependencies" },
        ],
        kept: [],
      }),
    ]);
  });

  it("adds a tiny package once, to the strongest field, and keeps one already there", () => {
    const root = project({
      "package.json": {
        dependencies: { yaml: "^2.0.0", tinyjson5: "^1.0.0" },
        devDependencies: { "js-yaml": "^4.0.0", json5: "^2.0.0" },
      },
    });
    migrate(root, ["yaml", "js-yaml", "json5"]);
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      dependencies: { tinyaml: "^1.2.0", tinyjson5: "^1.0.0" },
    });
  });

  it("moves a tiny package up to the field it's now needed in", () => {
    const root = project({
      "package.json": { dependencies: { ini: "^7.0.0" }, devDependencies: { tinyini: "^1.0.0" } },
    });
    migrate(root, ["ini"]);
    expect(JSON.parse(read(root, "package.json"))).toEqual({
      dependencies: { tinyini: "^1.0.0" },
    });
  });

  it("appends to unsorted dependencies, and keeps tabs and CRLF", () => {
    const root = project({
      "package.json": `{\r\n\t"dependencies": {\r\n\t\t"zod": "^4.0.0",\r\n\t\t"comment-json": "^4.2.0",\r\n\t\t"abc": "1.0.0"\r\n\t}\r\n}`,
    });
    migrate(root, ["comment-json"]);
    expect(read(root, "package.json")).toBe(
      `{\r\n\t"dependencies": {\r\n\t\t"zod": "^4.0.0",\r\n\t\t"abc": "1.0.0",\r\n\t\t"tinyjson5": "^1.2.0"\r\n\t}\r\n}`,
    );
  });
});
