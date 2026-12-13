import { marked } from "marked";
import { unbreakableSpaces } from "../markdownText";

export interface MarkdownStreamBlock {
  raw: string;
  immediate: boolean;
}

/** Keep top-level Markdown boundaries so one keypress skips only the active block. */
export function markdownStreamBlocks(markdown: string): MarkdownStreamBlock[] {
  return marked.lexer(markdown, { gfm: true })
    .filter((token) => token.raw.length > 0)
    .map((token) => ({
      raw: token.raw,
      immediate: token.type === "heading" || token.type === "hr" || token.type === "space",
    }));
}

/** Split without losing Markdown syntax, preferring whitespace near the target size. */
export function streamChunks(value: string, limit: number): string[] {
  const chunks: string[] = [];
  let remaining = Array.from(value);
  const size = Math.max(1, Math.floor(limit));
  while (remaining.length > size) {
    let end = size;
    for (let index = size; index >= Math.ceil(size / 2); index--) {
      if (/\s/.test(remaining[index - 1] ?? "")) {
        end = index;
        break;
      }
    }
    chunks.push(remaining.slice(0, end).join(""));
    remaining = remaining.slice(end);
  }
  if (remaining.length > 0) chunks.push(remaining.join(""));
  return chunks;
}

export function streamDelayMs(fragment: string, charsPerSecond: number): number {
  return Math.max(1, Math.round((Array.from(fragment).length / Math.max(1, charsPerSecond)) * 1000));
}

/** What a run of Markdown inline text shows once escapes, code fences and emphasis are concealed. */
function visibleLength(token: string): number {
  return Array.from(token.replace(/\\(.)/g, "$1").replace(/`+/g, "").replace(/\*\*/g, "")).length;
}

const CODE_SPANS = /(`+)[\s\S]*?[^`]\1(?!`)/g;

/**
 * Split inline Markdown at spaces outside code spans, so a code span is never
 * split, and outside short quoted literals and `{…}` groups (see
 * unbreakableSpaces).
 */
function inlineWords(text: string): string[] {
  // Code spans are kept whole below; their braces and quotes must not pair
  // with prose outside them.
  const kept = unbreakableSpaces(text.replace(CODE_SPANS, (span) => "x".repeat(span.length)).split(""));
  const words: string[] = [];
  let current = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "\\" && index + 1 < text.length) {
      current += text.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === "`") {
      const fence = text.slice(index).match(/^`+/)![0];
      const close = text.indexOf(fence, index + fence.length);
      if (close >= 0) {
        current += text.slice(index, close + fence.length);
        index = close + fence.length;
        continue;
      }
    }
    if (char === " " && !kept.has(index)) {
      if (current) words.push(current);
      current = "";
      index++;
      continue;
    }
    current += char;
    index++;
  }
  if (current) words.push(current);
  return words;
}

/**
 * A code span too long for a row, as several code spans to place on
 * consecutive rows: the first fits in `room`, the rest in `width`. It breaks
 * only at a space outside `{…}` placeholders and short quoted literals, so a
 * long f-string line wraps between words instead of the TUI breaking it after
 * a `{` (book run 7, py 2.2). A span with no such space stays whole.
 */
function splitCodeSpan(word: string, room: number, width: number): string[] {
  const fence = word.match(/^`+/)?.[0];
  if (!fence || !word.endsWith(fence) || word.length <= fence.length * 2) return [word];
  const code = word.slice(fence.length, -fence.length);
  const length = (text: string) => Array.from(text).length;
  if (code.startsWith(" ") || code.endsWith(" ") || length(code) <= width) return [word];
  const chars = code.split("");
  const kept = unbreakableSpaces(chars);
  const breaks = chars.flatMap((char, index) => char === " " && !kept.has(index) ? [index] : []);
  if (breaks.length === 0) return [word];
  // An empty first piece starts the span on the next row.
  const pieces: string[] = [];
  let start = 0;
  let limit = room;
  while (length(code.slice(start)) > limit) {
    const fits = breaks.filter((index) => index > start && length(code.slice(start, index)) <= limit).at(-1);
    if (fits === undefined && limit < width) {
      pieces.push("");
      limit = width;
      continue;
    }
    // A stretch with no break that fits runs over; the TUI wraps that row.
    const end = fits ?? breaks.find((index) => index > start);
    if (end === undefined) break;
    pieces.push(code.slice(start, end));
    start = end + 1;
    limit = width;
  }
  pieces.push(code.slice(start));
  return pieces.map((piece) => piece ? `${fence}${piece}${fence}` : "");
}

/**
 * Escape each `_` that sits between two letters or digits, outside code
 * blocks and code spans. CommonMark never reads such an underscore as
 * emphasis, but the TUI's Markdown renderer does: a generated note listing
 * `levels/level_2.json, levels/level_3.json` showed "level2.json, level3.json"
 * (book run 7, py R2.2). The escape changes nothing a CommonMark reader sees.
 */
function literalIntrawordUnderscores(markdown: string): string {
  let fenced: string | undefined;
  return markdown.split("\n").map((line) => {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (!fenced) fenced = fence[1]![0]!.repeat(fence[1]!.length);
      else if (line.trim().startsWith(fenced)) fenced = undefined;
      return line;
    }
    if (fenced || !line.includes("_")) return line;
    let out = "";
    let last = 0;
    const prose = (text: string) => text.replace(/(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu, "\\_");
    for (const match of line.matchAll(CODE_SPANS)) {
      out += prose(line.slice(last, match.index)) + match[0];
      last = match.index! + match[0].length;
    }
    return out + prose(line.slice(last));
  }).join("\n");
}

/**
 * Wrap prose lines of Markdown at spaces with hard line breaks, before the
 * TUI's own word wrap sees them. That wrap also breaks after `[` and `.`,
 * which split code such as `grades["Air"]` and `System.lineSeparator` across
 * lines (py 4.6, java 6.25). Code blocks, headings and tables are left alone;
 * a code span longer than the width is split into spans at its spaces (see
 * splitCodeSpan).
 */
export function prewrapMarkdown(markdown: string, width: number): string {
  const columns = Math.max(20, Math.floor(width));
  let fenced: string | undefined;
  return markdown.split("\n").map((line) => {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (!fenced) fenced = fence[1]![0]!.repeat(fence[1]!.length);
      else if (line.trim().startsWith(fenced)) fenced = undefined;
      return line;
    }
    if (fenced || /^\s*(#|\||>)/.test(line) || line.endsWith("\\") || line.endsWith("  ")) return line;
    if (visibleLength(line) <= columns) return line;
    const prefix = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+|\s*)/)![0];
    const indent = " ".repeat(prefix.length);
    const available = Math.max(10, columns - prefix.length);
    const rows: string[] = [];
    let row = "";
    let used = 0;
    const place = (word: string) => {
      const length = visibleLength(word);
      if (row && used + 1 + length > available) {
        rows.push(row);
        row = word;
        used = length;
      } else {
        row = row ? `${row} ${word}` : word;
        used += (used > 0 ? 1 : 0) + length;
      }
    };
    for (const word of inlineWords(line.slice(prefix.length))) {
      const pieces = splitCodeSpan(word, row ? available - used - 1 : available, available);
      for (const [index, piece] of pieces.entries()) {
        if (index === 0) {
          if (piece) place(piece);
          else if (row) {
            rows.push(row);
            row = "";
            used = 0;
          }
          continue;
        }
        if (row) rows.push(row);
        row = piece;
        used = visibleLength(piece);
      }
    }
    if (row) rows.push(row);
    return prefix + rows.join(`  \n${indent}`);
  }).join("\n");
}

/**
 * The Markdown the TUI transcript renders for `markdown` at `width`: prose
 * prewrapped (a plan keeps its own layout inside the plan panel) and
 * intraword underscores kept literal.
 */
export function transcriptMarkdown(markdown: string, width: number): string {
  const isPlan = /^## Proposed plan\b/m.test(markdown);
  return literalIntrawordUnderscores(isPlan ? markdown.replace(/^## Proposed plan\s*/m, "") : prewrapMarkdown(markdown, width));
}
