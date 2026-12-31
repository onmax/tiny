// jsonc-parser 3.3.1's formatter (MIT, Copyright (c) Microsoft Corporation),
// with imports and token numbers adapted, edits compared in place and
// indentation strings cached on demand.
import type { Edit, FormattingOptions, Range } from "./index.ts";
import { createScanner } from "./scanner.ts";

const cachedSpaces = Array.from({ length: 20 }, (_, index) => " ".repeat(index));
const maxCachedValues = 200;

export function format(
  documentText: string,
  range: Range | undefined,
  options: FormattingOptions,
): Edit[] {
  let initialIndentLevel = 0;
  let formatText = documentText;
  let formatTextStart = 0;
  let rangeStart = 0;
  let rangeEnd = documentText.length;
  if (range) {
    rangeStart = range.offset;
    rangeEnd = rangeStart + range.length;
    formatTextStart = rangeStart;
    while (formatTextStart > 0 && !isEOL(documentText, formatTextStart - 1)) formatTextStart--;
    let endOffset = rangeEnd;
    while (endOffset < documentText.length && !isEOL(documentText, endOffset)) endOffset++;
    formatText = documentText.substring(formatTextStart, endOffset);
    initialIndentLevel = computeIndentLevel(formatText, options);
  }
  const eol = getEOL(options, documentText);
  const eolFastPathSupported = eol === "\n" || eol === "\r" || eol === "\r\n";
  const lineIndents: string[] = [];

  let numberLineBreaks = 0;

  let indentLevel = 0;
  const indentValue = options.insertSpaces
    ? (cachedSpaces[options.tabSize || 4] ?? repeat(" ", options.tabSize || 4))
    : "\t";
  const indentType = indentValue === "\t" ? "\t" : " ";

  let scanner = createScanner(formatText, false);
  let hasError = false;

  function newLinesAndIndent(): string {
    const total = initialIndentLevel + indentLevel;
    if (numberLineBreaks > 1) return repeat(eol, numberLineBreaks) + repeat(indentValue, total);
    const amountOfSpaces = indentValue.length * total;
    if (!eolFastPathSupported || amountOfSpaces > maxCachedValues)
      return eol + repeat(indentValue, total);
    if (amountOfSpaces <= 0) return eol;
    // jsonc-parser looks up index 200 too, just past the end of its table.
    if (amountOfSpaces < maxCachedValues)
      lineIndents[amountOfSpaces] ??= eol + indentType.repeat(amountOfSpaces);
    return lineIndents[amountOfSpaces]!;
  }

  function scanNext(): number {
    let token = scanner.scan();
    numberLineBreaks = 0;

    while (token === 15 /* Trivia */ || token === 14 /* LineBreakTrivia */) {
      if (token === 14) numberLineBreaks = options.keepLines ? numberLineBreaks + 1 : 1;
      token = scanner.scan();
    }
    hasError = token === 16 /* Unknown */ || scanner.getTokenError() !== 0; /* None */
    return token;
  }
  const editOperations: Edit[] = [];
  function addEdit(text: string, startOffset: number, endOffset: number) {
    if (
      !hasError &&
      (!range || (startOffset < rangeEnd && endOffset > rangeStart)) &&
      documentText.substring(startOffset, endOffset) !== text
    ) {
      editOperations.push({ offset: startOffset, length: endOffset - startOffset, content: text });
    }
  }

  const tokenStart = () => scanner.getTokenOffset() + formatTextStart;
  let firstToken = scanNext();
  if (options.keepLines && numberLineBreaks > 0) addEdit(repeat(eol, numberLineBreaks), 0, 0);
  if (firstToken !== 17 /* EOF */)
    addEdit(repeat(indentValue, initialIndentLevel), formatTextStart, tokenStart());

  while (firstToken !== 17 /* EOF */) {
    let firstTokenEnd = tokenStart() + scanner.getTokenLength();
    let secondToken = scanNext();
    let replaceContent = "";
    let needsLineBreak = false;

    while (
      numberLineBreaks === 0 &&
      (secondToken === 12 /* LineCommentTrivia */ || secondToken === 13) /* BlockCommentTrivia */
    ) {
      addEdit(" ", firstTokenEnd, tokenStart());
      firstTokenEnd = tokenStart() + scanner.getTokenLength();
      needsLineBreak = secondToken === 12; /* LineCommentTrivia */
      replaceContent = needsLineBreak ? newLinesAndIndent() : "";
      secondToken = scanNext();
    }

    if (secondToken === 2 /* CloseBraceToken */ || secondToken === 4 /* CloseBracketToken */) {
      const open = secondToken - 1;
      if (firstToken !== open) indentLevel--;
      if (
        (options.keepLines && numberLineBreaks > 0) ||
        (!options.keepLines && firstToken !== open)
      )
        replaceContent = newLinesAndIndent();
      else if (options.keepLines) replaceContent = " ";
    } else {
      switch (firstToken) {
        case 3 /* OpenBracketToken */:
        case 1 /* OpenBraceToken */:
          indentLevel++;
        // falls through
        case 5 /* CommaToken */:
          replaceContent = !options.keepLines || numberLineBreaks > 0 ? newLinesAndIndent() : " ";
          break;
        case 12 /* LineCommentTrivia */:
          replaceContent = newLinesAndIndent();
          break;
        case 13 /* BlockCommentTrivia */:
        case 6 /* ColonToken */:
          if ((firstToken === 13 || options.keepLines) && numberLineBreaks > 0)
            replaceContent = newLinesAndIndent();
          else if (!needsLineBreak) replaceContent = " ";
          break;
        case 10 /* StringLiteral */:
          if (options.keepLines && numberLineBreaks > 0) replaceContent = newLinesAndIndent();
          else if (secondToken === 6 /* ColonToken */ && !needsLineBreak) replaceContent = "";
          break;
        case 7 /* NullKeyword */:
        case 8 /* TrueKeyword */:
        case 9 /* FalseKeyword */:
        case 11 /* NumericLiteral */:
        case 2 /* CloseBraceToken */:
        case 4 /* CloseBracketToken */:
          if (options.keepLines && numberLineBreaks > 0) replaceContent = newLinesAndIndent();
          else if ((secondToken === 12 || secondToken === 13) && !needsLineBreak)
            replaceContent = " ";
          else if (secondToken !== 5 && secondToken !== 17) hasError = true;
          break;
        case 16 /* Unknown */:
          hasError = true;
          break;
      }
      if (numberLineBreaks > 0 && (secondToken === 12 || secondToken === 13))
        replaceContent = newLinesAndIndent();
    }
    if (secondToken === 17 /* EOF */) {
      if (options.keepLines && numberLineBreaks > 0) {
        replaceContent = newLinesAndIndent();
      } else {
        replaceContent = options.insertFinalNewline ? eol : "";
      }
    }
    addEdit(replaceContent, firstTokenEnd, tokenStart());
    firstToken = secondToken;
  }
  return editOperations;
}

// jsonc-parser joins the copies in a loop, which any tabSize gets through:
// one that isn't whole, or "length", whose entry in the table is a number.
function repeat(s: string, count: number): string {
  return count > 0 ? `${s}`.repeat(Math.ceil(count)) : "";
}

function computeIndentLevel(content: string, options: FormattingOptions): number {
  let i = 0;
  let nChars = 0;
  const tabSize = options.tabSize || 4;
  while (i < content.length) {
    let ch = content.charAt(i);
    if (ch === " ") {
      nChars++;
    } else if (ch === "\t") {
      nChars += tabSize;
    } else {
      break;
    }
    i++;
  }
  return Math.floor(nChars / tabSize);
}

function getEOL(options: FormattingOptions, text: string): string {
  // Bound both searches so a file with only LF or only CR stops at its first line.
  const blockSize = 4096;
  for (let i = 0; i < text.length; i += blockSize) {
    const block = text.slice(i, i + blockSize);
    const lf = block.indexOf("\n");
    const cr = block.indexOf("\r");
    if (lf >= 0 && (cr < 0 || lf < cr)) return "\n";
    if (cr >= 0) return text.charCodeAt(i + cr + 1) === 10 ? "\r\n" : "\r";
  }
  return (options && options.eol) || "\n";
}

export function isEOL(text: string, offset: number) {
  const ch = text.charAt(offset);
  return ch === "\r" || ch === "\n" || ch === "";
}
