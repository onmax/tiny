// `match` takes time linear in the text when a link holds many schemas, each
// of which linkify-it validates to the end of the link, or when hosts run
// together, which linkify-it reads again from each separator.
import { describe, expect, it } from "vite-plus/test";
import LinkifyIt from "../src/linkify-it/index.ts";

// The slope of the time's logarithm against the text's: about 1 when the work
// is linear, 2 when it's quadratic.
const LINEAR = 1.5;

/** The slope from about 16,000 characters to 16 times as many, by the fastest of ten runs. */
function slope(text: (n: number) => string, read: (text: string) => unknown): number {
  const n = Math.ceil(16_000 / (text(2).length - text(1).length));
  const best = (size: number) => {
    const input = text(size * n);
    let fastest = Infinity;
    for (let run = 0, spent = 0; run < 10 && spent < 200_000; run++) {
      const start = process.cpuUsage();
      read(input);
      const { user, system } = process.cpuUsage(start);
      fastest = Math.min(fastest, user + system);
      spent += user + system;
    }
    return fastest;
  };
  best(1);
  return Math.log(best(16) / best(1)) / Math.log(16);
}

const custom = () => LinkifyIt({ "git:": "http:", "id:": { validate: /^\S+/ } });

const SHAPES: [string, (n: number) => string][] = [
  ["URLs joined by commas", (n) => "https://example.com/a.png,".repeat(n)],
  ["minified JSON with URLs", (n) => `[${'{"id":1,"url":"https://example.com/p"},'.repeat(n)}]`],
  ["URLs in a query", (n) => "https://a.com/r?u=".repeat(n)],
  ["URLs in a fuzzy link", (n) => `a.com/${",https://a.com/b".repeat(n)}`],
  ["protocol-relative URLs", (n) => "//example.com/a.png,".repeat(n)],
  ["an aliased schema", (n) => "git://example.com/a,".repeat(n)],
  ["fuzzy links joined by pipes", (n) => `${"a.com|".repeat(n)} b.com`],
  ["hosts that go on after a TLD", (n) => `${"=a.com.xn--".repeat(n)} b.com`],
  ["a schema with a regular expression", (n) => "id:abcdefgh,".repeat(n)],
];

describe("tinylinkify/linkify-it takes linear time on", () => {
  it.each(SHAPES)("%s", (_, text) => {
    const l = custom();
    expect(l.match(text(100))).not.toBeNull();
    expect(slope(text, (input) => l.match(input))).toBeLessThan(LINEAR);
  });
});
