import { mulberry32 } from "./support.ts";

// The order of each list and each random draw makes a failing seed reproducible.
export function dumpInputs(version: 4 | 5, seed: number) {
  const rand = mulberry32(seed);
  const int = (n: number) => Math.floor(rand() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  const chance = (p: number) => rand() < p;

  const pieces = [
    ..."abcxyzABZ019_.-+:#?,[]{}&*!|>'\"%@`=~<\\/ \t\n\r\0\x07\x1B\x7F\x85\xA0\u2028\u2029\uFEFF\uFFFE\uFFFF".split(
      "",
    ),
    "\uD800",
    "\uDC00",
    ...(version === 4 ? ["\uDBFF"] : []),
    "é",
    "日本",
    "😀",
    "\u{10FFFF}",
    "\uE000",
    "\uFEFE",
    "\uFFFD",
    "\x9F",
    "\xA1",
    ": ",
    " #",
    "- ",
    "? ",
    "  ",
    "\n\n",
    " \n",
    "\r\n",
    "\r\n\r\n",
    "\n ",
    "---",
    "...",
    "<<",
    "''",
    "true",
    "False",
    "NULL",
    "~",
    "null",
    "yes",
    "No",
    "on",
    "OFF",
    "y",
    "N",
    ...(version === 5 ? ["="] : []),
    "1:20",
    "1_0:2",
    "+1",
    "-0",
    "08",
    "0x1F",
    "0o17",
    "0b101",
    "1e5",
    "1.5",
    ".5",
    "-.inf",
    ".NaN",
    "2001-12-14",
    "2001-1-1 1:02:03",
    "12_3",
    ...(version === 4 ? ["RAW", "RAWfoo bar", "UPx y"] : []),
    "word",
    "longerword",
    "supercalifragilistic",
  ];
  const atoms = [
    "",
    " ",
    "a",
    "yes",
    "1:30",
    "-",
    "?",
    ":",
    "#",
    "true",
    "0.5",
    "2020-01-01",
    ...(version === 4 ? ["RAWxyz!!", "UPz"] : ["word", "="]),
  ];

  const breaks = ["  ", "\n", "\n\n", "\n  ", " \n", "\n\n\n", ""];
  if (version === 5) breaks.push("\t");

  // Words, runs of spaces and line breaks, for folding.
  function prose(): string {
    let s = chance(0.2) ? pick([" ", "\n", "  "]) : "";
    for (let n = int(80); n--;) {
      s += "abcdefghijklmnopqrstuvwxyz".slice(0, 1 + int(14));
      s += chance(0.85) ? " " : pick(breaks);
    }
    return s + (chance(0.3) ? pick(["\n", "\n\n", " "]) : "");
  }

  function str(): string {
    if (chance(0.15)) return pick(atoms);
    if (chance(0.15)) return prose();
    let s = "";
    const n = chance(0.1) ? 20 + int(120) : int(8);
    for (let i = 0; i < n; i++) s += chance(0.3) ? " " + pick(pieces) : pick(pieces);
    if (chance(0.03)) s = s.repeat(1 + int(60));
    return s;
  }

  const numbers = [
    0,
    -0,
    1,
    -1,
    42,
    1.5,
    -2.25,
    1e21,
    1e-7,
    5e-324,
    2 ** 53,
    -(2 ** 31),
    NaN,
    Infinity,
    -Infinity,
    0.1 + 0.2,
  ];

  return { rand, int, pick, chance, str, numbers };
}
