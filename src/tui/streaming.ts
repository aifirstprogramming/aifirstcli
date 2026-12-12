import { marked } from "marked";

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

/** Split inline Markdown at spaces outside code spans, so a code span is never split. */
function inlineWords(text: string): string[] {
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
    if (char === " ") {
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
 * Wrap prose lines of Markdown at spaces with hard line breaks, before the
 * TUI's own word wrap sees them. That wrap also breaks after `[` and `.`,
 * which split code such as `grades["Air"]` and `System.lineSeparator` across
 * lines (py 4.6, java 6.25). Code blocks, headings and tables are left alone;
 * a code span longer than the width is not split here either.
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
    for (const word of inlineWords(line.slice(prefix.length))) {
      const length = visibleLength(word);
      if (row && used + 1 + length > available) {
        rows.push(row);
        row = word;
        used = length;
      } else {
        row = row ? `${row} ${word}` : word;
        used += (used > 0 ? 1 : 0) + length;
      }
    }
    if (row) rows.push(row);
    return prefix + rows.join(`  \n${indent}`);
  }).join("\n");
}
