// jsonc-parser 3.3.1's parser (MIT, Copyright (c) Microsoft Corporation):
// `visit` with its error recovery, and `parse`, `parseTree` and
// `getLocation` on top of it, with the same values, errors and callbacks.
// Token kinds and errors are the numbers of its SyntaxKind and
// ParseErrorCode, noted inline.
import type {
  JSONPath,
  JSONVisitor,
  Location,
  Node,
  NodeType,
  ParseError,
  ParseErrorCode,
  ParseOptions,
  Segment,
} from "./index.ts";
import { createScanner } from "./scanner.ts";

interface NodeImpl extends Node {
  type: NodeType;
  value?: any;
  offset: number;
  length: number;
  colonOffset?: number;
  parent?: NodeImpl;
  children?: NodeImpl[];
}

const DEFAULT: ParseOptions = { allowTrailingComma: false };

/** For a given offset, evaluates the location in the JSON document. */
export function getLocation(text: string, position: number): Location {
  const segments: Segment[] = [];
  const earlyReturnException = {};
  let previousNode: NodeImpl | undefined;
  const previousNodeInst: NodeImpl = {
    value: {},
    offset: 0,
    length: 0,
    type: "object",
    parent: undefined,
  };
  let isAtPropertyKey = false;
  const setPreviousNode = (value: string, offset: number, length: number, type: NodeType) => {
    previousNode = Object.assign(previousNodeInst, {
      value,
      offset,
      length,
      type,
      colonOffset: undefined,
    });
  };
  const stop = (at: number) => {
    if (position <= at) throw earlyReturnException;
  };
  const onBegin = (seg: string | number, offset: number) => {
    stop(offset);
    previousNode = undefined;
    if (seg === "") isAtPropertyKey = position > offset;
    segments.push(seg);
  };
  const onEnd = (offset: number) => {
    stop(offset);
    previousNode = undefined;
    segments.pop();
  };
  try {
    walk(
      text,
      {
        onObjectBegin: (offset: number) => onBegin("", offset),
        onObjectProperty: (name: string, offset: number, length: number) => {
          if (position < offset) throw earlyReturnException;
          setPreviousNode(name, offset, length, "property");
          segments[segments.length - 1] = name;
          stop(offset + length);
        },
        onObjectEnd: onEnd,
        onArrayBegin: (offset: number) => onBegin(0, offset),
        onArrayEnd: onEnd,
        onLiteralValue: (value: any, offset: number, length: number) => {
          if (position < offset) throw earlyReturnException;
          setPreviousNode(value, offset, length, getNodeType(value));
          stop(offset + length);
        },
        onSeparator: (sep: string, offset: number) => {
          stop(offset);
          if (sep === ":" && previousNode && previousNode.type === "property") {
            previousNode.colonOffset = offset;
            isAtPropertyKey = false;
            previousNode = undefined;
          } else if (sep === ",") {
            const last = segments[segments.length - 1];
            if (typeof last === "number") segments[segments.length - 1] = last + 1;
            else {
              isAtPropertyKey = true;
              segments[segments.length - 1] = "";
            }
            previousNode = undefined;
          }
        },
      },
      DEFAULT,
      true,
    );
  } catch (e) {
    if (e !== earlyReturnException) throw e;
  }
  return {
    path: segments,
    previousNode,
    isAtPropertyKey,
    matches: (pattern: Segment[]) => {
      let k = 0;
      for (let i = 0; k < pattern.length && i < segments.length; i++) {
        if (pattern[k] === segments[i] || pattern[k] === "*") k++;
        else if (pattern[k] !== "**") return false;
      }
      return k === pattern.length;
    },
  };
}

/** Parses the text, as fault-tolerantly as it can, and returns the value it holds. */
export function parse(
  text: string,
  errors: ParseError[] = [],
  options: ParseOptions = DEFAULT,
): any {
  if (
    typeof text === "string" &&
    text.length > 1024 &&
    !text.includes("__proto__") &&
    !text.includes("\\u")
  ) {
    const ds = Object.getOwnPropertyDescriptors(Object.prototype);
    let clean = true;
    for (const k in ds) if (k !== "__proto__" && !ds[k]!.writable) clean = false;
    if (clean)
      try {
        return JSON.parse(text);
      } catch {}
  }
  let currentProperty: string | null = null;
  let currentParent: any = [];
  const previousParents: any[] = [];
  // Assigned, as jsonc-parser does: "__proto__" sets the prototype.
  function onValue(value: unknown) {
    if (Array.isArray(currentParent)) currentParent.push(value);
    else if (currentProperty !== null) currentParent[currentProperty] = value;
  }
  function open(next: unknown) {
    onValue(next);
    previousParents.push(currentParent);
    currentParent = next;
    currentProperty = null;
  }
  const close = () => {
    currentParent = previousParents.pop();
  };
  walk(
    text,
    {
      onObjectBegin: () => open({}),
      onObjectProperty: (name: string) => {
        currentProperty = name;
      },
      onObjectEnd: close,
      onArrayBegin: () => open([]),
      onArrayEnd: close,
      onLiteralValue: onValue,
      onError: (error: ParseErrorCode, offset: number, length: number) => {
        errors.push({ error, offset, length });
      },
    },
    options,
    true,
  );
  return currentParent[0];
}

/** Parses the text, as fault-tolerantly as it can, into a tree of nodes. */
export function parseTree(
  text: string,
  errors: ParseError[] = [],
  options: ParseOptions = DEFAULT,
): Node | undefined {
  // An artificial root.
  let currentParent: NodeImpl = {
    type: "array",
    offset: -1,
    length: -1,
    children: [],
    parent: undefined,
  };
  function ensurePropertyComplete(endOffset: number) {
    if (currentParent.type === "property") {
      currentParent.length = endOffset - currentParent.offset;
      currentParent = currentParent.parent!;
    }
  }
  function onValue(valueNode: NodeImpl): NodeImpl {
    currentParent.children!.push(valueNode);
    return valueNode;
  }
  const openNode = (type: NodeType, offset: number) => {
    currentParent = onValue({ type, offset, length: -1, parent: currentParent, children: [] });
  };
  const closeNode = (offset: number, length: number) => {
    currentParent.length = offset + length - currentParent.offset;
    currentParent = currentParent.parent!;
    ensurePropertyComplete(offset + length);
  };
  walk(
    text,
    {
      onObjectBegin: (offset: number) => openNode("object", offset),
      onObjectProperty: (name: string, offset: number, length: number) => {
        openNode("property", offset);
        onValue({ type: "string", value: name, offset, length, parent: currentParent });
      },
      onObjectEnd: (offset: number, length: number) => {
        // In case a property's value is missing, it ends here.
        ensurePropertyComplete(offset + length);
        closeNode(offset, length);
      },
      onArrayBegin: (offset: number) => openNode("array", offset),
      onArrayEnd: closeNode,
      onLiteralValue: (value: any, offset: number, length: number) => {
        onValue({ type: getNodeType(value), offset, length, parent: currentParent, value });
        ensurePropertyComplete(offset + length);
      },
      onSeparator: (sep: string, offset: number) => {
        if (currentParent.type === "property") {
          if (sep === ":") currentParent.colonOffset = offset;
          else if (sep === ",") ensurePropertyComplete(offset);
        }
      },
      onError: (error: ParseErrorCode, offset: number, length: number) => {
        errors.push({ error, offset, length });
      },
    },
    options,
    true,
  );
  const result = currentParent.children![0];
  if (result) delete result.parent;
  return result;
}

/** Finds the node at the given path in a tree. */
export function findNodeAtLocation(root: Node | undefined, path: JSONPath): Node | undefined {
  let node = root;
  for (const segment of path) {
    const children = node?.children;
    if (!Array.isArray(children)) return undefined;
    if (typeof segment === "string") {
      if (node!.type !== "object") return undefined;
      const prop = children.find(
        (p) =>
          Array.isArray(p.children) && p.children[0]!.value === segment && p.children.length === 2,
      );
      if (!prop) return undefined;
      node = prop.children![1]!;
    } else {
      if (node!.type !== "array" || segment < 0 || segment >= children.length) return undefined;
      node = children[segment]!;
    }
  }
  return node;
}

/** The path of a node in its tree. */
export function getNodePath(node: Node): JSONPath {
  const parent = node.parent;
  if (!parent?.children) return [];
  const path = getNodePath(parent);
  if (parent.type === "property") path.push(parent.children[0]!.value);
  else if (parent.type === "array") {
    const index = parent.children.indexOf(node);
    if (index !== -1) path.push(index);
  }
  return path;
}

/** The JavaScript value of a node. */
export function getNodeValue(node: Node): any {
  switch (node.type) {
    case "array":
      return node.children!.map(getNodeValue);
    case "object": {
      const obj = Object.create(null);
      for (const prop of node.children!) {
        const valueNode = prop.children![1];
        if (valueNode) obj[prop.children![0]!.value] = getNodeValue(valueNode);
      }
      return obj;
    }
    case "null":
    case "string":
    case "number":
    case "boolean":
      return node.value;
    default:
      return undefined;
  }
}

export function contains(node: Node, offset: number, includeRightBound = false): boolean {
  return (
    (offset >= node.offset && offset < node.offset + node.length) ||
    (includeRightBound && offset === node.offset + node.length)
  );
}

/** The innermost node at the offset, with `includeRightBound` also one that ends there. */
export function findNodeAtOffset(
  node: Node,
  offset: number,
  includeRightBound = false,
): Node | undefined {
  if (!contains(node, offset, includeRightBound)) return undefined;
  for (let children = node.children; Array.isArray(children); children = node.children) {
    // Siblings end in source order. At a shared boundary the earlier one wins
    // when its right edge is included, even if a comma is missing.
    let low = 0;
    let high = children.length;
    // Probe the first child first, also the common case for property keys.
    for (let mid = 0; low < high; mid = (low + high) >>> 1) {
      const child = children[mid]!;
      const end = child.offset + child.length;
      if (end < offset || (end === offset && !includeRightBound)) low = mid + 1;
      else high = mid;
    }
    const child = children[low];
    if (!child || child.offset > offset) break;
    node = child;
  }
  return node;
}

/** Parses the text and calls the visitor for each object, array and literal it reaches. */
export function visit(text: string, visitor: JSONVisitor, options: ParseOptions = DEFAULT): any {
  return walk(text, visitor, options, false);
}

// `visit`, where with `light` the callbacks only get the value, offset and
// length: all that parse, parseTree and getLocation read.
function walk(text: string, visitor: JSONVisitor, options: ParseOptions, light: boolean): boolean {
  const disallowComments = options && options.disallowComments;
  const allowTrailingComma = options && options.allowTrailingComma;
  const scanner = createScanner(text, !disallowComments && !visitor.onComment ? 3 : 2);
  const jsonPath: JSONPath = [];
  // jsonc-parser makes a new one for each call; each reads the path when called.
  const pathSupplier = () => jsonPath.slice();
  let suppressedCallbacks = 0;

  // The scanner's methods are closures, which need no `this`.
  /* eslint-disable typescript/unbound-method */
  const offset = scanner.getTokenOffset;
  const length = scanner.getTokenLength;
  const line = scanner.getTokenStartLine;
  const character = scanner.getTokenStartCharacter;
  /* eslint-enable typescript/unbound-method */
  const noop = () => true;
  const oneArg = (fn?: (...args: any[]) => void, withPath?: boolean) =>
    !fn
      ? noop
      : light
        ? (arg: unknown) => fn(arg, offset(), length())
        : (arg: unknown) =>
            suppressedCallbacks === 0 &&
            (withPath
              ? fn(arg, offset(), length(), line(), character(), pathSupplier)
              : fn(arg, offset(), length(), line(), character()));
  const begin = (fn?: (...args: any[]) => boolean | void) =>
    !fn
      ? noop
      : light
        ? () => fn(offset(), length())
        : () => {
            if (suppressedCallbacks > 0) suppressedCallbacks++;
            else if (fn(offset(), length(), line(), character(), pathSupplier) === false)
              suppressedCallbacks = 1;
          };
  const end = (fn?: (...args: any[]) => void) =>
    !fn
      ? noop
      : light
        ? () => fn(offset(), length())
        : () => {
            if (suppressedCallbacks > 0) suppressedCallbacks--;
            if (suppressedCallbacks === 0) fn(offset(), length(), line(), character());
          };

  const onObjectBegin = begin(visitor.onObjectBegin);
  const onObjectProperty = oneArg(visitor.onObjectProperty, true);
  const onObjectEnd = end(visitor.onObjectEnd);
  const onArrayBegin = begin(visitor.onArrayBegin);
  const onArrayEnd = end(visitor.onArrayEnd);
  const onLiteralValue = oneArg(visitor.onLiteralValue, true);
  const onSeparator = visitor.onSeparator && oneArg(visitor.onSeparator);
  const onComment = visitor.onComment
    ? () => suppressedCallbacks === 0 && visitor.onComment!(offset(), length(), line(), character())
    : noop;
  const onError = oneArg(visitor.onError);

  let tok = 17;
  function scanNext(): number {
    for (;;) {
      const token = scanner.scan();
      // Scan errors 1..6 are parse errors 11..16.
      const err = scanner.getTokenError();
      if (err && (err !== 1 || !disallowComments)) handleError(err + 10);
      switch (token) {
        case 12:
        case 13:
          if (disallowComments) handleError(10); /* InvalidCommentToken */
          else onComment();
          break;
        case 16:
          handleError(1); /* InvalidSymbol */
          break;
        default:
          return (tok = token);
      }
    }
  }

  // Reports the error, then skips tokens until one in `skip` (or past it when `after` is true).
  function handleError(error: number, skip?: number[], after?: boolean): void {
    onError(error);
    if (skip) {
      while (tok !== 17) {
        if (skip.includes(tok)) {
          if (after) scanNext();
          break;
        }
        scanNext();
      }
    }
  }

  function parseString(isValue: boolean): boolean {
    const value = scanner.getTokenValue();
    if (isValue) onLiteralValue(value);
    else {
      onObjectProperty(value);
      if (!light) jsonPath.push(value);
    }
    scanNext();
    return true;
  }

  function parseLiteral(): boolean {
    switch (tok) {
      case 11: {
        let value = Number(scanner.getTokenValue());
        if (isNaN(value)) {
          handleError(2); /* InvalidNumberFormat */
          value = 0;
        }
        onLiteralValue(value);
        break;
      }
      case 7:
        onLiteralValue(null);
        break;
      case 8:
        onLiteralValue(true);
        break;
      case 9:
        onLiteralValue(false);
        break;
      default:
        return false;
    }
    scanNext();
    return true;
  }

  function parseProperty(): boolean {
    if (tok !== 10) {
      handleError(3 /* PropertyNameExpected */, [2, 5]);
      return false;
    }
    parseString(false);
    if ((tok as number) === 6) {
      onSeparator?.(":");
      scanNext();
      if (!parseValue()) handleError(4 /* ValueExpected */, [2, 5]);
    } else handleError(5 /* ColonExpected */, [2, 5]);
    if (!light) jsonPath.pop();
    return true;
  }

  function parseObject(): boolean {
    onObjectBegin();
    scanNext();
    let needsComma = false;
    while (tok !== 2 && tok !== 17) {
      if (tok === 5) {
        if (!needsComma) handleError(4);
        onSeparator?.(",");
        if (scanNext() === 2 && allowTrailingComma) break;
      } else if (needsComma) handleError(6 /* CommaExpected */);
      if (!parseProperty()) handleError(4, [2, 5]);
      needsComma = true;
    }
    onObjectEnd();
    if (tok !== 2) handleError(7 /* CloseBraceExpected */, [2], true);
    else scanNext();
    return true;
  }

  function parseArray(): boolean {
    onArrayBegin();
    scanNext();
    let isFirstElement = true;
    let needsComma = false;
    while (tok !== 4 && tok !== 17) {
      if (tok === 5) {
        if (!needsComma) handleError(4);
        onSeparator?.(",");
        if (scanNext() === 4 && allowTrailingComma) break;
      } else if (needsComma) handleError(6);
      if (!light) {
        if (isFirstElement) {
          jsonPath.push(0);
          isFirstElement = false;
        } else (jsonPath[jsonPath.length - 1] as number)++;
      }
      if (!parseValue()) handleError(4, [4, 5]);
      needsComma = true;
    }
    onArrayEnd();
    if (!light && !isFirstElement) jsonPath.pop();
    if (tok !== 4) handleError(8 /* CloseBracketExpected */, [4], true);
    else scanNext();
    return true;
  }

  function parseValue(): boolean {
    switch (tok) {
      case 3:
        return parseArray();
      case 1:
        return parseObject();
      case 10:
        return parseString(true);
      default:
        return parseLiteral();
    }
  }

  scanNext();
  if (tok === 17) {
    if (options.allowEmptyContent) return true;
    handleError(4);
    return false;
  }
  if (!parseValue()) {
    handleError(4);
    return false;
  }
  if (tok !== 17) handleError(9 /* EndOfFileExpected */);
  return true;
}

/** Removes comments, or with `replaceCh` replaces each of their characters but line breaks. */
export function stripComments(text: string, replaceCh?: string): string {
  // String.replace interprets $ patterns such as $& for each character.
  const literal = typeof replaceCh === "string" && !replaceCh.includes("$");
  const scanner = createScanner(text);
  const parts: string[] = [];
  let kind: number;
  let offset = 0;
  let pos: number;
  do {
    pos = scanner.getPosition();
    kind = scanner.scan();
    switch (kind) {
      case 12:
      case 13:
      case 17:
        if (offset !== pos) parts.push(text.substring(offset, pos));
        if (replaceCh !== undefined) {
          const value = scanner.getTokenValue();
          if (literal && !/[\r\n]/.test(value)) parts.push(replaceCh.repeat(value.length));
          else parts.push(value.replace(/[^\r\n]/g, replaceCh));
        }
        offset = scanner.getPosition();
        break;
    }
  } while (kind !== 17);
  return parts.join("");
}

export function getNodeType(value: any): NodeType {
  const t = typeof value;
  if (t === "boolean" || t === "number" || t === "string") return t;
  return value && t === "object" ? (Array.isArray(value) ? "array" : "object") : "null";
}
