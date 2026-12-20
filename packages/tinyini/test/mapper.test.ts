// TypeScript 7.1 checks the projects in test/mapper with the built content
// mapper, which their tsconfig names by the package's path, and which
// TypeScript runs as package.json says.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { readMessages } from "../../mapper.mjs";
import { build } from "../scripts/dist.ts";

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** What tsrs prints for a project in test/mapper. */
async function check(project: string): Promise<string> {
  const args = ["-p", root(`test/mapper/${project}`), "--runExternalCode", "--pretty", "false"];
  try {
    await promisify(execFile)(root("node_modules/.bin/tsrs"), args, { cwd: root("test/mapper") });
    return "";
  } catch (error) {
    return (error as { stdout: string }).stdout.trim();
  }
}

beforeAll(build);

describe("content mapper", () => {
  it("reads consecutive messages across split headers and UTF-8 characters", () => {
    const bodies = ['{"name":"Á🪁"}', '{"id":0}'];
    const input = Buffer.from(
      bodies.map((body) => `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`).join(""),
    );
    for (let size = 1; size <= input.length; size++) {
      const received: string[] = [];
      const read = readMessages((body) => received.push(body));
      for (let i = 0; i < input.length; i += size) read(input.subarray(i, i + size));
      expect(received).toEqual(bodies);
    }
  });

  it("types an INI file as resolveJsonModule types JSON", async () => {
    expect(await check("tsconfig.json")).toBe("");
  });

  it("types values as `as const` would with `literal`", async () => {
    expect(await check("tsconfig.literal.json")).toBe("");
  });
});
