// A shared .ts file here makes each package's build emit declarations outside dist/.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as Module from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

/** @type {typeof import("./dist.d.mts").createDist} */
export function createDist(script, { yaml, mapper } = {}) {
  const root = (path = "") => fileURLToPath(new URL(`../${path}`, script));
  const { exports, bin } = JSON.parse(readFileSync(root("package.json"), "utf8"));
  const paths = Object.values(exports);
  if (yaml) paths.push(...Object.values(bin));

  const ENTRIES = Object.fromEntries(
    paths
      .filter((path) => path.endsWith(".mjs"))
      .map((path) => [path.slice("./dist/".length, -".mjs".length), root(path)]),
  );

  const SOURCES = new Map(
    Object.entries(ENTRIES).map(([name, file]) => {
      const flat = root(`src/${name}.ts`);
      const useFlat = yaml ? existsSync(flat) : name === "index";
      return [useFlat ? flat : root(`src/${name}/index.ts`), file];
    }),
  );

  function stale() {
    const built = Object.values(ENTRIES).map((file) =>
      existsSync(file) ? statSync(file).mtimeMs : 0,
    );
    const sources = ["package.json", "tsconfig.json", "vite.config.ts"].map(root);
    if (mapper) sources.push(root("../mapper.mjs"));
    for (const file of readdirSync(root("src"), { recursive: true, encoding: "utf8" }))
      sources.push(root(`src/${file}`));
    const oldest = Math.min(...built);
    if (!oldest) return "dist/ is missing an entry";
    const newer = sources.find((file) => statSync(file).mtimeMs > oldest);
    return newer && `${newer} is newer than dist/`;
  }

  function build() {
    if (!stale()) return;
    execFileSync(root("node_modules/.bin/vp"), ["pack"], {
      cwd: root(),
      stdio: ["ignore", process.stderr, "inherit"],
    });
  }

  return { ENTRIES, builtFile: (path) => SOURCES.get(path), stale, build };
}

// Run a package script against dist/ with node --import ./scripts/dist-loader.ts.
/** @type {typeof import("./dist.d.mts").registerDistLoader} */
export function registerDistLoader({ builtFile, stale }) {
  const reason = stale();
  if (reason) throw new Error(`${reason}; run \`pnpm build\` first`);

  Module.registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      const built = resolved.url.startsWith("file:") && builtFile(fileURLToPath(resolved.url));
      return built
        ? { url: pathToFileURL(built).href, format: "module", shortCircuit: true }
        : resolved;
    },
  });
}
