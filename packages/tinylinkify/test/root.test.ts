// The root, tinylinkify's own API: GFM autolink literals in plain text, as
// remark-gfm finds them. scripts/fuzz-gfm.ts checks it against remark-gfm on
// fuzzed text; these are the rules, one case each.
import { describe, expect, it } from "vite-plus/test";
import { find, test } from "../src/index.ts";

const urls = (text: string) => find(text).map((link) => link.url);
const texts = (text: string) => find(text).map((link) => link.text);

describe("find", () => {
  it("returns each link with its place, text, URL and schema", () => {
    expect(find("Visit www.commonmark.org/help for more.")).toEqual([
      {
        schema: "",
        index: 6,
        lastIndex: 29,
        text: "www.commonmark.org/help",
        url: "http://www.commonmark.org/help",
      },
    ]);
    expect(find("a https://example.com b")).toEqual([
      {
        schema: "https:",
        index: 2,
        lastIndex: 21,
        text: "https://example.com",
        url: "https://example.com",
      },
    ]);
    expect(find("mail foo@bar.baz")).toEqual([
      {
        schema: "mailto:",
        index: 5,
        lastIndex: 16,
        text: "foo@bar.baz",
        url: "mailto:foo@bar.baz",
      },
    ]);
    expect(find("no links here")).toEqual([]);
  });

  it("links www. and http(s):// URLs, and emails", () => {
    expect(urls("www.example.com http://example.com HTTPS://EXAMPLE.COM a@b.co")).toEqual([
      "http://www.example.com",
      "http://example.com",
      "HTTPS://EXAMPLE.COM",
      "mailto:a@b.co",
    ]);
  });

  it("leaves out trailing punctuation, unmatched closing parentheses and character references", () => {
    expect(texts("Visit www.commonmark.org.")).toEqual(["www.commonmark.org"]);
    expect(texts("see https://example.com/a?b=c!),")).toEqual(["https://example.com/a?b=c"]);
    expect(texts("www.google.com/search?q=Markup+(business)))")).toEqual([
      "www.google.com/search?q=Markup+(business)",
    ]);
    expect(texts("(www.google.com/search?q=Markup+(business))")).toEqual([
      "www.google.com/search?q=Markup+(business)",
    ]);
    expect(texts("www.google.com/search?q=commonmark&hl;")).toEqual([
      "www.google.com/search?q=commonmark",
    ]);
    expect(texts("www.commonmark.org/he<lp")).toEqual(["www.commonmark.org/he"]);
  });

  it("links a host with no dot after http(s)://, but not an underscore in its last two labels", () => {
    expect(urls("http://localhost:3000/x")).toEqual(["http://localhost:3000/x"]);
    expect(urls("www.a_b.com www.ab.c_d https://a_b.example.com/x")).toEqual([
      "https://a_b.example.com/x",
    ]);
  });

  it("needs whitespace or `(*_[]~` before www., and no letter before http", () => {
    expect(urls("x www.a.com (www.b.com ~www.c.com")).toEqual([
      "http://www.a.com",
      "http://www.b.com",
      "http://www.c.com",
    ]);
    expect(urls("1http://a.com xhttp://b.com")).toEqual(["http://a.com"]);
    // remark-gfm's second search links after any punctuation.
    expect(urls('"www.a.com"')).toEqual(["http://www.a.com"]);
  });

  it("takes emails as GFM does, so @mentions aren't links", () => {
    expect(urls("hey @alice and @bob.smith")).toEqual([]);
    for (const local of ["+", "-", ".", "_", "0"])
      expect(texts(`@alice ${local}@a.b`)).toEqual([`${local}@a.b`]);
    expect(urls("hello@mail+xyz.example isn't valid, but hello+xyz@mail.example is.")).toEqual([
      "mailto:hello+xyz@mail.example",
    ]);
    expect(urls("a.b-c_d@a.b a.b-c_d@a.b. a.b-c_d@a.b- a.b-c_d@a.b_")).toEqual([
      "mailto:a.b-c_d@a.b",
      "mailto:a.b-c_d@a.b",
    ]);
  });

  it("finds what remark-gfm's parser skips with its second search", () => {
    // The parser skips an email after `/`; the search doesn't.
    expect(texts("/a@b.co")).toEqual(["a@b.co"]);
    // The parser reads the address after `mailto:` and leaves the prefix out.
    expect(find("mailto:foo@bar.com")).toMatchObject([
      { index: 7, text: "foo@bar.com", schema: "mailto:" },
    ]);
    // A domain the parser turns down, the search links, prefix and all.
    expect(find("mailto:foo@a.-b")).toMatchObject([
      { index: 0, text: "mailto:foo@a.-b", url: "mailto:foo@a.-b" },
    ]);
    expect(find("xmpp:foo@a.-b/txt")).toMatchObject([
      { text: "xmpp:foo@a.-b/txt", schema: "xmpp:" },
    ]);
  });

  it("balances parentheses within each quoted URL after another link", () => {
    expect(texts('a@b.co "www.example.org/a((b.)!)," "www.example.org/a)b(c.)"')).toEqual([
      "a@b.co",
      "www.example.org/a((b.)!)",
      "www.example.org/a)b(c",
    ]);
  });

  it("keeps links found in separate searches in source order", () => {
    const text =
      '/d@c.io https://example.com mailto:foo@a.-b xmpp:foo@a.-b/txt "www.hello.world" /a@foo.bar';
    expect(find(text).map(({ index, lastIndex, text }) => [index, lastIndex, text])).toEqual([
      [1, 7, "d@c.io"],
      [8, 27, "https://example.com"],
      [28, 43, "mailto:foo@a.-b"],
      [44, 61, "xmpp:foo@a.-b/txt"],
      [63, 78, "www.hello.world"],
      [81, 90, "a@foo.bar"],
    ]);
  });

  it("reads UTF-16 code units, as micromark does", () => {
    expect(urls("www.點看.com https://例え.テスト/パス")).toEqual([
      "http://www.點看.com",
      "https://例え.テスト/パス",
    ]);
    expect(texts("www.a.com/😀!")).toEqual(["www.a.com/😀"]);
  });

  it("bounds rejected candidate scanning as input grows", () => {
    for (const size of [4000, 8000, 16000]) {
      const input = "www._".repeat(size) + "a_";
      const start = performance.now();
      expect(find(input)).toEqual([]);
      expect(test(input)).toBe(false);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it("preserves links and offsets after rejected hosts", () => {
    for (const separator of [" ", "\n", "!", "/"]) {
      for (const url of ["www.example.com", "https://example.com"]) {
        const prefix = "www._".repeat(100) + "a_" + separator;
        expect(find(prefix + url)).toEqual([
          {
            schema: url.startsWith("https:") ? "https:" : "",
            index: prefix.length,
            lastIndex: prefix.length + url.length,
            text: url,
            url: url.startsWith("https:") ? url : "http://" + url,
          },
        ]);
      }
    }
    expect(texts("www._www.com")).toEqual(["www.com"]);
    expect(texts('"www._"www.example.com')).toEqual(["www.example.com"]);
  });

  it("preserves link precedence when email, scheme and www candidates overlap", () => {
    expect(texts("www.foo@bar.com www.foo@bar foo@bar@baz.com http:// http://a.com")).toEqual([
      "www.foo@bar.com",
      "www.foo@bar",
      "bar@baz.com",
      "http://a.com",
    ]);
    expect(texts("http://http://a.com")).toEqual(["http://http://a.com"]);
    expect(texts("www.a.com/x@y.z awww.b.com")).toEqual(["www.a.com/x@y.z"]);
  });

  it("runs in linear time on long runs of trailing punctuation", () => {
    const start = performance.now();
    find(`www.a.com/${".".repeat(200_000)}x ${"(".repeat(100_000)}`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("test", () => {
  it("says whether there's a link", () => {
    expect(test("see www.example.com")).toBe(true);
    expect(test("@alice see you at 10")).toBe(false);
  });
});
