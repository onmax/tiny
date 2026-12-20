import { execFileSync } from "node:child_process";
import { expect, it } from "vite-plus/test";

it("releases the last input after a full scan, an early match or a prefix check", () => {
  const script = `
    import { find, test } from "./src/index.ts";
    import LinkifyIt from "./src/gfm/index.ts";

    function heap() {
      global.gc();
      return process.memoryUsage().heapUsed;
    }

    for (const scan of [find, test, new LinkifyIt().matchAtStart]) {
      find("");
      const before = heap();
      scan("https://example.com " + "a".repeat(8 << 20));
      console.log(heap() - before);
    }
  `;
  const deltas = execFileSync(
    process.execPath,
    ["--expose-gc", "--input-type=module", "-e", script],
    {
      encoding: "utf8",
    },
  );
  for (const delta of deltas.trim().split("\n")) expect(Number(delta)).toBeLessThan(4 << 20);
});
