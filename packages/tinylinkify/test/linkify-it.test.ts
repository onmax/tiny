// What tinylinkify/linkify-it does beyond what linkify-it's own tests and the
// fuzzer check (scripts/linkify-it-tests.ts, scripts/fuzz.ts).
import { createRequire } from "node:module";
import original from "linkify-it";
import { describe, expect, it } from "vite-plus/test";
import LinkifyIt from "../src/linkify-it/index.ts";

// Its types only allow `new`.
const Original = original as unknown as typeof LinkifyIt;

describe("tinylinkify/linkify-it", () => {
  it("is what require() returns, as linkify-it's CommonJS build is", () => {
    // Node loads the file again for require(), so it's another copy of the constructor.
    const required = createRequire(import.meta.url)("../src/linkify-it/index.ts");
    expect(typeof required).toBe("function");
    expect(required.name).toBe(LinkifyIt.name);
    expect(required().match("a.com")[0].url).toBe("http://a.com");
  });

  it("keeps `re`'s sources usable without the u flag, as linkify-it's README uses them", () => {
    const l = LinkifyIt().add("@", {
      validate(text, pos, self: any) {
        const tail = text.slice(pos);
        if (!self.re.twitter)
          self.re.twitter = new RegExp(`^([a-zA-Z0-9_]){1,15}(?!_)(?=$|${self.re.src_ZPCc})`);
        return self.re.twitter.test(tail) ? tail.match(self.re.twitter)![0].length : 0;
      },
      normalize(m) {
        m.url = `https://twitter.com/${m.url.replace(/^@/, "")}`;
      },
    });
    expect(l.match("hello, @gamajoba_!")?.[0]?.text).toBe("@gamajoba_");
    expect(new RegExp(`^(?:${l.re.src_P})$`).test("«")).toBe(true);
    expect(new RegExp(`^(?:${l.re.src_P})$`).test("\u{10100}")).toBe(true);
    expect(new RegExp(`^(?:${l.re.src_P})$`).test("a")).toBe(false);
  });

  it("reads punctuation from the engine", () => {
    const a = LinkifyIt();
    // U+1B7F, BALINESE PANTI BAWAK, came in Unicode 16; uc.micro 2.1.0 has 15.1.
    const engine = /\p{P}/u.test("᭿");
    expect(new RegExp(`^(?:${a.re.src_P})$`).test("᭿")).toBe(engine);
  });

  it("keeps the fuzzy link pattern well under the 20 KiB where V8 stops optimizing", () => {
    expect(LinkifyIt().re.link_fuzzy_global!.source.length).toBeLessThan(15_000);
    expect(
      LinkifyIt().tlds(["onion", "local", "internal"], true).re.link_fuzzy_global!.source.length,
    ).toBeLessThan(15_000);
  });

  it.each([
    "https://a.com/1,https://b.com/2,//c.com,mailto:a@b.co,d.com",
    "https://a.com/1<https://b.com/2,x https://c.com",
    "a.com/?u=https://b.com,https://c.com https://d.com",
    "x@a.com,https://b.com/x,y@c.com",
    "mailto:a@b.co,https://c.com",
    "https://,https://a.com,http://!,http://b.com",
    "//a.com/b //a.com,//b.com ///c.com",
    "id:a,id:b git://a.com/,git://b.com",
  ])("finds what linkify-it finds in %s", (text) => {
    const found = [LinkifyIt, Original].map((make) =>
      make({ "git:": "http:", "id:": { validate: /^\w+/ } }).match(text),
    );
    expect(found[0]).not.toBeNull();
    expect(JSON.stringify(found[0])).toBe(JSON.stringify(found[1]));
  });

  it("runs a validator function on every hit, in order and before any normalizer", () => {
    const calls = [LinkifyIt, Original].map((make) => {
      const log: (string | number)[] = [];
      const l = make({
        "id:": {
          validate: (_text: string, pos: number) => log.push(pos) && 1,
          normalize: (m: { index: number }) => void log.push(`normalize ${m.index}`),
        },
      });
      l.match("id:a https://a.com/,id:b,id:c id:d");
      return log;
    });
    expect(calls[0]).toEqual([3, 23, 28, 33, "normalize 0", "normalize 30"]);
    expect(calls[0]).toEqual(calls[1]);
  });

  it("validates with the schemas it started with when a normalizer changes them", () => {
    const urls = [LinkifyIt, Original].map((make) => {
      const l = make({
        "id:": { validate: /^\w+/, normalize: () => void l.add("ftp:", { validate: /^/ }) },
      });
      return l.match("id:a ftp://a.com")?.map((m) => m.url);
    });
    expect(urls[0]).toEqual(["id:a", "ftp://a.com"]);
    expect(urls[0]).toEqual(urls[1]);
  });

  it("validates before the next search coerces a string-like input", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const l = make({ "id:": { validate: /^a/ } }, { fuzzyLink: false, fuzzyEmail: false });
      let calls = 0;
      const text = Object.assign(Object("id:a"), {
        toString() {
          if (++calls === 3) l.add("id:", { validate: /^z/ });
          return "id:a";
        },
      });
      return l.match(text)?.[0]?.raw;
    });
    expect(found).toEqual(["id:a", "id:a"]);
  });

  it("keeps earlier matches when a validator changes their schema", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const l = make({
        "id:": { validate: /^a/ },
        "x:": {
          validate: () => {
            l.add("id:", { validate: /^z/ });
            return 1;
          },
        },
      });
      return l.match("id:a x:b")?.map((m) => m.raw);
    });
    expect(found[0]).toEqual(["id:a", "x:b"]);
    expect(found[0]).toEqual(found[1]);
  });

  it("shows every pattern in `re` as linkify-it does, compiled or not", () => {
    const [ours, theirs] = [LinkifyIt, Original].map((make) => make().re);
    expect(Object.keys(ours!)).toEqual(Object.keys(theirs!));
    for (const [name, value] of Object.entries(theirs!)) {
      if (!(value instanceof RegExp)) continue;
      expect(ours![name]).toBeInstanceOf(RegExp);
      expect(ours![name]!.flags).toBe(value.flags);
      expect(ours![name]).toBe(ours![name]);
    }
  });

  it("uses a pattern replaced before anything read it", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const l = make();
      l.re.link_no_ip_fuzzy_global = /(^|\s)(a\.\w+)/gi;
      l.re.pretest = /never/;
      return [l.pretest("a.com"), l.match("b.com a.zzz")?.map((m) => m.raw)];
    });
    expect(found[0]).toEqual([false, ["a.zzz"]]);
    expect(found[0]).toEqual(found[1]);
  });

  it("keeps the patterns of a frozen `re`, and what you change on them", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const l = make();
      Object.freeze(l.re);
      const before = l.match("a.com me@x.org")?.map((m) => m.raw);
      l.re.email_fuzzy_global!.exec = () => null;
      return [before, l.match("a.com me@x.org")?.map((m) => m.raw)];
    });
    expect(found[0]).toEqual([["a.com", "me@x.org"], ["a.com"]]);
    expect(found[0]).toEqual(found[1]);
  });

  it("throws on an invalid TLD or template when it compiles, not when it matches", () => {
    for (const make of [LinkifyIt, Original]) {
      expect(() => make().tlds("(")).toThrow(SyntaxError);
      const l = make();
      l.onCompile = function (this: { re: Record<string, string> }) {
        this.re.tpl_link_fuzzy = "(";
      } as unknown as typeof l.onCompile;
      expect(() => l.add("x:", "http:")).toThrow(SyntaxError);
      expect(make().tlds("co[mn]").match("a.con")?.[0]?.raw).toBe("a.con");
    }
  });

  it("searches the schemas installed by a custom schema test", () => {
    const l = LinkifyIt();
    l.re.schema_test!.test = () => {
      l.add("id:", { validate: /^a/ });
      return true;
    };
    expect(l.match("id:a")?.[0]?.raw).toBe("id:a");
  });

  it("initializes covered patterns before a custom normalizer runs", () => {
    const l = LinkifyIt({
      "x:": { validate: /^\S+/, normalize: (): void => expect(l.re.http).toBeInstanceOf(RegExp) },
    });
    expect(l.match("x:a,https://a.com")).toHaveLength(1);
  });

  it("initializes covered patterns before an overridden default normalizer runs", () => {
    const l = LinkifyIt();
    l.normalize = () => expect(l.re.http).toBeInstanceOf(RegExp);
    expect(l.match("a.com/,https://a.com")).toHaveLength(1);
  });

  it("uses the matched schema length when a custom search advances lastIndex", () => {
    const l = LinkifyIt({ "id:": { validate: /^a/ } });
    const search = l.re.schema_search!;
    search.exec = (text) => {
      const match = RegExp.prototype.exec.call(search, text);
      if (match) search.lastIndex++;
      return match;
    };
    expect(l.match("id:aa")?.[0]?.raw).toBe("id:a");
  });

  it("still throws for a covered alias of a disabled schema", () => {
    for (const make of [LinkifyIt, Original]) {
      const l = make({ "x:": { validate: /^\S+/ } }).add("http:", null);
      expect(() => l.match("x:a,ftp:x")).toThrow(TypeError);
    }
  });

  it("resets a global validator on a covered hit", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const validate = /^a/g;
      validate.lastIndex = 1;
      return make({ "id:": { validate } })
        .match("https://a.com/,id:a id:a")
        ?.map((m) => m.raw);
    });
    expect(found[0]).toEqual(["https://a.com/,id:a", "id:a"]);
    expect(found[0]).toEqual(found[1]);
  });

  it("keeps earlier matches when a fuzzy search changes their schema", () => {
    const found = [LinkifyIt, Original].map((make) => {
      const l = make({ "id:": { validate: /^a/ } });
      l.re.email_fuzzy_global!.exec = () => {
        l.add("id:", { validate: /^z/ });
        return null;
      };
      return l.match("id:a")?.map((m) => m.raw);
    });
    expect(found[0]).toEqual(["id:a"]);
    expect(found[0]).toEqual(found[1]);
  });
});

describe("tinylinkify/linkify-it between fuzzy links", () => {
  // `match` jumps to the next place a link can end, so these put each kind of
  // character before, inside and after one, with prose around it.
  const hosts = [
    "a.com",
    "a|b.com",
    "a.com|b",
    "a.COM:80/x?y",
    "xn--a.xn--p1ai",
    "a.рф",
    "a.com_",
    "a.com._",
    "a.com.b",
  ];
  const edges = [
    " ",
    "\t",
    "\u3000",
    "",
    ",",
    "<",
    ">",
    "｜",
    "|",
    "中",
    "😀",
    "\udc00",
    " \udc00",
    "w \udc00",
  ];
  const texts = edges.flatMap((before) =>
    edges.map((after) =>
      hosts.map((host) => `some words${before}${host}${after}me@b.org then nothing`).join(" "),
    ),
  );

  it("finds the links linkify-it does and leaves the same lastIndex", () => {
    const [ours, theirs] = [LinkifyIt(), new Original()];
    for (const text of texts) {
      expect(ours.match(text), text).toEqual(theirs.match(text));
      for (const name of ["link_no_ip_fuzzy_global", "email_fuzzy_global"])
        expect(ours.re[name]!.lastIndex).toBe(theirs.re[name]!.lastIndex);
    }
  });
});
