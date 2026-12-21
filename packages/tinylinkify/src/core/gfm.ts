// GFM autolink literals in plain text, found the way remark-gfm finds them:
// micromark-extension-gfm-autolink-literal 2.1.0, as published, reads `www.`, `http(s)://`
// and email literals while it parses, and mdast-util-gfm-autolink-literal
// 2.1.0 then searches the text between the links it found for what it
// missed, `mailto:` and `xmpp:` included. Both steps are here, on the text
// as one run with no other markdown in it. Characters are UTF-16 code units,
// as micromark reads them.

export interface Link {
  /** `""` for a `www.` link, `http:` or `https:`, `mailto:` for an email, or `xmpp:`. */
  schema: string;
  /** Where the link starts in the text. */
  index: number;
  /** Where it ends. */
  lastIndex: number;
  /** The link as written. */
  text: string;
  /** Where it points: `http://` before `www.`, `mailto:` before an email. */
  url: string;
}

const PUNCTUATION = /[\p{P}\p{S}]/u;
const WHITESPACE = /\s/;

// micromark's character classes, for a code unit, with -1 for no character.
const alpha = (c: number) => (c | 32) >= 97 && (c | 32) <= 122;
const alnum = (c: number) => alpha(c) || (c >= 48 && c <= 57);
const atext = (c: number) => alnum(c) || c === 43 || c === 45 || c === 46 || c === 95;
const whitespace = (c: number) =>
  c < 128 ? c === 32 || (c >= 9 && c <= 13) : WHITESPACE.test(String.fromCharCode(c));
const punctuation = (c: number) =>
  c < 128 ? c > 32 && c < 127 && !alnum(c) : PUNCTUATION.test(String.fromCharCode(c));
const end = (c: number) => c < 0 || whitespace(c);

// Trailing punctuation, which leaves a link when nothing but an end follows.
// `&` is one too when it starts a character reference, and `]` when an end,
// `(` or `[` follows it.
const TRAIL = new Set([33, 34, 39, 41, 42, 44, 46, 58, 59, 63, 95, 126]);
// What a path checks for a trail at: those, `&`, `<` and `]`.
const PATH_TRAIL = new Set([...TRAIL, 38, 60, 93]);
// What may come before a `www.` link in micromark: start of text, space, or `(*_[]~`.
const WWW_PREV = new Set([-1, 9, 10, 13, 32, 40, 42, 91, 93, 95, 126]);

// The text being read. Nothing here calls out, so one at a time is enough.
let text = "";
let n = 0;
const at = (i: number) => (i >= 0 && i < n ? text.charCodeAt(i) : -1);

// Where the last trail that wasn't one stopped: a trail checked from before
// it, in the same domain or path, stops there too.
let failed = -1;
// Starts before this underscore share an invalid final domain label.
let rejectedDomain = -1;

/** Whether the punctuation at `i`, and what follows, is a trail before an end. */
function trail(i: number): boolean {
  if (i < failed) return false;
  for (;;) {
    const c = at(i);
    if (TRAIL.has(c)) i++;
    else if (c === 38) {
      if (!alpha(at(++i))) break;
      while (alpha(at(i))) i++;
      if (at(i) !== 59) break;
      i++;
    } else if (c === 93) {
      const d = at(++i);
      if (d === 40 || d === 91 || end(d)) return true;
    } else if (c === 60 || end(c)) return true;
    else break;
  }
  failed = i;
  return false;
}

/**
 * A domain from `i`: where it ends, or -1. The last two labels can't have an
 * underscore, and it needs one character.
 */
function domain(i: number): number {
  if (i < rejectedDomain) return -1;
  let last = -1;
  let before = -1;
  let seen = false;
  failed = -1;
  for (;;) {
    const c = at(i);
    if (c === 46 || c === 95) {
      if (trail(i)) break;
      if (c === 95) last = i;
      else [before, last] = [last, -1];
    } else if (end(c) || (c !== 45 && punctuation(c))) break;
    else seen = true;
    i++;
  }
  rejectedDomain = Math.max(before, last) + 1;
  return before >= 0 || last >= 0 || !seen ? -1 : i;
}

/** A path from `i`, to its end. A closing parenthesis stays while it closes one opened in it. */
function path(i: number): number {
  let open = 0;
  let closed = 0;
  failed = -1;
  for (;;) {
    const c = at(i);
    if (c === 40) open++;
    else if (c === 41 && closed < open) closed++;
    else if (PATH_TRAIL.has(c)) {
      if (trail(i)) return i;
      if (c === 41) closed++;
    } else if (end(c)) return i;
    i++;
  }
}

/** An `http://` or `https://` link at `i`: its schema and end, or undefined. */
function protocol(i: number): [string, number] | undefined {
  let j = i;
  while (alpha(at(j)) && j - i < 5) j++;
  const scheme = text.slice(i, j).toLowerCase();
  if (
    (scheme !== "http" && scheme !== "https") ||
    at(j) !== 58 ||
    at(j + 1) !== 47 ||
    at(j + 2) !== 47
  )
    return;
  const c = at((j += 3));
  const host = c < 32 || c === 127 || whitespace(c) || punctuation(c) ? -1 : domain(j);
  return host < 0 ? undefined : [`${scheme}:`, path(host)];
}

const WWW = /www\./gi;

// mdast-util-gfm-autolink-literal's searches, in its order.
const URL = /(?<![\da-z])(https?:\/\/|www(?=\.))([\w-]*\.[\w\-.]*)/gi;
// Without `www.` links: a `www` match it would turn down anyway, after
// reading the rest of its host.
const HTTP = /(?<![\da-z])(https?:\/\/)([\w-]*\.[\w\-.]*)/gi;
const XMPP =
  /(?<![\w+\-.@])xmpp:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)(\/(?:[\w\-/]|\.(?=[\dA-Za-z]))*)?/g;
const MAILTO = /(?<![\w+\-.@])mailto:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g;
const EMAIL = /(?<![\w+\-.]|(?:^|[^\d@A-Za-z])(?:mailto|xmpp):)([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g;
const SEARCHES = [URL, XMPP, MAILTO, EMAIL];

const badLabel = (label = "") => !!label && (label.includes("_") || !/[\dA-Za-z]/.test(label));

/** Keep punctuation through the last closing parenthesis that belongs to the URL. */
function urlEnd(run: string, start: number, end: number): number {
  let cut = end;
  let hasClose = false;
  while (cut > start && "!\"&'),.:;<>?]}".includes(run[cut - 1]!)) {
    if (run[--cut] === ")") hasClose = true;
  }
  if (!hasClose) return cut;
  let balance = 0;
  for (let i = start; i < cut; i++) {
    if (run[i] === "(") balance++;
    else if (run[i] === ")") balance--;
  }
  for (let i = cut; balance > 0 && i < end; i++) {
    if (run[i] === ")") {
      cut = i + 1;
      balance--;
    }
  }
  return cut;
}

/**
 * Every GFM autolink literal in `value`, in order. `www` and `email` set
 * whether `www.` links and emails without `mailto:` count. With `first`, it
 * stops at the first link it finds, which says whether there is one.
 */
export function find(value: string, www = true, email = true, first = false): Link[] {
  text = value;
  n = value.length;
  rejectedDomain = -1;
  const links: Link[] = [];
  const add = (schema: string, index: number, lastIndex: number, prefix = "") => {
    const raw = value.slice(index, lastIndex);
    links.push({ schema, index, lastIndex, text: raw, url: prefix + raw });
  };
  // What each kind of link needs somewhere in the text, so text without it
  // isn't searched for that kind.
  const hasAddress = value.includes("@") && /[\w+.-]@/.test(value);
  const hasScheme = value.includes("://");
  WWW.lastIndex = 0;
  const hasWww = www && WWW.test(value);
  email &&= hasAddress;

  // micromark's step, jumping between candidate positions: an email before `@`,
  // `http(s)://` before `://`, or `www.` after whitespace or `(*_[]~`.
  let emailAt = -1;
  const nextEmail = (from: number): number => {
    for (let k = value.indexOf("@", from); k >= 0; k = value.indexOf("@", k + 1)) {
      let s = k;
      while (s > from && atext(at(s - 1))) s--;
      if (s < k && !atext(at(s - 1)) && at(s - 1) !== 47) {
        emailAt = k;
        return s;
      }
    }
    return n;
  };
  const nextScheme = (from: number): number => {
    for (let k = value.indexOf("://", from + 4); k >= 0; k = value.indexOf("://", k + 3)) {
      const s = (at(k - 1) | 32) === 115 ? k - 5 : k - 4;
      if (s >= from && (at(s) | 32) === 104 && !alpha(at(s - 1))) return s;
    }
    return n;
  };
  const nextWww = (from: number): number => {
    WWW.lastIndex = from;
    for (let m; (m = WWW.exec(value));) {
      if (m.index + 4 >= n) break;
      if (WWW_PREV.has(at(m.index - 1))) return m.index;
    }
    return n;
  };

  let emailPos = email ? nextEmail(0) : n;
  let schemePos = hasScheme ? nextScheme(0) : n;
  let wwwPos = hasWww ? nextWww(0) : n;
  for (;;) {
    const i = Math.min(emailPos, schemePos, wwwPos);
    if (i >= n) break;
    let stop = -1;
    if (emailPos === i) {
      let j = emailAt;
      let data = false;
      let dot = false;
      for (let d = at(++j); ; d = at(++j)) {
        if (d === 46 && alnum(at(j + 1))) dot = true;
        else if (d === 45 || d === 95 || alnum(d)) data = true;
        else break;
      }
      if (data && dot && alpha(at(j - 1))) add("mailto:", i, (stop = j), "mailto:");
    }
    if (stop < 0 && schemePos === i) {
      const found = protocol(i);
      if (found) add(found[0], i, (stop = found[1]));
    }
    if (stop < 0 && wwwPos === i) {
      const host = domain(i);
      if (host >= 0) add("", i, (stop = path(host)), "http://");
    }
    if (first && stop >= 0) break;
    if (stop >= 0) {
      if (emailPos < stop) emailPos = nextEmail(stop);
      if (schemePos < stop) schemePos = nextScheme(stop);
      if (wwwPos < stop) wwwPos = nextWww(stop);
    } else {
      if (emailPos === i) emailPos = nextEmail(emailAt + 1);
      if (schemePos === i) schemePos = nextScheme(i + 1);
      if (wwwPos === i) wwwPos = nextWww(i + 1);
    }
  }

  text = "";
  if (first && links.length) return links;

  // mdast-util-gfm-autolink-literal's search, of the text between links:
  // URLs, then xmpp:, mailto: and emails, each through the text the one
  // before left. A match it turns down, it searches again from the next
  // character.
  const needs = [
    hasScheme || hasWww,
    hasAddress && value.includes("xmpp:"),
    hasAddress && value.includes("mailto:"),
    email,
  ];
  const needles = ["://", "xmpp:", "mailto:", "@"];
  for (let s = 0; s < 4; s++) {
    const search = s ? SEARCHES[s]! : www ? URL : HTTP;
    if (!needs[s]) continue;
    // Existing links are in order. Matches appended during this pass only
    // delimit gaps for the next search.
    const count = links.length;
    const needle = needles[s]!;
    let nextNeedle = !s && !hasScheme ? n : -1;
    let nextWwwGap = !s && hasWww ? -1 : n;
    for (let gap = 0; gap <= count; gap++) {
      const start = gap ? links[gap - 1]!.lastIndex : 0;
      const stop = gap < count ? links[gap]!.index : n;
      if (start === stop) continue;
      if (nextNeedle < start) {
        const k = value.indexOf(needle, start);
        nextNeedle = k < 0 ? n : k;
      }
      if (nextWwwGap < start) {
        WWW.lastIndex = start;
        const m = WWW.exec(value);
        nextWwwGap = m ? m.index : n;
      }
      if (nextNeedle >= n && nextWwwGap >= n) break;
      if (nextNeedle >= stop && nextWwwGap >= stop) continue;
      const run = value.slice(start, stop);
      search.lastIndex = 0;
      for (let m; (m = search.exec(run));) {
        const index = start + m.index;
        const [whole, a = "", b = "", rest] = m;
        let retry = m.index + 1;
        let ok = !/[\d\-_]$/.test(b);
        if (!s) {
          const c = run.charCodeAt(m.index - 1);
          let host = b;
          let scheme = a;
          let prefix = "";
          if (/^w/i.test(scheme)) {
            host = scheme + host;
            scheme = "";
            prefix = "http://";
          }
          const labels = host.split(".");
          ok =
            (!m.index || whitespace(c) || punctuation(c)) &&
            !punctuation(host.charCodeAt(0)) &&
            labels.length > 1 &&
            !badLabel(labels.at(-1)) &&
            !badLabel(labels.at(-2));
          if (!ok) {
            // Candidates before the last underscore share invalid final labels.
            // Leave punctuation after the host available for later valid URLs.
            const tail = labels.slice(-2).join(".");
            if (tail.includes("_")) retry = m.index + whole.lastIndexOf("_") + 1;
            else if (badLabel(labels.at(-1)) || badLabel(labels.at(-2)))
              retry = m.index + whole.length;
          }
          if (ok) {
            let end = search.lastIndex;
            while (end < run.length && !"\t\n\r ".includes(run[end]!)) end++;
            search.lastIndex = end;
            add(
              scheme.slice(0, -2).toLowerCase(),
              index,
              start + urlEnd(run, m.index, end),
              prefix,
            );
          }
        } else if (search === XMPP) {
          ok &&= !(rest && (!/[A-Za-z]$/.test(rest) || run[m.index + whole.length] === "@"));
          if (ok) add("xmpp:", index, index + whole.length);
        } else if (search === MAILTO) {
          if (ok) add("mailto:", index, index + whole.length);
        } else if (ok) add("mailto:", index, index + whole.length, "mailto:");
        if (!ok) search.lastIndex = retry;
        else if (first) return links;
      }
    }
    if (links.length > count) links.sort((a, b) => a.index - b.index);
  }
  return links;
}

/** The `http://` or `https://` link at the start of `value`, if there's one. */
export function findAtStart(value: string): Link | undefined {
  text = value;
  n = value.length;
  rejectedDomain = -1;
  const found = (at(0) | 32) === 104 && protocol(0);
  text = "";
  if (!found) return;
  const raw = value.slice(0, found[1]);
  return { schema: found[0], index: 0, lastIndex: found[1], text: raw, url: raw };
}
