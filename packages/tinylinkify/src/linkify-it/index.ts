// A drop-in replacement for linkify-it 5.0.2: `import LinkifyIt from
// "tinylinkify/linkify-it"` works as `import LinkifyIt from "linkify-it"` does,
// with the same instance properties, `re` sources, validators and errors. It
// follows linkify-it's code closely, and the README lists where it differs:
// the Unicode punctuation class comes from the engine, and `match` skips the
// fuzzy scans that can't match and the schemas inside a link it already has.
import reFactory from "./re.ts";

export type Validate = (text: string, pos: number, self: LinkifyIt) => number | boolean;

export interface FullRule {
  validate: string | RegExp | Validate;
  normalize?: ((match: Match) => void) | undefined;
}

export type Rule = string | FullRule;

export interface SchemaRules {
  [schema: string]: Rule;
}

export interface Options {
  /** Recognize URLs without `http(s):` prefix. Default `true`. */
  fuzzyLink?: boolean | undefined;
  /** Allow IPs in fuzzy links. Can conflict with some texts like version numbers. Default `false`. */
  fuzzyIP?: boolean | undefined;
  /** Recognize emails without `mailto:` prefix. Default `true`. */
  fuzzyEmail?: boolean | undefined;
}

// Read at each call, as linkify-it does.
const kind = (obj: unknown) => Object.prototype.toString.call(obj);
const isString = (obj: unknown) => kind(obj) === "[object String]";
const isObject = (obj: unknown) => kind(obj) === "[object Object]";
const isRegExp = (obj: unknown) => kind(obj) === "[object RegExp]";
const isFunction = (obj: unknown) => kind(obj) === "[object Function]";

const escapeRE = (str: string) => str.replace(/[.?*+^$[\]\\(){}|-]/g, "\\$&");

const defaultOptions = { fuzzyLink: true, fuzzyEmail: true, fuzzyIP: false };

const isOptionsObj = (obj: any) =>
  // oxlint-disable-next-line no-prototype-builtins
  Object.keys(obj || {}).some((key) => defaultOptions.hasOwnProperty(key));

// The built-ins the shortcuts below rely on, as they were when this loaded,
// so a shortcut runs no code of yours and stops when a pattern's methods change.
/* oxlint-disable unbound-method */
const EXEC = RegExp.prototype.exec;
const TEST = RegExp.prototype.test;
const MATCH = RegExp.prototype[Symbol.match];
const INDEX_OF = String.prototype.indexOf;
/* oxlint-enable unbound-method */

// The regular expressions the validators below made, which match once where
// linkify-it tests and then matches: with no `g` or `y` flag and the built-in
// methods, both give the same. One replaced in `re`, recompiled with another
// flag, or given its own methods gets linkify-it's two calls.
const own = new WeakSet<RegExp>();

const stateless = (re?: RegExp) =>
  !re ||
  (!re.global && !re.sticky && re.exec === EXEC && re.test === TEST && re[Symbol.match] === MATCH);

// A validator that compiles its regular expression on first use, from the
// instance's `re`, since the host parts change with the TLDs.
const lazy =
  (
    name: string,
    source: (re: Record<string, any>) => string,
    check?: (text: string, pos: number) => boolean,
  ) =>
  (text: string, pos: number, self: any) => {
    const tail = text.slice(pos);
    if (!self.re[name]) own.add((self.re[name] = new RegExp(source(self.re), "i")));
    const re = self.re[name];
    if (own.has(re) && re.flags === "i" && stateless(re)) {
      const m = re.exec(tail);
      return m && (!check || check(text, pos)) ? m[0].length : 0;
    }
    if (re.test(tail)) {
      if (check && !check(text, pos)) return 0;
      return tail.match(re)![0].length;
    }
    return 0;
  };

const defaultSchemas: Record<string, any> = {
  "http:": {
    validate: lazy("http", (re) => `^\\/\\/${re.src_auth}${re.src_host_port_strict}${re.src_path}`),
  },
  "https:": "http:",
  "ftp:": "http:",
  "//": {
    validate: lazy(
      "no_http",
      (re) =>
        "^" +
        re.src_auth +
        // No single-level domains, because of false positives like `//test` in code comments.
        `(?:localhost|(?:(?:${re.src_domain})\\.)+${re.src_domain_root})` +
        re.src_port +
        re.src_host_terminator +
        re.src_path,
      // Not `://` or `///`, which protects from errors in the protocol name.
      (text, pos) => !(pos >= 3 && (text[pos - 3] === ":" || text[pos - 3] === "/")),
    ),
  },
  "mailto:": {
    validate: lazy("mailto", (re) => `^${re.src_email_name}@${re.src_host_strict}`),
  },
};

// Two-letter TLDs, as linkify-it's support/tlds_2char_gen.js writes them.
const tlds_2ch_src_re =
  "a[cdefgilmnoqrstuwxz]|b[abdefghijmnorstvwyz]|c[acdfghiklmnoruvwxyz]|d[ejkmoz]|e[cegrstu]|f[ijkmor]|g[abdefghilmnpqrstuwy]|h[kmnrtu]|i[delmnoqrst]|j[emop]|k[eghimnprwyz]|l[abcikrstuvy]|m[acdeghklmnopqrstuvwxyz]|n[acefgilopruz]|om|p[aefghklmnrstwy]|qa|r[eosuw]|s[abcdeghijklmnortuvxyz]|t[cdfghjklmnortvwz]|u[agksyz]|v[aceginu]|w[fs]|y[et]|z[amw]";

const tlds_default =
  "biz|com|edu|gov|net|org|pro|web|xxx|aero|asia|coop|info|museum|name|shop|рф".split("|");

function createValidator(re: RegExp) {
  return (text: string, pos: number) => {
    const tail = text.slice(pos);
    if (re.test(tail)) return tail.match(re)![0].length;
    return 0;
  };
}

function createNormalizer() {
  return (match: Match, self: LinkifyIt) => {
    self.normalize(match);
  };
}

// What `match` may skip, for the `re` an instance compiled: the regular
// expressions it built from the unchanged templates, and a quick test that
// any fuzzy link needs to pass. A `re` that was replaced, or whose fuzzy
// regular expressions were, gets no shortcuts.
interface Shortcuts {
  patterns?: RegExp[] | undefined;
  /** How every fuzzy link's host ends: a dot, a TLD and nothing that goes on. */
  ends?: string;
  end?: RegExp;
  /** The source of each pattern compiled so far, by its name in `re`. */
  [name: string]: unknown;
}

// Whether a pattern still matches as the one compile made: the same source
// and flags, with the built-in `exec`, so `compile()` or an `exec` of its own
// turns the shortcut off.
const unchanged = (re: RegExp, source: unknown) =>
  re.source === source && re.flags === "gi" && re.exec === EXEC;
const shortcuts = new WeakMap<object, Shortcuts>();

function compile(self: any) {
  const re = (self.re = reFactory(self.__opts__));
  const tlds = self.__tlds__.slice();
  const skip: Shortcuts = {};
  shortcuts.set(re, skip);
  // Compiling the patterns is most of what a linkifier costs to construct, and
  // few use every one, so each compiles when first read. With an `onCompile`,
  // which can change them, or TLDs that aren't plain words, they compile now,
  // to throw where linkify-it does, and `match` takes no shortcuts.
  const plain = self.onCompile === onCompile && !/[^\w|\x80-\uffff-]/.test(tlds.join("|"));
  const make = (name: string, flags: string, source: () => string) => {
    if (!plain) {
      re[name] = RegExp(source(), flags);
      return;
    }
    const set = (value: unknown) =>
      Reflect.defineProperty(re, name, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    let made: RegExp | undefined;
    const get = () => {
      // A frozen `re` keeps this getter, so it returns the same pattern again.
      skip[name] ??= (made = RegExp(source(), flags)).source;
      set(made);
      return made;
    };
    Reflect.defineProperty(re, name, { get, set, enumerable: true, configurable: true });
  };

  self.onCompile();

  if (!self.__tlds_replaced__) tlds.push(tlds_2ch_src_re);
  tlds.push(re.src_xn);

  re.src_tlds = tlds.join("|");

  const { src_tlds, src_ZPCc } = re;
  const source = (name: string) => {
    const tpl = re[`tpl_${name}`];
    return () => tpl.replace("%TLDS%", src_tlds);
  };
  for (const name of ["email_fuzzy", "link_fuzzy", "link_no_ip_fuzzy"]) {
    make(name, "i", source(name));
    make(`${name}_global`, "ig", source(name));
  }
  const host = source("host_fuzzy_test");
  make("host_fuzzy_test", "i", host);

  // A custom validator can change any earlier schema before we validate it.
  let patterns: RegExp[] | undefined = [];
  const aliases: string[] = [];

  self.__compiled__ = {};

  const schemaError = (name: string, val: unknown) => {
    throw new Error(`(LinkifyIt) Invalid schema "${name}": ${val as string}`);
  };

  Object.keys(self.__schemas__).forEach((name) => {
    const val = self.__schemas__[name];

    // A disabled schema.
    if (val === null) return;

    const compiled: any = { validate: null, link: null };

    self.__compiled__[name] = compiled;

    if (isObject(val)) {
      if (isRegExp(val.validate)) {
        const re = val.validate;
        patterns?.push(re);
        compiled.validate = createValidator(re);
      } else if (isFunction(val.validate)) {
        if (!Object.values(defaultSchemas).includes(val)) patterns = undefined;
        compiled.validate = val.validate;
      } else schemaError(name, val);

      if (isFunction(val.normalize)) {
        // A normalizer may inspect patterns initialized by covered hits.
        patterns = undefined;
        compiled.normalize = val.normalize;
      } else if (!val.normalize) compiled.normalize = createNormalizer();
      else schemaError(name, val);

      return;
    }

    if (isString(val)) {
      aliases.push(name);
      return;
    }

    schemaError(name, val);
  });

  // Aliases, once their targets are compiled. A missing target is skipped
  // silently, so disabling a schema doesn't break its aliases.
  aliases.forEach((alias) => {
    const target = self.__compiled__[self.__schemas__[alias]];
    // Even a covered alias must throw if its target has no validator.
    if (!target?.validate) patterns = undefined;
    if (!target) return;
    self.__compiled__[alias].validate = target.validate;
    self.__compiled__[alias].normalize = target.normalize;
  });

  // The record for links found without a schema.
  self.__compiled__[""] = { validate: null, normalize: createNormalizer() };

  const slist = Object.keys(self.__compiled__).filter(Boolean).map(escapeRE).join("|");
  const schema = () => `(^|(?!_)(?:[><｜]|${src_ZPCc}))(${slist})`;
  make("schema_test", "i", schema);
  make("schema_search", "ig", schema);
  make("schema_at_start", "i", () => `^${schema()}`);
  make("pretest", "i", () => `(${schema()})|(${host()})|@`);

  skip.patterns = patterns;
  if (plain) skip.ends = `\\.(?:${src_tlds})(?![\\w|=]|\\.[a-z\\d])`;
}

/** A link `match` found. */
class Match {
  /** Prefix (protocol) for matched string. */
  declare schema: string;
  /** First position of matched string. */
  declare index: number;
  /** Next position after matched string. */
  declare lastIndex: number;
  /** Matched string. */
  declare raw: string;
  /** Normalized text of matched string. */
  declare text: string;
  /** Normalized url of matched string. */
  declare url: string;

  constructor(text: string, schema: string, index: number, lastIndex: number) {
    const raw = text.slice(index, lastIndex);
    this.schema = schema.toLowerCase();
    this.index = index;
    this.lastIndex = lastIndex;
    this.raw = raw;
    this.text = raw;
    this.url = raw;
  }
}

export type { Match };

interface Candidate {
  schema: string;
  index: number;
  lastIndex: number;
  /** Where to validate from, on a hit not validated yet. */
  pos?: number | undefined;
}

function choose(a: Candidate | undefined, b: Candidate | undefined) {
  if (!a) return b;
  if (!b) return a;
  if (a.index !== b.index) return a.index < b.index ? a : b;
  return a.lastIndex >= b.lastIndex ? a : b;
}

interface LinkifyIt {
  re: { [key: string]: RegExp };
  /**
   * Adds a rule. See the constructor for the definition.
   *
   * @param schema rule name (fixed pattern prefix)
   * @param definition schema definition
   */
  add(schema: string, definition: string): this;
  add(schema: string, definition: FullRule | null): this;
  /** Sets the options for links without a schema. */
  set(options: Options): this;
  /** Whether the text has a link. */
  test(text: string): boolean;
  /** A quick check that can give false positives: `false` means the text has no link. */
  pretest(text: string): boolean;
  /**
   * The length of the link for `schema` that starts at `pos`, or 0.
   *
   * @param text text to scan
   * @param schema rule (schema) name
   * @param pos text offset to check from
   */
  testSchemaAt(text: string, schema: string, pos: number): number;
  /** Every link in the text, or `null` when there's none. */
  match(text: string): Match[] | null;
  /** The link with a schema at the start of the text, or `null`. */
  matchAtStart(text: string): Match | null;
  /**
   * Replaces the TLDs fuzzy links may end in, or adds to them with `keepOld`.
   *
   * @param list list of tlds
   * @param keepOld merge with current list if `true` (`false` by default)
   */
  tlds(list: string | string[], keepOld?: boolean): this;
  /** The default normalizer, for schemas without their own. */
  normalize(match: Match): void;
  /** Called while compiling; override it to change the regular expressions. */
  onCompile(): void;
}

interface LinkifyItConstructor {
  /**
   * Creates a linkifier, with optional schemas added to `http(s)://`, `ftp://`,
   * `mailto:` and `//`, and options for links without a schema. Works without
   * `new` too.
   */
  new (schemas?: SchemaRules | Options, options?: Options): LinkifyIt;
  (schemas?: SchemaRules | Options, options?: Options): LinkifyIt;
  prototype: LinkifyIt;
}

// SAFETY: it returns an instance with and without `new`, and its prototype gets the methods below.
const LinkifyIt = function LinkifyIt(this: any, schemas?: any, options?: any) {
  // Cast, so `instanceof` doesn't narrow `this` to the bare function's `{}`.
  if (!(this instanceof (LinkifyIt as any))) return new (LinkifyIt as any)(schemas, options);

  if (!options) {
    if (isOptionsObj(schemas)) {
      options = schemas;
      schemas = {};
    }
  }

  this.__opts__ = Object.assign({}, defaultOptions, options);
  this.__schemas__ = Object.assign({}, defaultSchemas, schemas);
  this.__compiled__ = {};
  this.__tlds__ = tlds_default;
  this.__tlds_replaced__ = false;
  this.re = {};

  compile(this);
} as unknown as LinkifyItConstructor;

const proto: any = LinkifyIt.prototype;

proto.add = function add(schema: string, definition: unknown) {
  this.__schemas__[schema] = definition;
  compile(this);
  return this;
};

proto.set = function set(options: Options) {
  this.__opts__ = Object.assign(this.__opts__, options);
  return this;
};

proto.test = function test(text: string) {
  if (!text.length) return false;

  let m;
  let re;

  if (this.re.schema_test.test(text)) {
    re = this.re.schema_search;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      if (this.testSchemaAt(text, m[2], re.lastIndex)) return true;
    }
  }

  if (this.__opts__.fuzzyLink && this.__compiled__["http:"]) {
    if (text.search(this.re.host_fuzzy_test) >= 0) {
      if (
        text.match(this.__opts__.fuzzyIP ? this.re.link_fuzzy : this.re.link_no_ip_fuzzy) !== null
      )
        return true;
    }
  }

  if (this.__opts__.fuzzyEmail && this.__compiled__["mailto:"]) {
    // Not skipped without a dot, for cases like 192.168.1.1@gmail.com.
    if (text.indexOf("@") >= 0) {
      if (text.match(this.re.email_fuzzy) !== null) return true;
    }
  }

  return false;
};

proto.pretest = function pretest(text: string) {
  return this.re.pretest.test(text);
};

function testSchemaAt(this: any, text: string, schema: string, pos: number) {
  if (!this.__compiled__[schema.toLowerCase()]) return 0;
  return this.__compiled__[schema.toLowerCase()].validate(text, pos, this);
}
proto.testSchemaAt = testSchemaAt;

// The characters an email name has: `-;:&=+$,".`, letters, digits and `_`.
const NAME = /[-;:&=+$,".\w]/;

/**
 * Where the default fuzzy email pattern can first match: up to 65 characters
 * before the first `@` after a name character, the most a name and the
 * character before it take. -1 when there's no such `@`.
 */
function emailStart(text: string): number {
  for (let at = INDEX_OF.call(text, "@"); at >= 0; at = INDEX_OF.call(text, "@", at + 1))
    if (at && EXEC.call(NAME, text[at - 1]!)) return Math.max(0, at - 65);
  return text.length + 1;
}

/**
 * Where the default fuzzy link pattern can next match: at the space before the
 * next end of a host, or past the text's end when there's none.
 */
function linkStart(text: string, from: number, end: RegExp): number {
  end.lastIndex = from;
  let at = EXEC.call(end, text)?.index ?? text.length + 1;
  // linkify-it takes any character before half a surrogate pair as part of a host.
  while (at > from && (text[at]! > " " || text[at + 1]! >= "\udc00")) at--;
  return at;
}

proto.match = function match(text: string) {
  const result: Match[] = [];
  const type_schemed: Candidate[] = [];
  const type_fuzzy_link: Candidate[] = [];
  const type_fuzzy_email: Candidate[] = [];
  let m;
  let len;
  let re;

  if (!text.length) return null;

  if (this.re.schema_test.test(text)) {
    const r = this.re;
    const defer =
      typeof text === "string" &&
      this.normalize === normalize &&
      this.testSchemaAt === testSchemaAt &&
      r.schema_search?.exec === EXEC &&
      r.email_fuzzy_global?.exec === EXEC &&
      r[this.__opts__.fuzzyIP ? "link_fuzzy_global" : "link_no_ip_fuzzy_global"]?.exec === EXEC &&
      shortcuts.get(r)?.patterns?.every(stateless) &&
      stateless(r.http) &&
      stateless(r.no_http) &&
      stateless(r.mailto);
    re = r.schema_search;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      len = defer ? Infinity : this.testSchemaAt(text, m[2], re.lastIndex);
      if (len)
        type_schemed.push({
          schema: m[2],
          index: m.index + m[1].length,
          lastIndex: m.index + m[0].length + len,
          pos: defer ? re.lastIndex : 0,
        });
    }
  }

  const skip = shortcuts.get(this.re);
  if (this.__opts__.fuzzyLink && this.__compiled__["http:"]) {
    re = this.__opts__.fuzzyIP ? this.re.link_fuzzy_global : this.re.link_no_ip_fuzzy_global;
    re.lastIndex = 0;
    const end =
      typeof text === "string" &&
      unchanged(re, skip?.link_no_ip_fuzzy_global) &&
      skip?.ends &&
      (skip.end ??= RegExp(skip.ends, "ig"));
    for (;;) {
      if (end) re.lastIndex = linkStart(text, re.lastIndex, end);
      if ((m = re.exec(text)) === null) break;
      type_fuzzy_link.push({
        schema: "",
        index: m.index + m[1].length,
        lastIndex: m.index + m[0].length,
      });
    }
  }

  if (this.__opts__.fuzzyEmail && this.__compiled__["mailto:"]) {
    re = this.re.email_fuzzy_global;
    const from =
      skip && typeof text === "string" && unchanged(re, skip.email_fuzzy_global)
        ? emailStart(text)
        : 0;
    re.lastIndex = from;
    while ((m = re.exec(text)) !== null) {
      type_fuzzy_email.push({
        schema: "mailto:",
        index: m.index + m[1].length,
        lastIndex: m.index + m[0].length,
      });
    }
  }

  const indexes = [0, 0, 0];
  let lastIndex = 0;

  for (;;) {
    const candidates = [
      type_schemed[indexes[0]!],
      type_fuzzy_email[indexes[1]!],
      type_fuzzy_link[indexes[2]!],
    ];

    const candidate = choose(choose(candidates[0], candidates[1]), candidates[2]);

    if (!candidate) break;

    if (candidate.pos && candidate.index >= lastIndex) {
      len = this.testSchemaAt(text, candidate.schema, candidate.pos);
      if (len) {
        // Choose again, now that its end is known.
        candidate.lastIndex = candidate.pos + len;
        candidate.pos = 0;
      } else indexes[0]!++;
      continue;
    }

    indexes[candidates.indexOf(candidate)]!++;

    if (candidate.index < lastIndex) continue;

    result.push(new Match(text, candidate.schema, candidate.index, candidate.lastIndex));
    lastIndex = candidate.lastIndex;
  }

  // Once every validator has run, as a normalizer may change the instance.
  for (const match of result) this.__compiled__[match.schema].normalize(match, this);

  if (result.length) return result;

  return null;
};

proto.matchAtStart = function matchAtStart(text: string) {
  if (!text.length) return null;

  const m = this.re.schema_at_start.exec(text);
  if (!m) return null;

  const len = this.testSchemaAt(text, m[2], m[0].length);
  if (!len) return null;

  const match = new Match(text, m[2], m.index + m[1].length, m.index + m[0].length + len);

  this.__compiled__[match.schema].normalize(match, this);
  return match;
};

proto.tlds = function tlds(list: string | string[], keepOld?: boolean) {
  list = Array.isArray(list) ? list : [list];

  if (keepOld)
    this.__tlds__ = this.__tlds__
      .concat(list)
      .sort()
      .filter((el: string, idx: number, arr: string[]) => el !== arr[idx - 1])
      .reverse();
  else {
    this.__tlds__ = list.slice();
    this.__tlds_replaced__ = true;
  }

  compile(this);
  return this;
};

function normalize(match: Match) {
  if (!match.schema) match.url = `http://${match.url}`;

  if (match.schema === "mailto:" && !/^mailto:/i.test(match.url)) {
    match.url = `mailto:${match.url}`;
  }
}
proto.normalize = normalize;

function onCompile() {}
proto.onCompile = onCompile;

export default LinkifyIt;
// What `require("tinylinkify/linkify-it")` returns, as `require("linkify-it")`
// returns the constructor.
export { LinkifyIt as "module.exports" };
