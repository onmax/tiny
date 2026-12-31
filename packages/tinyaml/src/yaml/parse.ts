// The `yaml` package's `parse` on the shared parser: values resolve through
// yaml's schemas and tag objects, and errors are YAMLParseErrors with yaml's
// codes.
import * as E from "../core/codes.ts";
import {
  at,
  countLines,
  define,
  MERGE_TAG,
  original,
  parse as parseDocs,
  where,
  type Engine,
  type Mark,
} from "../core/parse.ts";
import { prettify, YAMLParseError, YAMLWarning, type ErrorCode, type YAMLError } from "./errors.ts";
import { MESSAGES } from "./messages.ts";
import { stringifyKey } from "./stringify.ts";
import {
  Collection,
  known,
  MERGE,
  omap,
  Scalar,
  schemaOf,
  schemas,
  toNode,
  written,
  Y,
  type CustomTags,
  type Tag,
  type Tags,
  type Written,
} from "./tags.ts";

export type Reviver = (this: unknown, key: unknown, value: unknown) => unknown;
type Pos = Pick<Mark, "buffer" | "position">;
type Span = [number, number];

export interface ParseOptions {
  /** "core" (default), "json", "failsafe" or "yaml-1.1". */
  schema?: string;
  /** Extra tags, or a function rewriting the schema's tag list. */
  customTags?: CustomTags;
  /** Warn about plain scalars this schema, or these tags, would read as another type. */
  compat?: string | Tags | null;
  /** Merge `<<` keys. Default false, true for YAML 1.1. */
  merge?: boolean;
  /** Resolve !!binary, !!omap, !!pairs, !!set and !!timestamp with the core schema. Default true. */
  resolveKnownTags?: boolean;
  /**
   * Reject duplicate keys. Default true. A function tells whether two keys
   * are the same; yaml passes it its key nodes, tinyaml `{ value }` with each
   * key's parsed value.
   */
  uniqueKeys?: boolean | ((a: { value: unknown }, b: { value: unknown }) => boolean);
  intAsBigInt?: boolean;
  /** Cap on alias expansion, as yaml counts it; -1 for none. Default 100. */
  maxAliasCount?: number;
  /** Add positions and an excerpt of the source to error messages. Default true. */
  prettyErrors?: boolean;
  /** "silent" and "error" don't emit warnings. Default "warn". */
  logLevel?: "silent" | "error" | "warn" | "debug";
  /** YAML version of documents without a %YAML directive. Default "1.2". */
  version?: "1.1" | "1.2" | "next";
  /** Used over the reviver argument when set. */
  reviver?: Reviver;
  /** Called with each anchored value and how many times it's used, before the reviver runs. */
  onAnchor?: (value: unknown, count: number) => void;
  /** Told where each line starts, such as yaml's LineCounter. */
  lineCounter?: { addNewLine: (offset: number) => unknown };
  /** Other yaml options are accepted and ignored. */
  [option: string]: unknown;
}

let warnings: YAMLWarning[] = [];
let source = "";
// What counts the line breaks in `source` before an offset, unless errors
// aren't to be pretty.
let pretty: ((at: number) => number) | false = false;
let keyWarned: string | false = false;
// Why to throw from the alias count, once the aliases read so far, or the
// first `upTo` of them, are counted.
let excess: ((upTo?: number) => string | undefined) | undefined;
const counted = (upTo?: number) => {
  const why = excess?.(upTo);
  if (why) throw new ReferenceError(why);
};
// Each anchored value, how many times it's used, its collection's depth
// while it's open, and where it was read.
type Use = [value: unknown, count: number, depth: number, at: number];
let anchored: Use[] = [];
// Errors yaml throws as it converts the document, after any it finds as it
// reads it: each with where it was read, how many aliases were read before
// it, and the mapping it merges into.
type Later = [error: Error, at: number, aliases: number, map?: object];
let later: Later[] = [];
// How many documents yaml has seen start, where the second one starts, in
// the parser's copy of the input, and whether directives start it, and how
// many warnings came before the first one ended. Unlike
// the shared parser, yaml counts an empty one for each `...` with no
// document open. -Infinity where it reports no second document: when it's
// to be silent, or once it has.
let opened = 0;
let second: Pos & { directives?: boolean } = { buffer: "", position: 0 };
let kept = 0;
const STR = `${Y}str`;
// The engine's tag after a plain scalar that a tag would read only as a key.
const KEY = "key";
// The keys of each mapping's `written` pairs, but merges, by the name each is
// stored under.
const keysOf = new WeakMap<object, Map<string, Set<unknown>>>();

// A YAMLParseError, or a YAMLWarning added to the warnings, pointed at
// `mark`, or at the span from there to `end` in the same copy of the input,
// which holds no line break or byte order mark the parser dropped.
function report(
  warning: boolean | undefined,
  code: ErrorCode,
  message: string,
  mark?: Pos,
  end?: number,
): YAMLError {
  const error = new (warning ? YAMLWarning : YAMLParseError)([0, 0], code, message);
  if (mark) {
    let from = original(source, mark);
    let to = from + 1;
    if (end !== undefined) {
      to = original(source, { buffer: mark.buffer, position: end });
      from = to - end + mark.position;
    }
    error.pos = [from, to];
    if (pretty) prettify(source, error, pretty);
  }
  if (warning) warnings.push(error);
  return error;
}

// yaml's error for a second document, which points at its first
// character, without the warnings from there on.
function multiple(): YAMLError {
  warnings.length = kept;
  opened = -Infinity;
  return report(
    false,
    "MULTIPLE_DOCS",
    "Source contains multiple documents; please use YAML.parseAllDocuments()",
    second,
    second.position + 1,
  );
}

// yaml reads a lone carriage return as text, where it may hide or extend a
// document, so with one tinyaml reads on through every document.
const LONE = /\r(?!\n)/;

// `reason` is yaml's code and message, from the table.
function toError(reason: string, mark: Mark, code: number): Error {
  if (code === E.ALIAS_UNKNOWN) return new ReferenceError(reason);
  const space = reason.indexOf(" ");
  // `@` and `` ` `` are reserved, so a plain scalar starting with them has
  // its own code.
  const name =
    code === E.UNEXPECTED_CHAR && /"[@`]"$/.test(reason)
      ? "BAD_SCALAR_START"
      : (reason.slice(0, space) as ErrorCode);
  return report(false, name, reason.slice(space + 1), mark);
}

// yaml warns about an anchor or alias name ending in `:` at the colon, which
// the parser has just read.
function colon(kind: string, { buffer, position }: Pos): void {
  report(true, "BAD_ALIAS", `${kind} ending in : is ambiguous`, { buffer, position: position - 1 });
}

// A warning or an error raised from inside the engine: on the tag at `span`,
// else where the parser is now.
function here(code: ErrorCode, message: string, warning?: boolean, span?: Span): void {
  const mark = where();
  const at = span && { buffer: mark!.buffer, position: span[0] };
  const error = report(warning, code, message, at ?? mark, span?.[1]);
  if (!warning) throw error;
}

// Where the plain scalar `text` the parser has just read is: it ends before
// any white space the parser has passed. An empty one is where the parser is,
// and an empty document's, read after the parser is done, nowhere.
function plain(text: string): Span | undefined {
  const mark = where();
  if (!mark) return undefined;
  const { buffer, position } = mark;
  let end = position;
  while (text && (buffer[end - 1] === " " || buffer[end - 1] === "\t")) end--;
  return [end - text.length, end];
}

// How yaml writes a tag in its messages.
const short = (tag: string) =>
  tag.startsWith(Y) ? `!!${tag.slice(Y.length)}` : tag[0] === "!" ? tag : `!<${tag}>`;

// yaml's guard against alias expansion, which it runs as it converts the
// document, in order: each alias adds one to its anchor's count and weighs
// that count times the anchor's weight, taken at its first alias that finds
// one. A node weighs 1 with a scalar or a pair in it, an alias in it its
// anchor's weight then, and a collection the most of what it holds. No alias
// may weigh more than `max`. A node's weight depends on what follows the
// alias, so the parser records the anchors and aliases, and `check` replays
// them once they're read.
interface Anchor {
  seen: number;
  minimum?: number;
  stable?: boolean;
  waiting?: Set<Anchor>;
  mapping: object | undefined;
  count: number;
  weight: number;
  // A scalar or pair in the node, outside its aliases and anchored collections.
  leaf: boolean;
  // The anchors of the aliases, with where each was read, and the anchored
  // collections, right in it.
  aliases: Read[];
  kids: Anchor[];
  parent: Anchor | undefined;
  // Its collection's depth while it's open, then -1.
  depth: number;
  at: number;
}
type Read = [anchor: Anchor, at: number];

// `check` with `closed` stops at an alias to a collection that's still open,
// whose weight isn't known yet. Also returns how many aliases are read, and a
// function that forgets those read after `from`, where a collection a tag
// discards starts.
function aliasCounter(
  max: number,
): [
  Engine["anchor"],
  (upTo?: number, closed?: boolean) => string | undefined,
  () => number,
  (from: number) => void,
] {
  const anchors = new Map<string, Anchor>();
  const nodes = new Set<unknown>();
  const read: Read[] = [];
  const excessive = "Excessive alias count indicates a resource exhaustion attack";
  let seen = 0;
  let exceeded = false;
  let done = 0;
  let why: string | undefined;
  let open: Anchor | undefined;
  const hasLeaf = (value: unknown): boolean =>
    !value || typeof value !== "object" || (!nodes.has(value) && leafIn(value));
  const leafIn = (value: object): boolean =>
    Array.isArray(value)
      ? value.some(hasLeaf)
      : Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length > 0;
  // An alias may be read before its open mapping gets its first key.
  // Keep the mapping live through indirect aliases until it has a pair.
  const minimum = (a: Anchor, owner: Anchor) => {
    if (!a.minimum && a.mapping) {
      if (Object.keys(a.mapping).length) a.minimum = 1;
      else if (a.depth >= 0 || !owner.mapping) owner.mapping = a.mapping;
    }
    return a.minimum ?? 0;
  };
  // Cache even recursive zeroes. A zero needs another look only when a
  // dependency first acquires positive weight.
  let weighing: Anchor;
  const weight = (a: Anchor) => {
    if (!a.weight) (a.waiting ??= new Set()).add(weighing);
    return a.count * a.weight;
  };
  const weigh = (anchor: Anchor, lower?: Anchor): number =>
    anchor.aliases.reduce(
      (most, [a]) => Math.max(most, lower ? minimum(a, lower) : weight(a)),
      anchor.kids.reduce((most, a) => Math.max(most, weigh(a, lower)), +anchor.leaf),
    );
  const check = (upTo = read.length, closed?: boolean) => {
    while (!why && done < upTo) {
      const [anchor] = read[done]!;
      if (closed && anchor.depth >= 0) break;
      done++;
      if (!max) why = "Alias resolution is disabled";
      else {
        if (!anchor.stable) {
          weighing = anchor;
          anchor.weight = weigh(anchor);
          if (anchor.weight && anchor.waiting) {
            for (const other of anchor.waiting) if (!other.weight) other.stable = false;
            anchor.waiting.clear();
          }
          anchor.stable = true;
        }
        if (++anchor.count * anchor.weight > max) why = excessive;
      }
    }
    // A recursive alias can stall ordered checks until the document ends.
    // Even an open mapping with a pair weighs at least one, so its direct
    // references alone can prove the limit before we copy another merge.
    // The final ordered check still decides which error to report.
    if (closed) {
      while (!exceeded && seen < upTo) {
        const [a] = read[seen++]!;
        // A sequence can contain only aliases. Use the minimum weights
        // established by earlier reads without advancing the ordered check.
        if (a.depth < 0) a.minimum ??= weigh(a, a);
        if (++a.seen > max && minimum(a, a)) exceeded = true;
      }
      if (exceeded) return excessive;
    }
    return done > upTo ? undefined : why;
  };
  return [
    max < 0
      ? undefined
      : (name, depth, value, starts) => {
          if (starts === undefined) {
            const r: Read = [anchors.get(name)!, at()];
            read.push(r);
            open?.aliases.push(r);
          } else if (!starts && open?.depth === depth + 1) {
            open.leaf = leafIn(value as object);
            open.depth = -1;
            open = open.parent;
          } else {
            // SAFETY: starts marks a collection, so a non-array value is a mapping.
            const mapping = starts && !Array.isArray(value) ? (value as object) : undefined;
            const anchor: Anchor = {
              seen: 1,
              mapping,
              count: 1,
              weight: 0,
              leaf: !starts,
              aliases: [],
              kids: [],
              parent: open,
              depth: starts ? depth : -1,
              at: at(),
            };
            anchors.set(name, anchor);
            if (starts) {
              open?.kids.push(anchor);
              nodes.add(value);
              open = anchor;
            }
          }
        },
    check,
    () => read.length,
    (from) => {
      while (read.length > done && read.at(-1)![1] > from) read.pop();
      if (open) {
        const { aliases, kids } = open;
        while (aliases.length && aliases.at(-1)![1] > from) aliases.pop();
        while (kids.length && kids.at(-1)!.at > from) kids.pop();
      }
    },
  ];
}

// The pairs yaml merges from `map`, which it converts to a JS Map: by key as
// written, a later one taking an earlier one's value, and a merge adding the
// keys not there yet.
function entries(
  map: object,
  mergeable: (source: unknown) => boolean,
  select: (sources: unknown[]) => unknown[],
  seen = new Set<object>(),
): Iterable<[unknown, unknown]> {
  const pairs = written.get(map);
  if (!pairs) return Object.entries(map);
  seen.add(map);
  const out = new Map<unknown, unknown>();
  for (const [key, value] of pairs)
    if (key !== MERGE) out.set(key, value);
    else
      for (const source of Array.isArray(value) ? select(value) : [value])
        if (mergeable(source) && !seen.has(source))
          for (const [k, v] of entries(source, mergeable, select, seen))
            if (!out.has(k)) out.set(k, v);
  return out;
}

// yaml merges a mapping by converting it to JS again, so what's in it is
// copied, except for aliases and scalars, and each anchor in it names the
// copy from then on. A node anchored after the mapping opened and before it
// closed is in it; one anchored outside it is an alias. `note` hears of each
// alias in it, and of each anchored node it copies, and `reject` of each
// source that isn't a mapping, which then merges nothing.
function merger(
  note: (value: object, copy?: object) => void,
  reject: () => void,
): [
  NonNullable<Engine["anchor"]>,
  NonNullable<Engine["merge"]>,
  WeakSet<object>,
  (sources: unknown[]) => unknown[],
  (source: unknown) => boolean,
] {
  // When each anchored node opened and closed, and its anchor, which names
  // the node's latest copy.
  const nodes = new WeakMap<object, [number, number, { name: string; value: unknown }?]>();
  const scalars = new WeakSet<object>();
  // yaml's !!omap is a sequence.
  const mergeable = (source: unknown): source is object =>
    !!source &&
    typeof source === "object" &&
    !Array.isArray(source) &&
    !scalars.has(source) &&
    !(source instanceof Map);
  // Keep one invalid source for the deferred error and omit empty maps.
  // An open mapping can still gain keys, and an open list can grow.
  const lists = new WeakMap<unknown[], [number, unknown[]]>();
  const select = (sources: unknown[]) => {
    const cached = lists.get(sources);
    if (cached && cached[0] === sources.length) return cached[1];
    let invalid = false;
    const work = sources.filter((source) => {
      if (!mergeable(source)) return !invalid && (invalid = true);
      if (nodes.get(source)?.[1] === Infinity || written.has(source)) return true;
      return Object.keys(source).length > 0;
    });
    lists.set(sources, [sources.length, work]);
    return work;
  };
  let clock = 0;
  return [
    (name, _, value, starts) => {
      if (value && typeof value === "object")
        nodes.set(
          value,
          starts ? [clock++, Infinity] : [nodes.get(value)?.[0] ?? clock, clock++, { name, value }],
        );
    },
    (source, anchors) => {
      if (!mergeable(source)) {
        reject();
        return {};
      }
      const [from, to] = nodes.get(source) ?? [];
      if (from === undefined && !written.has(source)) return source;
      const copies = new Map<object, any>();
      const copy = (value: unknown): unknown => {
        if (from === undefined || !value || typeof value !== "object" || scalars.has(value))
          return value;
        const [, at, anchor] = nodes.get(value) ?? [];
        // An alias, or what's copied already.
        let out = anchor && !(at! > from && at! < to!) ? anchor.value : copies.get(value);
        if (out) {
          note(out);
          return out;
        }
        const set = value instanceof Set;
        const map = value instanceof Map;
        out = Array.isArray(value)
          ? []
          : set
            ? new Set()
            : map
              ? new Map()
              : Object.getPrototypeOf(value) === Object.prototype && {};
        if (!out) return value;
        copies.set(value, out);
        const span: [number, number, typeof anchor] = [clock++, Infinity, anchor];
        // The anchor names the copy before what's in it is copied, which may
        // hold aliases to it.
        if (anchor) {
          if (anchors.get(anchor.name) === anchor.value) anchors.set(anchor.name, out);
          note(anchor.value as object, out);
          anchor.value = out;
          nodes.set(out, span);
        }
        if (set) for (const v of value) out.add(copy(v));
        else if (map) for (const [k, v] of value) out.set(copy(k), copy(v));
        else for (const [k, v] of Object.entries(value)) define(out, k, copy(v));
        span[1] = clock++;
        return out;
      };
      // Where keys share a name, as 1 and "1" do, the first one wins.
      const out = {};
      for (const [k, v] of entries(source, mergeable, select)) {
        const value = copy(v);
        if (!Object.hasOwn(out, String(k))) define(out, String(k), value);
      }
      return out;
    },
    scalars,
    select,
    mergeable,
  ];
}

function engine(options: ParseOptions, version: unknown, raw: ParseOptions): Engine {
  const [tags, compat, resolveKnownTags] = schemaOf(options, version);
  const fastCore = !compat && tags === schemas.core;
  const knownTags = resolveKnownTags ? known : [];
  const max = options.maxAliasCount;
  const limit = typeof max === "number" ? max : 100;
  // Each anchored value and how many times it's used, for onAnchor, by the
  // anchor's name and by the value. yaml counts uses only with a limit on
  // them, and starts again for each anchored node a merge copies.
  const uses: Use[] = [];
  const named = new Map<string, Use>();
  const used = new Map<unknown, Use>();
  // Each use counted, with where it was read.
  const counts: [Use, number][] = [];
  const use = (u: Use | undefined) => {
    if (u && limit >= 0) {
      u[1]++;
      counts.push([u, at()]);
    }
  };
  // Whether a mapping has `written` pairs yet, and the last one that merges.
  let specials = false;
  let merging: object | undefined;
  // A mapping's `written` pairs, which start as its entries so far.
  const pairsOf = (map: object): Written[] => {
    let pairs = written.get(map);
    if (!pairs) {
      specials = true;
      written.set(map, (pairs = Object.entries(map).map(([k, v]): Written => [k, v, k])));
      keysOf.set(map, new Map(pairs.map(([k]) => [k as string, new Set([k])])));
    }
    return pairs;
  };
  // Whether the pair being stored has no value at all, which yaml's node
  // holds as null.
  let bare = false;
  // The anchors of a plain scalar a tag may still read as a key.
  let keyAnchors: string[] = [];
  // Where each `<<` that merges as a key ended, but was read as a value.
  const merges: number[] = [];
  const [count, check, reads, drop] = aliasCounter(limit);
  // Only an unresolved custom collection tag can still discard aliases.
  // Keep the span identity across nested tags and scalar fallbacks.
  const pendingTags = new Set<Span>();
  const custom = tags.filter(
    (t) => t.collection && t.tag !== Y + t.collection && !known.includes(t),
  );
  const unmergeable = () =>
    later.push([new Error(MESSAGES[E.MERGE_SOURCE]), at(), reads(), merging]);
  let exceeded = false;
  let committed = 0;
  const [track, merge, scalars, select, mergeable] = merger((value, copy) => {
    const u = used.get(value);
    if (!copy) use(u);
    else if (u) used.set(copy, Object.assign(u, [copy, 1]));
  }, unmergeable);
  // A custom tag can discard the aliases it contains. Delay expensive
  // copies until its resolver requests JSON or keeps a valid collection.
  const deferred: [number, () => void][] = [];
  const materialize = () => {
    for (const [, copy] of deferred.splice(0)) copy();
  };
  // yaml reports a tag's error on the tag, or on a plain scalar without one.
  const resolve = (type: Tag, input: unknown, span?: Span): unknown => {
    const onError = (message: string) =>
      here("TAG_RESOLVE_FAILED", message, false, span ?? plain(input as string));
    let value: unknown;
    try {
      value = type.resolve ? type.resolve(input, onError, options) : input;
    } catch (error) {
      if (error instanceof YAMLParseError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (!type.collection) onError(message);
      // yaml reads an empty node with the tag where the collection was, and
      // reports the error at the collection.
      self.explicit(null, type.tag, "fallback", undefined, span);
      const { buffer } = where()!;
      const at = span![1] + /^(?:\s|#.*|&\S*)*/.exec(buffer.slice(span![1]))![0].length;
      throw report(false, "RESOURCE_EXHAUSTION", message, { buffer, position: at });
    }
    // A collection tag may return the node it was given, or nothing for it.
    if (type.collection) value ??= input;
    const node = value instanceof Scalar || value instanceof Collection;
    if (type.collection && !known.includes(type) && deferred.length) {
      if (!node) {
        while (deferred.length && deferred.at(-1)![0] > span![0]) deferred.pop();
      } else if (!pendingTags.size) {
        exceeded ||= !!check(undefined, true);
        if (exceeded) deferred.length = 0;
        else materialize();
      }
    }
    if (value instanceof Collection) value = value.raw();
    else if (value instanceof Scalar) value = value.toJSON();
    if (value === MERGE) {
      self.tag = MERGE_TAG;
      if (span) merges.push(at());
      return "<<";
    }
    // yaml's own collection tags give nodes. Another value is a scalar, and
    // what the collection held is gone before yaml converts it: its anchors,
    // aliases and merges count for nothing.
    const kept = node || known.includes(type);
    if (type.collection && !kept) {
      const from = span![0];
      const container = input instanceof Collection ? input.raw() : input;
      for (let i = uses.length; i-- && uses[i]![3] > from;)
        if (uses[i]![0] !== container) uses.splice(i, 1);
      while (counts.length && counts.at(-1)![1] > from) counts.pop()![0][1]--;
      drop(from);
      while (later.length && later.at(-1)![1] > from) later.pop();
    }
    // yaml's !!omap reads its mappings' pairs without merging them.
    if (type === omap) {
      const items = (input as Collection).toJSON() as unknown[];
      later = later.filter((l) => !items.includes(l[3]));
    }
    if (value && typeof value === "object" && !(type.collection && kept)) scalars.add(value);
    return value;
  };
  // Warns when the compat schema reads the plain scalar `text` with another
  // tag than `type`, and returns where the warning went, or -1.
  const differs = (type: Tag | undefined, text: string, span?: Span): number => {
    const a = type?.tag ?? STR;
    const b = compat!.find((t) => t.default && t.test?.test(text))?.tag ?? STR;
    if (a === b) return -1;
    here(
      "TAG_RESOLVE_FAILED",
      `Value may be parsed as either ${short(a)} or ${short(b)}`,
      true,
      span,
    );
    return warnings.length - 1;
  };
  // A plain scalar a tag only reads as a key: the tag, the text, the compat
  // warning given for it as a value, and where it is.
  let pending: [Tag, string, number, Span | undefined] | undefined;
  // With a uniqueKeys function, every key in a mapping so far.
  const unique = options.uniqueKeys;
  const earlier = new WeakMap<object, { value: unknown }[]>();
  excess = check;
  anchored = uses;
  later = [];
  opened = 0;
  const self: Engine = {
    tag: "",
    messages: MESSAGES,
    json: unique === false,
    maxDepth: Infinity,
    maxMergeKeys: -1,
    spec: true,
    yaml: true,
    anchor(name, depth, value, starts) {
      let u = named.get(name);
      if (starts === undefined) {
        if (name.endsWith(":")) colon("Alias", where()!);
        // An alias as a key isn't the scalar read before it.
        self.tag = "";
        use(u);
      } else {
        // A collection's anchor comes again as it ends, with its value now.
        if (starts || u?.[2] !== depth + 1) {
          uses.push((u = [value, 1, starts ? depth : -1, at()]));
          named.set(name, u);
        }
        used.set((u[0] = value), u);
        if (self.tag === KEY) keyAnchors.push(name);
      }
      count?.(name, depth, value, starts);
      track(name, depth, value, starts);
    },
    startMerge(map, value) {
      bare = false;
      merging = map;
      // Preserve the pair for tag validation, but skip both conversion
      // and iteration of a sequence once the alias error is inevitable.
      exceeded ||= !!check(pendingTags.size ? committed : undefined, true);
      pairsOf(map).push([MERGE, exceeded && value ? {} : value, "<<"]);
      return exceeded ? [] : Array.isArray(value) ? select(value) : [value];
    },
    merge(source, anchors, map, value) {
      const u = used.get(source);
      if (pendingTags.size && u && u[1] > limit && limit >= 0 && mergeable(source)) {
        deferred.push([
          at(),
          () => {
            const copy = merge(source, anchors, map, value);
            if (copy && typeof copy === "object")
              for (const [k, v] of Object.entries(copy))
                if (!Object.hasOwn(map, k)) define(map, k, v);
          },
        ]);
        return {};
      }
      return merge(source, anchors, map, value);
    },
    // yaml reads on to the end of the second document, and then rejects
    // the source. To be silent, it converts the first and reads none after,
    // not even directives that end the input, which start no document.
    document(position, ends) {
      if (!ends) {
        if (opened++ === 1) {
          const { buffer } = where()!;
          if (position < buffer.length - 1) {
            // yaml reads its options again for the document.
            Object.assign({}, raw);
            second = { buffer, position, directives: ends === false };
          } else opened--;
          if (options.logLevel === "silent") return (opened = -Infinity);
        }
      } else if (opened < 2) kept = warnings.length;
      else if (opened < 3 && !LONE.test(source)) throw multiple();
    },
    duplicate(map, key, name, value) {
      // yaml tells scalar keys apart by their values, so 1 and "1", or null
      // and "", go under one name, the last winning. Until a mapping has
      // `written` pairs, its keys are strings with names of their own, none
      // an array index.
      const fresh = !Object.hasOwn(map, name);
      let repeated = false;
      if (
        (specials && written.has(map)) ||
        !fresh ||
        bare ||
        typeof key !== "string" ||
        (key.charCodeAt(0) ^ 48) < 10
      ) {
        const pairs = pairsOf(map);
        const keys = keysOf.get(map)!;
        const seen = keys.get(name);
        // NaN is a key of its own. yaml's collection keys are too, but tinyaml
        // tells them apart only by how they're written out. A key a merge
        // copied in has no pair.
        if (!fresh)
          repeated = key === Object(key) || (seen ? key === key && seen.has(key) : key === name);
        keys.set(name, (seen ?? new Set()).add(key));
        pairs.push(bare ? [key, value, name, true] : [key, value, name]);
        bare = false;
      }
      if (typeof unique === "function") {
        const keys = earlier.get(map) ?? [];
        const node = { value: key };
        earlier.set(map, keys);
        return keys.some((k) => unique(k, node)) || !keys.push(node);
      }
      return repeated;
    },
    // yaml resolves an empty node like "", but a pair without a value is
    // null whatever the schema.
    implicit(text, node) {
      if (text === null) {
        if (!node) {
          bare = true;
          return null;
        }
        text = "";
      }
      if (fastCore && text) {
        const c = text.charCodeAt(0);
        if (c > 57 && (text.length > 5 || !"~nNtTfF".includes(text[0]!))) return text;
      }
      // The first tag that reads it, and one before that which would as a key.
      let key: Tag | undefined;
      const type = tags.find(
        (t) => t.default && t.test?.test(text) && (t.default === true || !(key ??= t)),
      );
      const span = compat ? plain(text) : undefined;
      const warned = compat ? differs(type, text, span) : -1;
      const value = type ? resolve(type, text) : text;
      if (key) {
        pending = [key, text, warned, span];
        keyAnchors = [];
        self.tag = KEY;
        merges.push(at());
      }
      return value;
    },
    atKey(key, anchors) {
      if (self.tag === KEY || self.tag === MERGE_TAG) merges.pop();
      if (self.tag !== KEY) return key;
      const [type, text, warned, span] = pending!;
      self.tag = "";
      if (warned >= 0) warnings.splice(warned, 1);
      if (compat) differs(type, text, span);
      const value = resolve(type, text);
      // Its anchors name it as a key.
      for (const name of keyAnchors) {
        const u = named.get(name)!;
        anchors.set(name, value);
        used.set((u[0] = value), u);
      }
      return value;
    },
    startTag(name, span) {
      if (custom.some((t) => t.tag === name)) {
        if (!pendingTags.size) committed = reads();
        pendingTags.add(span);
      }
    },
    explicit(value, name, kind, _, span) {
      if (span) pendingTags.delete(span);
      const type = kind === "sequence" ? "seq" : kind === "mapping" ? "map" : "";
      if (type) {
        if (name === Y + type) return value;
        const kt = knownTags.find((t) => t.tag === name);
        const found =
          tags.find((t) => t.tag === name && t.collection === type) ??
          (kt?.collection === type ? kt : undefined);
        // yaml merges a `<<` item of its !!pairs, which has nothing to merge.
        if (found === known[3] && merges.at(-1)! > span![1] && (value as unknown[]).includes("<<"))
          unmergeable();
        if (found) {
          const builtin = known.includes(found);
          const flush = !builtin && deferred.length ? materialize : undefined;
          return resolve(found, toNode(value, builtin, flush), span);
        }
        if (kt) {
          here(
            "BAD_COLLECTION_TYPE",
            `${name} used for ${type} collection, but expects ${kt.collection ?? "scalar"}`,
            true,
            span,
          );
          return value;
        }
      } else {
        value ??= "";
        const named = tags.filter((t) => !t.collection && t.tag === name);
        const found =
          named.find((t) => !(t.default && t.test)) ??
          named.find((t) => t.test!.test(value as string)) ??
          knownTags.find((t) => !t.collection && t.tag === name);
        if (found) return resolve(found, value, span);
      }
      here("TAG_RESOLVE_FAILED", `Unresolved tag: ${name}`, !!type || name !== STR, span);
      return value;
    },
    key(key) {
      if (key === null) return "";
      if (typeof key !== "object") {
        return String(key as string | number | boolean | bigint);
      }
      // Writing it out expands its aliases.
      counted();
      const text = stringifyKey(key);
      if (!keyWarned) {
        let json = JSON.stringify(text);
        if (json.length > 40) json = `${json.slice(0, 36)}..."`;
        keyWarned = `Keys with collection values will be stringified due to JS Object restrictions: ${json}. Set mapAsMap: true to use object keys.`;
      }
      return text;
    },
    error: (reason, mark, code) => toError(reason, mark, code!),
    // The table words an unknown directive as its name. yaml points from the
    // start of the directive's line, or 6 characters in for the version, to
    // the end of what's before its comment, which the parser has passed.
    warn(reason, mark, code) {
      if (code === E.ANCHOR_COLON) return colon("Anchor", mark);
      const { buffer, position } = mark;
      const version = code === E.YAML_UNSUPPORTED;
      const start = buffer.lastIndexOf("\n", position - 2) + 1;
      const end = start + buffer.slice(start).search(/(?<![ \t])[ \t]*(?:[ \t]#|\n)/);
      const message = version
        ? `Unsupported YAML version ${buffer.slice(start + 5, end).trim()}`
        : `Unknown directive %${reason}`;
      const at = { buffer, position: start + (version ? 6 : 0) };
      report(true, "BAD_DIRECTIVE", message, at, end);
    },
  };
  return self;
}

function emit(level: ParseOptions["logLevel"], warning: unknown): void {
  if (level === "debug" || level === "warn") {
    const p = (globalThis as { process?: { emitWarning?: (w: unknown) => void } }).process;
    if (typeof p?.emitWarning === "function") p.emitWarning(warning);
    else console.warn(warning);
  }
}

/**
 * The value of the single YAML document in `src`, null when there is none.
 * Throws a YAMLParseError for invalid input or more than one document.
 */
export function parse(src: string, reviver?: Reviver | ParseOptions, options?: ParseOptions): any {
  let fn: Reviver | undefined;
  if (typeof reviver === "function") fn = reviver;
  else if (options === undefined && reviver && typeof reviver === "object") options = reviver;
  options ??= {};
  const raw = options;
  const prettyErrors = raw.prettyErrors;
  const newLine = raw.lineCounter?.addNewLine;
  // The version a %YAML directive yaml doesn't support leaves in place.
  const fallback = raw.version || "1.2";
  // yaml counts the start of the input and of each line, though not all of
  // them in input it rejects.
  if (newLine) for (let at = 0; at >= 0; at = src.indexOf("\n", at) + 1 || -1) newLine(at);
  // yaml reads its own copy of the options over defaults, which an option
  // set to undefined still replaces, for each document, and another one to
  // convert the first.
  options = {
    intAsBigInt: false,
    keepSourceTokens: false,
    logLevel: "warn",
    prettyErrors: true,
    strict: true,
    stringKeys: false,
    uniqueKeys: true,
    version: "1.2",
    ...options,
  };
  const level = options.logLevel;
  // A custom tag may parse another document in the middle of this one.
  const outer = [
    warnings,
    source,
    pretty,
    keyWarned,
    excess,
    anchored,
    later,
    opened,
    second,
    kept,
  ] as const;
  try {
    source = src;
    pretty = prettyErrors !== false && countLines(src);
    warnings = [];
    keyWarned = false;
    let docs: unknown[];
    try {
      // The last %YAML directive yaml supports sets the version, and one it
      // doesn't keeps the one before. Without one, the option sets it. yaml
      // reads directives, comments and blank lines, each line maybe after a
      // byte order mark, up to the first document, and a directive up to a
      // comment, trimmed.
      let version: string | undefined;
      for (const [line] of /^(?:\uFEFF?(?:%[^\n]*|[ \t]*(?:#[^\n]*|\r?))\n)*/
        .exec(src)![0]
        .matchAll(/(?:^|\n)\uFEFF?%YAML[^\n]*/g)) {
        const [name, ...args] = line
          .split(/[ \t]#/)[0]!
          .trim()
          .split(/[ \t]+/);
        if (name === "%YAML")
          version =
            args.length === 1 && /^1\.[12]$/.test(args[0]!) ? args[0] : (version ?? fallback);
      }
      const use = engine(options, version ?? options.version, raw);
      try {
        docs = parseDocs(src, use);
      } catch (error) {
        // yaml reports no error from the second document on, but where a
        // `]` or `}` starts it without directives, which it gives the first.
        if (opened > 1 && !LONE.test(src)) {
          if (
            !second.directives &&
            /(?:---)?(?:(?:[!&][^\s#]*)?(?:\s|#.*$))*(?:[!&][^\s#]*)?(?:#.*)?[\]}]/my.test(
              second.buffer.slice(second.position),
            )
          )
            warnings.length = kept;
          else throw multiple();
        }
        // Nesting deep enough to overflow the stack.
        if (error instanceof RangeError) throw report(false, "RESOURCE_EXHAUSTION", error.message);
        throw error;
      }
    } finally {
      // yaml warns in the order of the input, where the parser warns about a
      // collection's tag only once it has read the collection.
      warnings.sort((a, b) => a.pos[0] - b.pos[0]);
      for (const warning of warnings) emit(level, warning);
    }
    // After a lone carriage return the parser read every document.
    if (opened > 1) throw multiple();
    // yaml converts the document in order, counting aliases as it goes, with
    // a copy of the options over the reviver argument.
    const { reviver: use, onAnchor } = Object.assign({ reviver: fn }, raw);
    const first = later[0];
    if (first) {
      counted(first[2]);
      throw first[0];
    }
    if (keyWarned) emit(level, keyWarned);
    counted();
    const value = docs.length ? docs[0] : null;
    if (typeof onAnchor === "function") for (const [res, count] of anchored) onAnchor(res, count);
    return typeof use === "function" ? revive(use, { "": value }, "", value) : value;
  } finally {
    [warnings, source, pretty, keyWarned, excess, anchored, later, opened, second, kept] = outer;
  }
}

// JSON.parse's reviver walk, extended to Maps and Sets as yaml does.
function revive(fn: Reviver, holder: unknown, key: unknown, value: any): unknown {
  if (value && typeof value === "object") {
    if (Array.isArray(value)) {
      // Entries the reviver adds aren't visited.
      for (let i = 0, length = value.length; i < length; i++) {
        const v0 = value[i];
        const v1 = revive(fn, value, String(i), v0);
        // oxlint-disable-next-line no-array-delete
        if (v1 === undefined) delete value[i];
        else if (v1 !== v0) value[i] = v1;
      }
    } else {
      const map = value instanceof Map;
      const set = value instanceof Set;
      const entries = map || set ? Array.from(value.keys(), (k) => [k]) : Object.entries(value);
      for (const [k, entry] of entries) {
        const v0 = map ? value.get(k) : set ? k : entry;
        const v1 = revive(fn, value, k, v0);
        if (v1 === undefined || (set && v1 !== v0)) {
          if (map || set) value.delete(k);
          else delete value[k];
        }
        if (v1 !== undefined && v1 !== v0) {
          if (map) value.set(k, v1);
          else if (set) value.add(v1);
          else value[k] = v1;
        }
      }
    }
  }
  return fn.call(holder, key, value);
}
