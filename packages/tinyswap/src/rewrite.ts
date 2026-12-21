// Finds the module specifiers in a source file with oxc-parser, so a string
// that only looks like an import, in a comment, a template or JSX text, is
// never touched. Each specifier comes back as the range between its quotes:
// a rewrite replaces that and nothing else.
import { parseSync } from "oxc-parser";

export interface Specifier {
  value: string;
  /** Offsets of the text between the quotes. */
  start: number;
  end: number;
  line: number;
  /** `require` for a CommonJS load, `import` for a static import or re-export, `mock` for a test mock. */
  kind: "import" | "require" | "mock" | "other";
  /** The exports read from it by name, `default` for a default import. */
  names: string[];
}

export const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
export const COMPONENT = /\.(?:vue|svelte|astro)$/;

type Lang = "js" | "jsx" | "ts" | "tsx" | "dts";

// The test runners' module mocks name a module the way an import does, so
// they move with it.
const MOCKS = new Map([
  ["vi", new Set(["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"])],
  ["jest", new Set(["mock", "doMock", "unmock", "dontMock", "requireActual", "requireMock"])],
]);

/**
 * The module specifiers in a file, or the parser's first error. For a
 * component, `markup` is the file outside its scripts, which isn't read.
 */
export function findSpecifiers(
  code: string,
  file: string,
): { specifiers: Specifier[]; markup?: string } | { error: string } {
  if (!COMPONENT.test(file)) {
    const found = parseBlock(code, file, 0, langOf(file));
    if ("specifiers" in found) setLines(code, found.specifiers);
    return found;
  }
  const specifiers: Specifier[] = [];
  let markup = "";
  let last = 0;
  const blocks = scriptBlocks(code, file);
  if ("error" in blocks) return blocks;
  for (const block of blocks) {
    const found = parseBlock(block.code, file, block.offset, block.lang, code);
    if ("error" in found) return found;
    specifiers.push(...found.specifiers);
    markup += code.slice(last, block.offset);
    last = block.offset + block.code.length;
  }
  setLines(code, specifiers);
  return { specifiers, markup: markup + code.slice(last) };
}

// Keep a literal package prefix even when an interpolated subpath has its
// own quotes. Only the static part needs decoding by Oxc.
export function* markupStrings(markup: string) {
  for (const [, quote, raw = ""] of markup.matchAll(/(["'`])([^"'`]+)/g)) {
    const text = quote === "`" ? raw.split("${", 1)[0]! : raw;
    yield raw;
    if (!text.includes("\\")) continue;
    const { program } = parseSync("literal.js", `(${quote}${text}${quote})`, {
      preserveParens: false,
    });
    const statement = program.body[0];
    if (statement?.type !== "ExpressionStatement") continue;
    const literal = stringLiteral(statement.expression);
    if (literal) yield literal.value;
  }
}

/** `code` with each specifier's text replaced by `replace`'s result, where it gives one. */
export function replaceSpecifiers(
  code: string,
  specifiers: Specifier[],
  replace: (specifier: Specifier) => string | undefined,
): string {
  let out = "";
  let last = 0;
  for (const specifier of inSourceOrder(specifiers)) {
    const next = replace(specifier);
    if (next === undefined) continue;
    out += code.slice(last, specifier.start) + next;
    last = specifier.end;
  }
  return out + code.slice(last);
}

function langOf(file: string): Lang {
  if (/\.d\.[cm]?ts$/.test(file)) return "dts";
  if (/\.[cm]?ts$/.test(file)) return "ts";
  if (file.endsWith(".tsx")) return "tsx";
  // JSX in .js files is common enough, and reads the same otherwise.
  return "jsx";
}

// Comparisons inside expression attributes don't delimit the opening tag.
function openingTagEnd(code: string, start: number) {
  let depth = 0;
  let quote = "";
  for (let i = start; i < code.length; i++) {
    const char = code[i]!;
    if (quote) {
      if (depth && char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || (depth && char === "`")) {
      quote = char;
    } else if (char === "{") {
      depth++;
    } else if (depth && char === "}") {
      depth--;
    } else if (!depth && char === ">") {
      return i;
    } else if (char === "<" && (!depth || /^<(?:\/|(?:script|style)[\s/>])/i.test(code.slice(i)))) {
      // An unmatched brace can hide the real end of this tag.
      break;
    }
  }
  return -1;
}

// The <script> blocks of a .vue, .svelte or .astro file, and an .astro file's
// frontmatter, which is TypeScript.
function scriptBlocks(code: string, file: string) {
  const blocks: { code: string; offset: number; lang: Lang }[] = [];
  // Scripts come after the frontmatter, so one written in a string there
  // isn't read as one.
  let start = 0;
  if (file.endsWith(".astro")) {
    const frontmatter = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(code);
    if (frontmatter?.[1] !== undefined) {
      blocks.push({
        code: frontmatter[1],
        offset: frontmatter[0].indexOf(frontmatter[1]),
        lang: "ts",
      });
      start = frontmatter[0].length;
    }
  }
  const parts =
    /<!--(?:(?!<!--)[\s\S])*?-->|\{(?:[^{}<]|<(?!\/|(?:script|style)[\s/>]))*\}|<((?:script|style)(?=[\s/>])|[a-z])/gi;
  parts.lastIndex = start;
  for (let match = parts.exec(code); match; match = parts.exec(code)) {
    const tag = match[1]?.toLowerCase();
    if (!tag) continue;
    const end = openingTagEnd(code, parts.lastIndex);
    // Retrying inside an attribute could rewrite a script in a string.
    if (end < 0) return { error: `unclear opening tag at line ${lineOf(code, match.index)}` };
    const attributes = code.slice(parts.lastIndex, end);
    parts.lastIndex = end + 1;
    if (attributes.endsWith("/") || (tag !== "script" && tag !== "style")) continue;
    const close = tag === "script" ? /<\/script\s*>/gi : /<\/style\s*>/gi;
    close.lastIndex = parts.lastIndex;
    const closing = close.exec(code);
    if (!closing) continue;
    parts.lastIndex = close.lastIndex;
    if (tag === "style") continue;
    const lang = /\blang=["']?(tsx?|ts|jsx)\b/.exec(attributes)?.[1] as Lang | undefined;
    blocks.push({
      code: code.slice(end + 1, closing.index),
      offset: end + 1,
      lang: lang ?? (file.endsWith(".astro") ? "ts" : "jsx"),
    });
  }
  return blocks;
}

function parseBlock(
  code: string,
  file: string,
  offset: number,
  lang: Lang,
  source = code,
): { specifiers: Specifier[] } | { error: string } {
  const sourceType = file.endsWith(".cjs") || file.endsWith(".cts") ? "commonjs" : "unambiguous";
  const options = { lang, sourceType, preserveParens: false } as const;
  let result = parseSync(file, code, options);
  // A .js file can use `<` where JSX can't, as in an old-style type cast.
  if (result.errors.length && lang === "jsx")
    result = parseSync(file, code, { ...options, lang: "js" });
  const [error] = result.errors;
  if (error) {
    const at = error.labels[0]?.start;
    const where = at === undefined ? "" : ` at line ${lineOf(source, offset + at)}`;
    return { error: `${error.message}${where}` };
  }
  const found = new Map<number, Specifier>();
  const isTs = lang === "ts" || lang === "tsx" || lang === "dts";
  const mod = result.module;
  // When a file has no dynamic imports, import.meta, require(), test mocks,
  // TS import() types, empty re-exports, or unicode-escaped identifiers, Oxc's
  // module record already holds every specifier without deserializing the AST.
  if (
    !mod.dynamicImports.length &&
    !mod.importMetas.length &&
    !code.includes("require") &&
    !code.includes("\\u") &&
    !/\b(?:vi|jest)\b/.test(code) &&
    !/\bexport\s*(?:type\s*)?(?:\/|\{\s*[}/])/.test(code) &&
    !(isTs && /\b(?:import\s*[(/]|declare\b)/.test(code))
  ) {
    const importStarts = new Set<number>();
    for (const imp of mod.staticImports) {
      const req = imp.moduleRequest;
      importStarts.add(req.start);
      const names: string[] = [];
      for (const entry of imp.entries) {
        if (entry.isType) continue;
        if (entry.importName.kind === "Default") names.push("default");
        else if (entry.importName.kind === "Name" && entry.importName.name !== null)
          names.push(entry.importName.name);
      }
      const existing = found.get(req.start);
      if (existing) existing.names.push(...names);
      else
        found.set(req.start, {
          value: req.value,
          start: offset + req.start + 1,
          end: offset + req.end - 1,
          line: 1,
          kind: "import",
          names,
        });
    }
    for (const exp of mod.staticExports) {
      for (const entry of exp.entries) {
        const req = entry.moduleRequest;
        if (!req || importStarts.has(req.start)) continue;
        const star = entry.importName.kind === "AllButDefault" || entry.importName.kind === "All";
        const name =
          !star && !entry.isType && entry.importName.kind === "Name" ? entry.importName.name : null;
        const existing = found.get(req.start);
        if (existing) {
          if (name !== null) existing.names.push(name);
        } else {
          found.set(req.start, {
            value: req.value,
            start: offset + req.start + 1,
            end: offset + req.end - 1,
            line: 1,
            kind: star ? "other" : "import",
            names: name !== null ? [name] : [],
          });
        }
      }
    }
    return { specifiers: [...found.values()].sort((a, b) => a.start - b.start) };
  }
  const add = (node: unknown, kind: Specifier["kind"], names: string[] = []) => {
    const literal = stringLiteral(node);
    if (!literal) return;
    const known = found.get(literal.start);
    if (known) known.names.push(...names);
    else
      found.set(literal.start, {
        value: literal.value,
        start: offset + literal.start + 1,
        end: offset + literal.end - 1,
        line: 1,
        kind,
        names: [...names],
      });
  };
  walk(result.program, (node) => {
    switch (node.type) {
      case "ImportDeclaration": {
        const values = node.importKind === "type" ? [] : (node.specifiers as Node[]);
        const names = values.flatMap((specifier) =>
          specifier.importKind === "type"
            ? []
            : specifier.type === "ImportDefaultSpecifier"
              ? ["default"]
              : specifier.type === "ImportSpecifier"
                ? [nameOf(specifier.imported)]
                : [],
        );
        add(node.source, "import", names);
        break;
      }
      case "ExportNamedDeclaration": {
        const values = node.exportKind === "type" ? [] : (node.specifiers as Node[]);
        const names = values.flatMap((specifier) =>
          specifier.exportKind === "type" ? [] : [nameOf(specifier.local)],
        );
        add(node.source, "import", names);
        break;
      }
      case "ExportAllDeclaration":
      case "ImportExpression":
      case "TSImportType":
        add(node.source, "other");
        break;
      case "TSExternalModuleReference":
        add(node.expression, "require");
        break;
      case "CallExpression": {
        const callee = node.callee as Node;
        const argument = (node.arguments as unknown[])[0];
        if (isIdentifier(callee, "require")) add(argument, "require");
        else if (callee.type === "MemberExpression" && !callee.computed) {
          const object = callee.object as Node;
          const property = (callee.property as Node).name as string;
          if (isIdentifier(object, "require") && property === "resolve") add(argument, "other");
          else if (
            object.type === "MetaProperty" &&
            isIdentifier(object.meta as Node, "import") &&
            isIdentifier(object.property as Node, "meta") &&
            property === "resolve"
          )
            add(argument, "other");
          else if (object.type === "Identifier" && MOCKS.get(object.name as string)?.has(property))
            add(argument, "mock");
        }
        break;
      }
      // `const { load } = require("js-yaml")` and `require("js-yaml").load`
      // read names from it.
      case "VariableDeclarator":
      case "AssignmentExpression": {
        const id = (node.id ?? node.left) as Node;
        const argument = requireArgument(node.init ?? node.right);
        if (argument && id.type === "ObjectPattern")
          add(
            argument,
            "require",
            (id.properties as Node[]).flatMap((property) =>
              property.type === "Property" ? propertyNames(property.key, property.computed) : [],
            ),
          );
        break;
      }
      case "MemberExpression": {
        const argument = requireArgument(node.object);
        if (argument) add(argument, "require", propertyNames(node.property, node.computed));
      }
    }
  });
  return { specifiers: [...found.values()] };
}

// A computed key like [name] reads a variable, but ["name"] is a known export.
function propertyNames(key: unknown, computed: unknown): string[] {
  if (!computed) return [nameOf(key)];
  const literal = stringLiteral(key);
  return literal ? [literal.value] : [];
}

// The argument of a `require()` call.
function requireArgument(node: unknown): unknown {
  const call = node as Node | null;
  if (call?.type !== "CallExpression" || !isIdentifier(call.callee as Node, "require"))
    return undefined;
  return (call.arguments as unknown[])[0];
}

// An identifier's name, or a string literal's value, as in `import { "a-b" as c }`.
const nameOf = (node: unknown) => {
  const { name, value } = node as Node;
  return (name ?? value) as string;
};

type Node = { type: string; [key: string]: unknown };

function walk(node: unknown, visit: (node: Node) => void) {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) walk(node[i], visit);
  } else if (node && typeof node === "object") {
    // SAFETY: Oxc objects are visited as nodes only after checking their string type tag.
    const record = node as Node;
    if (typeof record.type === "string") visit(record);
    for (const key in record) {
      const value = record[key];
      if (value && typeof value === "object") walk(value, visit);
    }
  }
}

const isIdentifier = (node: Node, name: string) => node.type === "Identifier" && node.name === name;

// A string literal, or a template literal without substitutions.
function stringLiteral(node: unknown): { value: string; start: number; end: number } | undefined {
  if (!node || typeof node !== "object") return undefined;
  const { type, value, start, end, quasis, expressions } = node as Node;
  if (type === "Literal" && typeof value === "string")
    return { value, start: start as number, end: end as number };
  if (type === "TemplateLiteral" && !(expressions as unknown[]).length) {
    const cooked = ((quasis as Node[])[0]!.value as { cooked: string | null }).cooked;
    if (cooked !== null) return { value: cooked, start: start as number, end: end as number };
  }
  return undefined;
}

function inSourceOrder(specifiers: Specifier[]) {
  return specifiers.toSorted((a, b) => a.start - b.start);
}

// A destructuring pattern can mention another module before its initializer.
function setLines(code: string, specifiers: Specifier[]) {
  code = normalizeBreaks(code);
  let line = 1;
  let next = code.indexOf("\n");
  for (const specifier of inSourceOrder(specifiers)) {
    while (next !== -1 && next < specifier.start) {
      line++;
      next = code.indexOf("\n", next + 1);
    }
    specifier.line = line;
  }
}

function lineOf(code: string, offset: number) {
  code = normalizeBreaks(code);
  let line = 1;
  for (let i = code.indexOf("\n"); i !== -1 && i < offset; i = code.indexOf("\n", i + 1)) line++;
  return line;
}

// Keep offsets intact. The LF in CRLF already counts that break.
function normalizeBreaks(code: string) {
  return code.replace(/\r(?!\n)|[\u2028\u2029]/g, "\n");
}
