// Each entry must agree with the library it replaces on mutated inputs and
// on random values.
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vite-plus/test";
import { engine, ENGINES } from "../scripts/shared.ts";

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });

describe.each(ENGINES)("tinyini/%s against its original", (name) => {
  it("checks Unicode separators after = without converting a boxed string twice", async () => {
    const { ours, theirs } = await engine(name);
    const text = "a=1\r\nb=x\u2028y\rc=x\u2029y\nd=2";
    const toString = vi.fn(() => text);
    const expected = theirs.parse(text);
    expect(ours.parse(text)).toEqual(expected);
    expect(ours.parse(Object.assign(Object(text), { toString }))).toEqual(expected);
    expect(toString).toHaveBeenCalledOnce();
  });

  it("reads quoted values that aren't JSON without having JSON.parse throw", async () => {
    const { ours, theirs } = await engine(name);
    const invalid = [
      String.raw`"C:\Program Files\x"`,
      String.raw`"C:\users"`,
      String.raw`"a" or "b"`,
      `"a\tb"`,
    ];
    const valid = [
      String.raw`"C:\\x \"y\" \u0041"`,
      String.raw`"\\"`,
      `""`,
      `' -1.5e+3 '`,
      `'null'`,
      `'{ "a": [ 1 ] }'`,
    ];
    const text = [...invalid, ...valid].map((value, i) => `k${i} = ${value}`).join("\n");
    const expected = theirs.parse(text);
    const parse = vi.spyOn(JSON, "parse");
    const value = ours.parse(text);
    const results = parse.mock.results.map(({ type }) => type);
    parse.mockRestore();
    expect(value).toEqual(expected);
    expect(results).toEqual(valid.map(() => "return"));
  });

  it("reads quoted values of 32 MB", async () => {
    const { ours } = await engine(name);
    for (const unit of ["a", "\\\\", "\\n"])
      expect(ours.unsafe(`"${unit.repeat(32e6 / unit.length)}"`)).toHaveLength(32e6 / unit.length);
  });

  it("parses mutated inputs as the original does, throws included", () => {
    expect(run("scripts/fuzz.ts", "10000", "1", name)).toMatch(
      / calls \(\d+ throw in .+\): 0 differences$/m,
    );
  });

  it("stringifies random values byte for byte as the original does, and round-trips them", () => {
    expect(run("scripts/fuzz-stringify.ts", "100", "1", name)).toMatch(
      /: 0 differ from .+; \d+ round trips, 0 differ$/m,
    );
  });
});
