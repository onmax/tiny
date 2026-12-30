// What a project uses: its package.json files, which originals they depend
// on and at which version, its source files, its package manager and whether
// its git tree is clean.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { byName, npmAlias, parseVersion, pickRange, type Library } from "./libraries.ts";
import { COMPONENT, SCRIPT } from "./rewrite.ts";

// peerDependencies stay: the package's users install the original.
export const FIELDS = ["dependencies", "optionalDependencies", "devDependencies"] as const;
export type Field = (typeof FIELDS)[number];

export interface Found {
  library: Library;
  /** The package.json that depends on it, relative to the project. */
  manifest: string;
  field: Field | "peerDependencies";
  range: string;
  /** The installed version, if one was found. */
  version?: string;
  from: "node_modules" | "lockfile" | "package.json";
  /** The subpath that replaces this version, or why there is none. */
  target?: string;
  reason?: string;
}

export interface Project {
  root: string;
  /** package.json files, relative to the root. */
  manifests: string[];
  /** Files with imports to read, relative to the root. */
  files: string[];
  found: Found[];
}

export function scan(root: string): Project {
  const listed = listFiles(root);
  const manifests = listed.filter(
    (file) => file === "package.json" || file.endsWith("/package.json"),
  );
  const files = listed.filter((file) => SCRIPT.test(file) || COMPONENT.test(file));
  const rootManager = readJson(join(root, "package.json"))?.packageManager;
  const lockfileByDir = new Map<string, string | undefined>();
  const lockfileCache = new Map<string, CachedLockfile | null>();
  const nodeModulesCache = new Map<string, { name?: string; version: string } | null>();
  const found: Found[] = [];
  for (const manifest of manifests) {
    const json = readJson(join(root, manifest));
    if (!json) continue;
    const dir = join(root, dirname(manifest));
    const lockfile = cachedLockfilePath(dir, lockfileByDir);
    const manager = detectManager(json.packageManager ?? rootManager, lockfile);
    // A peer dependency alone stays, but still owns the imports below it.
    for (const field of [...FIELDS, "peerDependencies" as const]) {
      const deps = json[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
        // npm lets optionalDependencies override the same key in dependencies.
        if (field === "dependencies" && Object.hasOwn(json.optionalDependencies ?? {}, name))
          continue;
        if (
          field === "peerDependencies" &&
          FIELDS.some((other) => Object.hasOwn(json[other] ?? {}, name))
        )
          continue;
        const library = byName.get(name);
        if (!library || typeof range !== "string") continue;
        const linked = fromNodeModules(dir, name, nodeModulesCache);
        const resolved =
          linked ??
          (lockfile ? fromLockfile(lockfile, dir, name, range, lockfileCache) : undefined);
        // In npm, even a numeric alias names a package. Installed copies can be stale.
        const installedName =
          manager === "npm" || (linked?.inherited && manager !== "yarn")
            ? undefined
            : resolved?.name;
        const alias = npmAlias(name, range, installedName, manager === "yarn");
        if (alias) {
          // The alias still owns imports below this manifest.
          found.push({
            library,
            manifest,
            field,
            range,
            from: "package.json",
            reason: `${name} is an alias for ${alias}`,
          });
          continue;
        }
        const installed = resolved?.version;
        const parsed = installed === undefined ? undefined : parseVersion(installed);
        // null when the range allows versions with different drop-ins.
        const picked = parsed ? library.pick(parsed) : pickRange(library, range);
        // A package's users install its peer dependencies, so code that
        // imports one keeps importing it.
        const peer = Object.hasOwn((json.peerDependencies as object | undefined) ?? {}, name);
        const target = peer ? undefined : (picked ?? undefined);
        found.push({
          library,
          manifest,
          field,
          range,
          version: installed,
          from: linked ? "node_modules" : installed ? "lockfile" : "package.json",
          target,
          reason: target
            ? undefined
            : peer
              ? `${name} is also a peer dependency, which this package's users install`
              : picked === undefined
                ? `${name} ${installed ?? range} has no drop-in: ${library.tiny} covers ${library.covers}`
                : `can't tell which ${name} "${range}" is: install the dependencies first`,
        });
      }
    }
  }
  return { root, manifests, files, found };
}

// Every file git doesn't ignore, or outside git every file but those in dot
// directories, leaving out node_modules and dist either way.
function listFiles(root: string): string[] {
  const skip = (path: string) => /(?:^|\/)(?:node_modules|dist)\//.test(path);
  const git = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (git.status === 0)
    return git.stdout
      .split("\0")
      .filter((file) => file && !skip(file) && existsSync(join(root, file)))
      .sort();
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !skip(`${path}/`)) visit(path);
      } else if (entry.isFile()) files.push(path);
    }
  };
  visit("");
  return files.sort();
}

export function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const json: unknown = JSON.parse(readFileSync(path, "utf8"));
    return json && typeof json === "object" ? (json as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

interface Resolution {
  name?: string;
  version?: string;
}

// The package Node would load from `dir`.
function fromNodeModules(
  dir: string,
  name: string,
  cache: Map<string, { name?: string; version: string } | null>,
) {
  for (let at = dir; ; at = dirname(at)) {
    const key = `${at}\0${name}`;
    let entry = cache.get(key);
    if (entry === undefined) {
      const json = readJson(join(at, "node_modules", name, "package.json"));
      entry =
        typeof json?.version === "string"
          ? {
              name: typeof json.name === "string" ? json.name : undefined,
              version: json.version,
            }
          : null;
      cache.set(key, entry);
    }
    if (entry)
      return {
        name: entry.name,
        version: entry.version,
        inherited: at !== dir,
      };
    if (dirname(at) === at) return undefined;
  }
}

function cachedLockfilePath(
  dir: string,
  cache: Map<string, string | undefined>,
): string | undefined {
  if (cache.has(dir)) return cache.get(dir);
  const visited: string[] = [];
  let found: string | undefined;
  for (let at = dir; ; at = dirname(at)) {
    if (cache.has(at)) {
      found = cache.get(at);
      break;
    }
    visited.push(at);
    for (const name of Object.keys(LOCKFILES)) {
      if (existsSync(join(at, name))) {
        found = join(at, name);
        break;
      }
    }
    if (found || dirname(at) === at || existsSync(join(at, ".git"))) break;
  }
  for (const at of visited) cache.set(at, found);
  return found;
}

// In the order a package manager reads them: npm prefers its shrinkwrap.
const LOCKFILES = {
  "pnpm-lock.yaml": "pnpm",
  "npm-shrinkwrap.json": "npm",
  "package-lock.json": "npm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
} as const;
export type PackageManager = (typeof LOCKFILES)[keyof typeof LOCKFILES];

/** The nearest lockfile at or above the root, up to the repository's root. */
export function findLockfile(root: string): string | undefined {
  for (let at = root; ; at = dirname(at)) {
    for (const name of Object.keys(LOCKFILES))
      if (existsSync(join(at, name))) return join(at, name);
    if (dirname(at) === at || existsSync(join(at, ".git"))) return undefined;
  }
}

/** The package manager that installs the project, and where to run it. */
export function packageManager(root: string): { name: PackageManager; dir: string } {
  const lockfile = findLockfile(root);
  return {
    name: detectManager(readJson(join(root, "package.json"))?.packageManager, lockfile) ?? "npm",
    dir: lockfile ? dirname(lockfile) : root,
  };
}

function detectManager(
  declared: unknown,
  lockfile: string | undefined,
): PackageManager | undefined {
  if (lockfile)
    return LOCKFILES[lockfile.slice(dirname(lockfile).length + 1) as keyof typeof LOCKFILES];
  const name = typeof declared === "string" ? declared.split("@")[0] : undefined;
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") return name;
}

type CachedLockfile =
  | { kind: "pnpm"; lines: string[]; importers: Map<string, number> | null }
  | { kind: "npm"; json: unknown }
  | { kind: "yarn"; versions: Map<string, string> }
  | { kind: "bun"; text: string; versions: Map<string, string | undefined> };

function loadLockfile(
  lockfile: string,
  cache: Map<string, CachedLockfile | null>,
): CachedLockfile | null {
  if (cache.has(lockfile)) return cache.get(lockfile)!;
  const file = lockfile.slice(dirname(lockfile).length + 1);
  if (file === "bun.lockb" || !statSync(lockfile).isFile()) {
    cache.set(lockfile, null);
    return null;
  }
  const text = readFileSync(lockfile, "utf8");
  let parsed: CachedLockfile;
  if (file === "pnpm-lock.yaml") {
    const lines = text.split(/\r?\n/);
    const importersLine = lines.indexOf("importers:");
    let importers: Map<string, number> | null = null;
    if (importersLine !== -1) {
      importers = new Map();
      for (let i = importersLine + 1; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line.trim()) continue;
        const indent = indentOf(line);
        if (indent === 0) break;
        if (indent === 2 && line.endsWith(":")) {
          const key = unquoteLockfileKey(line.slice(0, -1));
          if (!importers.has(key)) importers.set(key, i);
        }
      }
    }
    parsed = { kind: "pnpm", lines, importers };
  } else if (file === "yarn.lock") {
    parsed = { kind: "yarn", versions: indexYarn(text) };
  } else if (file === "bun.lock") {
    parsed = { kind: "bun", text, versions: new Map() };
  } else {
    const json: unknown = JSON.parse(text);
    parsed = { kind: "npm", json };
  }
  cache.set(lockfile, parsed);
  return parsed;
}

function fromLockfile(
  lockfile: string,
  dir: string,
  name: string,
  range: string,
  cache: Map<string, CachedLockfile | null>,
): Resolution | undefined {
  const parsed = loadLockfile(lockfile, cache);
  if (!parsed) return undefined;
  const importer = relative(dirname(lockfile), dir).split(sep).join("/");
  if (parsed.kind === "pnpm")
    return { version: lookupPnpm(parsed.lines, parsed.importers, importer || ".", name) };
  if (parsed.kind === "yarn")
    return { version: parsed.versions.get(`${name}@${range.replace(/^npm:/, "")}`) };
  if (parsed.kind === "bun") {
    if (!parsed.versions.has(name)) parsed.versions.set(name, fromBun(parsed.text, name));
    return { version: parsed.versions.get(name) };
  }
  return lookupNpm(parsed.json, importer, name);
}

const unquoteLockfileKey = (key: string) => key.trim().replace(/^(['"])(.*)\1$/, "$2");
const indentOf = (line: string) => line.length - line.trimStart().length;

function lookupPnpm(
  lines: string[],
  importers: Map<string, number> | null,
  importer: string,
  name: string,
): string | undefined {
  let base = 0;
  let start = 0;
  if (importers !== null) {
    const at = importers.get(importer);
    if (at === undefined) return undefined;
    base = 4;
    start = at + 1;
  } else if (importer !== ".") return undefined;
  let field = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const indent = indentOf(line);
    if (indent < base) break;
    if (indent === base)
      field = /^\s*(?:dependencies|devDependencies|optionalDependencies):/.test(line);
    if (!field || indent !== base + 2) continue;
    // Package names have no colon.
    const colon = line.indexOf(":");
    if (unquoteLockfileKey(line.slice(0, colon)) !== name) continue;
    const inline = line.slice(colon + 1).trim();
    if (inline) return cleanVersion(inline);
    const next =
      lines[i + 1]?.match(/^\s+version:\s*(.+)$/) ?? lines[i + 2]?.match(/^\s+version:\s*(.+)$/);
    return next?.[1] ? cleanVersion(next[1]) : undefined;
  }
  return undefined;
}

// pnpm 7 and later list each project under `importers:`, and pnpm 6 the
// root's dependencies at the top, as `name: version` or a `version:` line
// below the name.
export function fromPnpm(text: string, importer: string, name: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const importers = lines.indexOf("importers:");
  if (importers === -1) return lookupPnpm(lines, null, importer, name);
  const at = lines.findIndex(
    (line, i) =>
      i > importers &&
      indentOf(line) === 2 &&
      line.endsWith(":") &&
      unquoteLockfileKey(line.slice(0, -1)) === importer,
  );
  if (at === -1) return undefined;
  return lookupPnpm(lines, new Map([[importer, at]]), importer, name);
}

// "4.1.0(supports-color@8.1.1)" and "'4.1.0'" read as 4.1.0, and a link or
// file version as none.
const cleanVersion = (text: string) => /^['"]?(\d+\.\d+\.\d+[^('"\s]*)/.exec(text)?.[1];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function npmResolution(entries: unknown, key: string): Resolution | undefined {
  if (!isRecord(entries)) return;
  const entry = entries[key];
  if (!isRecord(entry) || typeof entry.version !== "string") return;
  if (entry.name !== undefined && typeof entry.name !== "string") return;
  return { name: entry.name, version: entry.version };
}

function lookupNpm(json: unknown, importer: string, name: string): Resolution | undefined {
  if (!isRecord(json)) return;
  // The nearest node_modules above the importer that has it, as Node looks.
  const dirs = importer ? importer.split("/") : [];
  for (let depth = dirs.length; depth >= 0; depth--) {
    const prefix = dirs.slice(0, depth).join("/");
    const pkg = npmResolution(json.packages, `${prefix ? `${prefix}/` : ""}node_modules/${name}`);
    if (pkg?.version) return pkg;
  }
  return npmResolution(json.dependencies, name);
}

function indexYarn(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s|^#/.test(line) || !line.endsWith(":")) continue;
    let version: string | undefined;
    let j = i + 1;
    for (; j < lines.length && /^\s/.test(lines[j]!); j++) {
      if (version === undefined) {
        const match = /^\s+version:?\s+"?([^"\s]+)"?/.exec(lines[j]!);
        if (match) version = match[1];
      }
    }
    if (version !== undefined) {
      for (const raw of line.slice(0, -1).split(",")) {
        const descriptor = raw.trim().replace(/^"|"$/g, "");
        const at = descriptor.indexOf("@", descriptor.startsWith("@") ? 1 : 0);
        if (at <= 0) continue;
        const pkg = descriptor.slice(0, at);
        const range = descriptor.slice(at + 1).replace(/^npm:/, "");
        const key = `${pkg}@${range}`;
        if (!versions.has(key)) versions.set(key, version);
      }
    }
    i = j - 1;
  }
  return versions;
}

// yarn 1 and yarn 2 and later both start an entry with its descriptors,
// `js-yaml@^4.1.0, js-yaml@^4.0.0:` or `"js-yaml@npm:^4.1.0":`, and give its
// version on a line below.
export function fromYarn(text: string, name: string, range: string): string | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s|^#/.test(line) || !line.endsWith(":")) continue;
    // yarn 2 quotes the whole key, `"a@npm:^1.0.0, a@npm:^1.1.0":`, and
    // yarn 1 each descriptor that needs it.
    const descriptors = line
      .slice(0, -1)
      .split(",")
      .map((descriptor) => descriptor.trim().replace(/^"|"$/g, ""));
    const ranges = descriptors
      .filter((descriptor) => descriptor.startsWith(`${name}@`))
      .map((descriptor) => descriptor.slice(name.length + 1).replace(/^npm:/, ""));
    if (!ranges.includes(range.replace(/^npm:/, ""))) continue;
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]!); j++) {
      const match = /^\s+version:?\s+"?([^"\s]+)"?/.exec(lines[j]!);
      if (match) return match[1];
    }
  }
  return undefined;
}

// bun.lock is JSON with trailing commas, whose `packages` map each name to
// `["name@version", ...]`.
function fromBun(text: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(`^\\s*"${escaped}": \\["${escaped}@([^"]+)"`, "m").exec(text)?.[1];
}

/** The paths git reports as changed or untracked under the root. */
export function gitChanges(root: string): string[] | undefined {
  const git = spawnSync("git", ["status", "--porcelain", "--", "."], {
    cwd: root,
    encoding: "utf8",
  });
  if (git.status !== 0) return undefined;
  return git.stdout.split("\n").filter(Boolean);
}
