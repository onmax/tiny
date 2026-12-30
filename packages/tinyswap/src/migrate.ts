// Turns what a scan found into the edits for the libraries picked: each
// import of them pointed at its drop-in, and each package.json's
// dependencies swapped. Nothing here writes until `apply`.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FIELDS, readJson, type Field, type Found, type Project } from "./detect.ts";
import { EXPORTS, libraryOf, type Library, type Tiny } from "./libraries.ts";
import { findSpecifiers, markupStrings, replaceSpecifiers, type Specifier } from "./rewrite.ts";

export interface Change {
  line: number;
  from: string;
  to: string;
}

export interface FileEdit {
  /** Relative to the project. */
  file: string;
  before: string;
  after: string;
}

export interface Edit extends FileEdit {
  changes: Change[];
}

export interface Skipped {
  file: string;
  line?: number;
  specifier?: string;
  reason: string;
}

export interface ManifestEdit extends FileEdit {
  removed: string[];
  added: { name: string; range: string; field: Field }[];
  /** Originals that stay because an import of them couldn't move. */
  kept: string[];
}

export interface Plan {
  edits: Edit[];
  manifests: ManifestEdit[];
  skipped: Skipped[];
}

/**
 * The edits that move `names` to their drop-ins. `ranges` gives the version
 * range each tiny package is added with.
 */
export function plan(project: Project, names: string[], ranges: Record<Tiny, string>): Plan {
  const nameSet = new Set(names);
  // A declaration with no drop-in still decides which imports are its own.
  const declared = project.found.filter((found) => nameSet.has(found.library.name));
  const declaredByName = new Map<string, Declared>();
  for (const found of declared) {
    const name = found.library.name;
    let group = declaredByName.get(name);
    if (!group) {
      group = { byDir: new Map(), uniform: found };
      declaredByName.set(name, group);
    }
    const dir = dirname(found.manifest);
    if (!group.byDir.has(dir)) group.byDir.set(dir, found);
    if (found.target !== group.uniform?.target) group.uniform = undefined;
  }
  const picked = declared.filter((found) => found.target);
  const pickedNames = new Map(
    [...new Set(picked.map(({ library }) => library.name))].map((name) => [
      name,
      escapedName(name),
    ]),
  );
  const edits: Edit[] = [];
  const skipped: Skipped[] = [];
  // Each dependency, as its package.json and name, with an import that
  // stays, and with one that moves.
  const blocked = new Set<string>();
  const moved = new Set<string>();

  for (const file of project.files) {
    const before = readFileSync(join(project.root, file), "utf8");
    // Escapes can spell a library without its name appearing in the source.
    const hasBackslash = before.includes("\\");
    const mentioned = [...pickedNames].filter(
      ([name, escaped]) => before.includes(name) || (hasBackslash && escaped.test(before)),
    );
    if (!mentioned.length) continue;
    // An original the file may import without tinyswap reading it stays,
    // everywhere if no one package.json owns its imports.
    const keep = (name: string) => {
      const owner = ownerOf(declaredByName, name, file);
      const owners = owner ? [owner] : declaredByName.get(name)!.byDir.values();
      for (const { manifest } of owners) blocked.add(`${manifest}\0${name}`);
    };
    const result = findSpecifiers(before, file);
    if ("error" in result) {
      skipped.push({ file, reason: `can't parse it: ${result.error}` });
      for (const [name] of mentioned) keep(name);
      continue;
    }
    // A component's markup can import too, as in Svelte's `{#await import("yaml")}`.
    if (result.markup) {
      const originals = new Set<string>();
      for (const value of markupStrings(result.markup)) {
        const match = libraryOf(value);
        if (match) originals.add(match.library.name);
      }
      for (const name of pickedNames.keys()) {
        if (!originals.has(name)) continue;
        skipped.push({
          file,
          reason: `it names ${name} outside its <script> blocks, which tinyswap doesn't rewrite`,
        });
        keep(name);
      }
    }
    const decisions = new Map<
      Specifier,
      { library: string; owner?: Found; target?: string; reason?: string }
    >();
    const mocked = new Set<string>();
    const staying = new Set<string>();
    for (const specifier of result.specifiers) {
      const match = libraryOf(specifier.value);
      if (!match || !nameSet.has(match.library.name)) continue;
      const name = match.library.name;
      const owner = ownerOf(declaredByName, name, file);
      const decision = decide(specifier, match, owner);
      decisions.set(specifier, { library: name, owner, ...decision });
      if (specifier.kind === "mock") mocked.add(name);
      if (decision.reason) staying.add(name);
    }
    const changes: Change[] = [];
    const after = replaceSpecifiers(before, result.specifiers, (specifier) => {
      const decision = decisions.get(specifier);
      if (!decision) return undefined;
      const { value, line } = specifier;
      const { library, owner } = decision;
      // If an import stays, its mock and the other imports it stands in for stay too.
      if (decision.reason || (mocked.has(library) && staying.has(library))) {
        const reason =
          decision.reason ??
          `a mock of ${library} in this file stands in for an import of it that stays`;
        skipped.push({ file, line, specifier: value, reason });
        if (owner) blocked.add(`${owner.manifest}\0${library}`);
        return undefined;
      }
      moved.add(`${owner!.manifest}\0${library}`);
      changes.push({ line, from: value, to: decision.target! });
      return decision.target;
    });
    if (changes.length) edits.push({ file, before, after, changes });
  }

  const manifests: ManifestEdit[] = [];
  for (const [manifest, own] of Map.groupBy(picked, (found) => found.manifest)) {
    // The drop-ins have no command-line tools, so a script that runs an
    // original's keeps it.
    const scripts = readJson(join(project.root, manifest))?.scripts ?? {};
    for (const { library } of own)
      for (const [script, command] of Object.entries(scripts as Record<string, unknown>))
        for (const bin of library.bins ?? [])
          if (typeof command === "string" && runs(command, bin)) {
            skipped.push({
              file: manifest,
              reason: `the "${script}" script runs ${bin}, and ${library.tiny} has no command-line tool for it`,
            });
            blocked.add(`${manifest}\0${library.name}`);
          }
    const edit = editManifest(
      project.root,
      manifest,
      own,
      (name) => blocked.has(`${manifest}\0${name}`),
      (name) => moved.has(`${manifest}\0${name}`),
      ranges,
    );
    if (edit) manifests.push(edit);
  }
  return { edits, manifests, skipped };
}

// Where one specifier of a library picked goes, or why it stays.
function decide(
  { value, kind, names: read }: Specifier,
  { library, subpath }: { library: Library; subpath: string },
  owner: Found | undefined,
): { target?: string; reason?: string } {
  if (!owner)
    return {
      reason: `the package.json files that depend on ${library.name} pick different drop-ins, and none of them is above this file`,
    };
  const target = owner.target;
  if (!target) return { reason: `${owner.reason!}, in ${owner.manifest}` };
  if (subpath && !library.subpaths?.includes(subpath))
    return { reason: `${target} has no equivalent of ${value}` };
  const exports = EXPORTS[target]!;
  const missing = read.filter((name) => !exports.includes(name));
  if (missing.length) return { reason: `${target} doesn't export ${missing.join(", ")}` };
  // require() gives an ES module's exports, so a function that is the
  // default export is under `.default`.
  if (kind === "require" && !read.length && exports.length === 1)
    return {
      reason: `require() of ${target} gives { default }, so the function is under .default`,
    };
  return { target };
}

// Whether a shell command runs `bin`, as a command of its own.
const runs = (command: string, bin: string) =>
  new RegExp(`(?:^|[\\s;&|(])${bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s;&|)])`).test(
    command,
  );

interface Declared {
  /** The dependency in each package.json that has it, by the folder it's in. */
  byDir: Map<string, Found>;
  /** The first of them, if they all pick the same drop-in. */
  uniform?: Found;
}

// The dependency an import resolves to: the one in the nearest package.json
// above the file, or the only drop-in every package.json picks.
function ownerOf(byName: Map<string, Declared>, name: string, file: string): Found | undefined {
  const group = byName.get(name);
  if (!group) return undefined;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const found = group.byDir.get(dir);
    if (found) return found;
    if (dir === ".") return group.uniform;
  }
}

// Every way a string literal can spell a library's name: each character as
// itself, after a useless backslash, or as a hex, Unicode or octal escape,
// with line continuations between them.
function escapedName(name: string): RegExp {
  const chars = Array.from(name, (char) => {
    const code = char.charCodeAt(0);
    const hex = code.toString(16).replace(/[a-f]/, (digit) => `[${digit}${digit.toUpperCase()}]`);
    return `(?:\\\\?${char}|\\\\(?:x${hex}|u00${hex}|u\\{0*${hex}\\}|0?${code.toString(8)}))`;
  });
  return new RegExp(chars.join("(?:\\\\(?:\\r\\n|[\\n\\r\\u2028\\u2029]))*"));
}

// A dependency field outranks the ones after it: a drop-in that replaces a
// dependency and a devDependency is a dependency.
const RANK: Record<Field, number> = {
  dependencies: 0,
  optionalDependencies: 1,
  devDependencies: 2,
};

function editManifest(
  root: string,
  manifest: string,
  found: Found[],
  blocked: (name: string) => boolean,
  moved: (name: string) => boolean,
  ranges: Record<Tiny, string>,
): ManifestEdit | undefined {
  const before = readFileSync(join(root, manifest), "utf8");
  const json = JSON.parse(before) as Record<string, Record<string, string> | undefined>;
  const removed: string[] = [];
  const kept: string[] = [];
  const needs = new Map<Tiny, Field>();
  // Only a peer dependency alone has that field, and it has no drop-in.
  for (const { library, field } of found as (Found & { field: Field })[]) {
    // The tiny package comes in once an import uses it or the original goes.
    if (moved(library.name) || !blocked(library.name)) {
      const best = needs.get(library.tiny);
      if (best === undefined || RANK[field] < RANK[best]) needs.set(library.tiny, field);
    }
    if (blocked(library.name)) {
      kept.push(library.name);
      continue;
    }
    delete json[field]![library.name];
    // Removing an optional dependency must not activate the declaration it overrode.
    if (field === "optionalDependencies") delete json.dependencies?.[library.name];
    removed.push(library.name);
    // Its types go with it, from wherever they are.
    for (const other of FIELDS)
      if (library.types && json[other]?.[library.types] !== undefined) {
        delete json[other]![library.types];
        removed.push(library.types);
      }
  }
  const added: ManifestEdit["added"] = [];
  for (const [tiny, field] of needs) {
    const current = FIELDS.find((other) => json[other]?.[tiny] !== undefined);
    if (current && RANK[current] <= RANK[field]) continue;
    const range = current ? json[current]![tiny]! : ranges[tiny];
    if (current) delete json[current]![tiny];
    json[field] = insert(json[field] ?? {}, tiny, range);
    added.push({ name: tiny, range, field });
  }
  if (!removed.length && !added.length) return undefined;
  // A field the migration emptied goes, and one that was empty stays.
  const original = JSON.parse(before) as typeof json;
  for (const field of FIELDS)
    if (
      json[field] &&
      !Object.keys(json[field]).length &&
      Object.keys(original[field] ?? {}).length
    )
      delete json[field];
  const indent = /^\{\r?\n([ \t]+)"/.exec(before)?.[1] ?? "  ";
  const newline = before.includes("\r\n") ? "\r\n" : "\n";
  let after = JSON.stringify(json, null, indent);
  if (newline !== "\n") after = after.replaceAll("\n", newline);
  if (/\r?\n$/.test(before)) after += newline;
  return { file: manifest, before, after, removed, added, kept };
}

// Adds a key where it sorts, if the keys are sorted, or at the end.
function insert(deps: Record<string, string>, name: string, range: string) {
  const keys = Object.keys(deps);
  const sorted = keys.every((key, i) => i === 0 || keys[i - 1]! <= key);
  if (!sorted) return { ...deps, [name]: range };
  return Object.fromEntries(
    [...Object.entries(deps), [name, range] as const].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

export function apply(root: string, { edits, manifests }: Plan) {
  for (const { file, after } of [...edits, ...manifests]) writeFileSync(join(root, file), after);
}
