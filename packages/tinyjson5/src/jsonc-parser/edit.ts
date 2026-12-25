// jsonc-parser 3.3.1's edits (MIT, Copyright (c) Microsoft Corporation).

import type { Edit, JSONPath, ModificationOptions, Node, ParseError, Segment } from "./index.ts";
import { format, isEOL } from "./format.ts";
import { findNodeAtLocation, parseTree } from "./parser.ts";

export function setProperty(
  text: string,
  originalPath: JSONPath,
  value: any,
  options: ModificationOptions,
): Edit[] {
  const path = originalPath.slice();
  const errors: ParseError[] = [];
  const root = parseTree(text, errors);
  let parent: Node | undefined;

  let lastSegment: Segment | undefined;
  while (path.length > 0) {
    lastSegment = path.pop();
    parent = findNodeAtLocation(root, path);
    if (parent === undefined && value !== undefined) {
      value = typeof lastSegment === "string" ? { [lastSegment]: value } : [value];
    } else break;
  }

  const json = () => JSON.stringify(value);
  const endOf = (n: Node) => n.offset + n.length;
  const apply = (offset: number, length: number, content: string) =>
    withFormatting(text, { offset, length, content }, options);
  if (!parent) {
    // empty document
    if (value === undefined) throw new Error("Can not delete in empty document");
    return apply(root ? root.offset : 0, root ? root.length : 0, json());
  }
  const children = parent.children;
  if (parent.type === "object" && typeof lastSegment === "string" && Array.isArray(children)) {
    const existing = findNodeAtLocation(parent, [lastSegment]);
    if (existing !== undefined) {
      if (value === undefined) {
        // delete
        if (!existing.parent) throw new Error("Malformed AST");
        const propertyIndex = children.indexOf(existing.parent);
        let removeBegin: number;
        let removeEnd = endOf(existing.parent);
        if (propertyIndex > 0) {
          // remove the comma of the previous node
          removeBegin = endOf(children[propertyIndex - 1]!);
        } else {
          removeBegin = parent.offset + 1;
          if (children.length > 1) removeEnd = children[1]!.offset;
        }
        return apply(removeBegin, removeEnd - removeBegin, "");
      }
      // set value of existing property
      return apply(existing.offset, existing.length, json());
    }
    if (value === undefined) return []; // property does not exist, nothing to do
    const newProperty = `${JSON.stringify(lastSegment)}: ${json()}`;
    const index = options.getInsertionIndex
      ? options.getInsertionIndex(children.map((p) => p.children![0]!.value))
      : children.length;
    return index > 0
      ? apply(endOf(children[index - 1]!), 0, "," + newProperty)
      : apply(parent.offset + 1, 0, children.length === 0 ? newProperty : newProperty + ",");
  }
  if (parent.type === "array" && typeof lastSegment === "number" && Array.isArray(children)) {
    const insertIndex = lastSegment;
    if (insertIndex === -1) {
      // Insert
      const newProperty = `${json()}`;
      return children.length === 0
        ? apply(parent.offset + 1, 0, newProperty)
        : apply(endOf(children[children.length - 1]!), 0, "," + newProperty);
    }
    if (value === undefined && children.length >= 0) {
      // Removal
      const removalIndex = lastSegment;
      const toRemove = children[removalIndex]!;
      if (children.length === 1) return apply(parent.offset + 1, parent.length - 2, "");
      if (children.length - 1 === removalIndex) {
        const offset = endOf(children[removalIndex - 1]!);
        return apply(offset, endOf(parent) - 2 - offset, "");
      }
      return apply(toRemove.offset, children[removalIndex + 1]!.offset - toRemove.offset, "");
    }
    if (value !== undefined) {
      const newProperty = `${json()}`;
      if (!options.isArrayInsertion && children.length > lastSegment) {
        const toModify = children[lastSegment]!;
        return apply(toModify.offset, toModify.length, newProperty);
      }
      if (children.length === 0 || lastSegment === 0)
        return apply(parent.offset + 1, 0, children.length === 0 ? newProperty : newProperty + ",");
      return apply(
        endOf(children[Math.min(lastSegment, children.length) - 1]!),
        0,
        "," + newProperty,
      );
    }
    throw new Error(
      `Can not ${value === undefined ? "remove" : options.isArrayInsertion ? "insert" : "modify"} Array index ${insertIndex} as length is not sufficient`,
    );
  }
  throw new Error(
    `Can not add ${typeof lastSegment !== "number" ? "index" : "property"} to parent of type ${parent.type}`,
  );
}

function withFormatting(text: string, edit: Edit, options: ModificationOptions): Edit[] {
  if (!options.formattingOptions) {
    return [edit];
  }
  // apply the edit
  let newText =
    text.substring(0, edit.offset) + edit.content + text.substring(edit.offset + edit.length);

  // format the new text
  let begin = edit.offset;
  let end = edit.offset + edit.content.length;
  if (edit.length === 0 || edit.content.length === 0) {
    // insert or remove
    while (begin > 0 && !isEOL(newText, begin - 1)) {
      begin--;
    }
    while (end < newText.length && !isEOL(newText, end)) {
      end++;
    }
  }

  const edits = format(
    newText,
    { offset: begin, length: end - begin },
    { ...options.formattingOptions, keepLines: false },
  );

  // apply the formatting edits and track the begin and end offsets of the changes
  newText = applySortedEdits(newText, edits);
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i]!;
    begin = Math.min(begin, edit.offset);
    end = Math.max(end, edit.offset + edit.length);
    end += edit.content.length - edit.length;
  }
  // create a single edit with all changes
  const editLength = text.length - (newText.length - end) - begin;
  return [{ offset: begin, length: editLength, content: newText.substring(begin, end) }];
}

// Offsets refer to the original text. Copy each untouched span just once.
export function applySortedEdits(text: string, edits: Edit[]): string {
  let end = text.length;
  let result = "";
  for (let i = edits.length - 1; i >= 0; i--) {
    const { offset, length, content } = edits[i]!;
    if (!(offset + length <= end)) throw new Error("Overlapping edit");
    result = content + text.substring(offset + length, end) + result;
    end = offset;
  }
  return text.substring(0, end) + result;
}
