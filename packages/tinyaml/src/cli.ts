#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { glob } from "node:fs/promises";
import { parseArgs } from "node:util";
import { lintFiles } from "./linter.ts";

const USAGE = `Usage: tinyaml-lint <file or glob>... [--format text|json]

Checks YAML files the way tinyaml loads them. Exits with 1 if there are problems.`;

function failUsage(message?: string): never {
  if (message) console.error(`tinyaml-lint: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

const parseCliArgs = () => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        format: { type: "string", default: "text" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return failUsage(error instanceof Error ? error.message : String(error));
  }
};

const { positionals, values } = parseCliArgs();

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (!positionals.length) failUsage();
if (values.format !== "text" && values.format !== "json") {
  failUsage(`unsupported format "${values.format}"; expected text or json`);
}

let failed = false;
const files: string[] = [];
for (const input of positionals) {
  if (!/[*?[\]{}]/.test(input)) {
    files.push(input);
    continue;
  }
  const matches = await Array.fromAsync(
    glob(input, { exclude: (path) => /(?:^|[/\\])(?:node_modules|dist)$/.test(path) }),
  );
  if (!matches.length) {
    console.error(`tinyaml-lint: ${input} matches no files`);
    failed = true;
  }
  files.push(...matches.sort());
}

const results = await lintFiles([...new Set(files)], (file) =>
  readFile(file, "utf8").catch(() => undefined),
);
const problems = results.flatMap(({ file, text, diagnostics }) => {
  if (text === undefined) {
    console.error(`tinyaml-lint: can't read ${file}`);
    failed = true;
  }
  return diagnostics.map((diagnostic) => ({ file, ...diagnostic }));
});

if (values.format === "json") console.log(JSON.stringify(problems, null, 2));
else
  for (const { file, line, column, rule, message, fix } of problems)
    console.log(`${file}:${line}:${column} ${rule} ${message} ${fix}`);

process.exit(failed || problems.length ? 1 : 0);
