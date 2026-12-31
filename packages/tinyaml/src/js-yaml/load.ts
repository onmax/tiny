// js-yaml 4's `load` and `loadAll` on the shared parser: values resolve
// through a Schema's types, and errors carry js-yaml's mark and snippet.
import { NULL_BYTE } from "../core/codes.ts";
import { fail, parse, sanitize, type Engine, type Mark } from "../core/parse.ts";
import { snippet, YAMLException } from "./error.ts";
import { MESSAGES } from "./messages.ts";
import type { Schema } from "./schema.ts";
import { builtin, DEFAULT_SCHEMA, kindOf, maybeTyped } from "./types.ts";

export interface LoadOptions {
  /** Shown in error messages. */
  filename?: string | undefined;
  /** Types to resolve with. Defaults to `DEFAULT_SCHEMA`. */
  schema?: Schema | undefined;
  /** Allows duplicate mapping keys, the last one wins, as JSON.parse does. */
  json?: boolean | undefined;
  /** Called with a YAMLException for problems that don't stop loading. */
  onWarning?: ((this: null, warning: YAMLException) => void) | undefined;
  maxDepth?: number | undefined;
  /** Caps the keys copied by `<<` merges in one call; -1 for no limit. */
  maxTotalMergeKeys?: number | undefined;
  /** Reads a document without a %YAML directive as YAML 1.1. */
  legacy?: boolean | undefined;
}

// A plain object's own toString could run code, so it never gets called.
const plainObject = (value: unknown) => (kindOf(value) === "Object" ? "[object Object]" : value);

function engine(input: string, options: LoadOptions): Engine {
  // js-yaml 4 reads each option once, in this order, but a number twice,
  // then the schema's types.
  const { filename, schema, onWarning, legacy, json, listener } = options as LoadOptions & {
    listener?: unknown;
  };
  void listener;
  const maxDepth = typeof options.maxDepth === "number" ? options.maxDepth : 100;
  const maxMergeKeys =
    typeof options.maxTotalMergeKeys === "number" ? options.maxTotalMergeKeys : 10000;
  const { compiledImplicit, compiledTypeMap } = schema || DEFAULT_SCHEMA;
  const builtinsOnly = builtin(compiledImplicit);
  // Warnings may mark many places, mostly in order: where the last mark is in
  // the parser's copy, which has \n line breaks, and in the input, and where
  // each line up to it starts there.
  let clean: string | undefined;
  let copied = 0;
  let position = 0;
  let starts = [0];
  const exception = (reason: string, mark: Mark, code?: number) => {
    const buffer = (clean ??= sanitize(input));
    if (mark.position < copied) {
      copied = position = 0;
      starts = [0];
    }
    for (; copied < mark.position; copied++) {
      const ch = buffer[position++];
      if (ch === "\r" && buffer[position] === "\n") position++;
      if (ch === "\n" || ch === "\r") starts.push(position);
    }
    mark = { ...mark, buffer, position };
    // js-yaml 4 looks for a null byte before it reads a line, so at line 0,
    // and before it appends the terminator its buffer leaves off, so that
    // buffer loses its last character instead.
    if (code === NULL_BYTE)
      mark = { ...mark, buffer: buffer.slice(0, -1), line: 0, column: position };
    // The snippet shows three lines before the mark's.
    const skipped = Math.max(0, starts.length - 4);
    const from = starts[skipped]!;
    return new YAMLException(reason, {
      name: (filename || null)!,
      ...mark,
      snippet: snippet(
        { ...mark, buffer: mark.buffer.slice(from), position: position - from },
        skipped,
      )!,
    });
  };
  const self: Engine = {
    tag: "",
    messages: MESSAGES,
    lenient: true,
    lines: true,
    json,
    maxDepth,
    maxMergeKeys,
    mergeSize: true,
    legacy,
    implicit(text) {
      // js-yaml 4 leaves an empty node null without asking the types.
      if (text !== null && (!builtinsOnly || maybeTyped(text)))
        for (const type of compiledImplicit)
          if (type.resolve(text)) {
            self.tag = type.tag;
            return type.construct(text);
          }
      return text;
    },
    explicit(value, tag, kind) {
      const type =
        compiledTypeMap[kind][tag] ??
        compiledTypeMap.multi[kind].find((t) => tag.startsWith(t.tag));
      if (!type) fail(`unknown tag !<${tag}>`);
      if (value !== null && type.kind !== kind)
        fail(
          `unacceptable node kind for !<${tag}> tag; it should be "${type.kind}", not "${kind}"`,
        );
      if (!type.resolve(value, tag)) fail(`cannot resolve a node with !<${tag}> explicit tag`);
      self.tag = tag;
      return type.construct(value, tag);
    },
    // Arrays join their items, objects become "[object Object]".
    key(key) {
      if (Array.isArray(key)) {
        if (key.some(Array.isArray)) fail("nested arrays are not supported inside keys");
        key = key.map(plainObject);
      }
      return String(plainObject(key));
    },
    error: exception,
    warn: onWarning && ((reason, mark) => onWarning.call(null, exception(reason, mark))),
  };
  return self;
}

export function loadAll(input: string, options?: LoadOptions | null): unknown[];
export function loadAll(
  input: string,
  iterator: null | undefined,
  options?: LoadOptions,
): unknown[];
export function loadAll(
  input: string,
  iterator: (doc: unknown) => void,
  options?: LoadOptions,
): void;
export function loadAll(
  input: string,
  iterator?: LoadOptions | ((doc: unknown) => void) | null,
  options?: LoadOptions,
): unknown[] | void {
  // Options in the iterator's place count only without a third argument.
  if (iterator !== null && typeof iterator === "object" && options === undefined)
    options = iterator;
  input = String(input);
  const docs = parse(input, engine(input, options ?? {}));
  if (typeof iterator !== "function") return docs;
  for (const doc of docs) iterator(doc);
}

/** Parses a single YAML document. Empty input gives `undefined`. */
export function load(input: string, options?: LoadOptions | null): unknown {
  input = String(input);
  const docs = parse(input, engine(input, options ?? {}));
  if (docs.length > 1)
    throw new YAMLException("expected a single document in the stream, but found more");
  return docs[0];
}
