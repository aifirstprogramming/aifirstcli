import { CodeRenderable, type CodeOptions, type LineInfo, type RenderContext, type TextChunk } from "@opentui/core";
import { unbreakableSpaces } from "../markdownText";

/** Punctuation a code row may end after when a stretch has no space to break at. */
const SOFT_BREAK_AFTER = /[/.,([{:;!?-]/;

/**
 * Where a code line wraps to rows of at most `width` columns: the indexes the
 * rows after the first start at. A row ends after a space, outside short
 * quoted literals and `{…}` groups (see unbreakableSpaces); with no such space,
 * after punctuation; with neither, at the width. It never breaks between a
 * backslash and the character it escapes: OpenTUI's own word wrap broke
 * `km/h\nLifespan` after the `\`, so the row ended in what reads as a Python
 * line continuation (book run 7, py 2.1).
 */
export function codeRowBreaks(line: string, width: number): number[] {
  const chars = Array.from(line);
  const columns = Math.max(2, Math.floor(width));
  const cells = chars.map((char) => Math.max(char === "\t" ? 4 : 0, Bun.stringWidth(char)));
  // A backslash escape is one unit: no break right after a backslash, unless
  // that backslash is itself escaped.
  const escaped = new Set<number>();
  for (let index = 0; index < chars.length; index++) {
    if (chars[index] === "\\" && index + 1 < chars.length) {
      escaped.add(index + 1);
      index++;
    }
  }
  const kept = unbreakableSpaces(chars);
  const breakable = (at: number) => at > 0 && at < chars.length && !escaped.has(at);
  const breaks: number[] = [];
  let start = 0;
  while (true) {
    let used = 0;
    let end = start;
    while (end < chars.length && used + cells[end]! <= columns) used += cells[end++]!;
    if (end >= chars.length) return breaks;
    // A space at the end of a row may run past the width: it shows as nothing.
    let at = -1;
    for (let index = end; index > start; index--) {
      if (chars[index - 1] === " " && !kept.has(index - 1) && breakable(index)) {
        at = index;
        break;
      }
    }
    if (at < 0 && chars[end] === " " && !kept.has(end) && breakable(end + 1)) at = end + 1;
    if (at < 0) {
      for (let index = end; index > start + 1; index--) {
        if (SOFT_BREAK_AFTER.test(chars[index - 1]!) && breakable(index)) {
          at = index;
          break;
        }
      }
    }
    if (at < 0) for (let index = end; index > start; index--) if (breakable(index)) { at = index; break; }
    if (at < 0) at = Math.max(start + 1, end);
    // Code units, not characters: callers index into the string.
    breaks.push(chars.slice(0, at).join("").length);
    start = at;
  }
}

/**
 * Code that wraps its long lines itself, at codeRowBreaks, instead of with
 * OpenTUI's word wrap. The wrapped rows are separate lines of the rendered
 * text; lineInfo maps them back to their code line, so the line-number gutter
 * numbers each code line once, and a copied selection drops the added breaks.
 * Highlighting still sees the code as written.
 */
export class WrappedCodeRenderable extends CodeRenderable {
  /** For each rendered line, the code line it belongs to. */
  private rowSources: number[] | undefined;
  /** Offsets in the rendered text of the line breaks wrapping added. */
  private addedBreaks: number[] = [];
  private wrappedWidth = 0;

  constructor(ctx: RenderContext, options: CodeOptions) {
    super(ctx, options);
    this.onChunks = (chunks) => this.wrapChunks(chunks);
    // Re-wrap when the column changes width (first layout, terminal resize).
    this.onSizeChange = () => {
      if (this.width > 0 && this.width !== this.wrappedWidth) this.onChunks = (chunks) => this.wrapChunks(chunks);
    };
  }

  private wrapChunks(chunks: TextChunk[]): TextChunk[] | undefined {
    const width = this.width;
    this.wrappedWidth = width;
    this.rowSources = undefined;
    this.addedBreaks = [];
    if (width <= 0) return undefined;
    const text = chunks.map((chunk) => chunk.text).join("");
    const breaks: number[] = [];
    const rowSources: number[] = [];
    let offset = 0;
    for (const [index, line] of text.split("\n").entries()) {
      const rows = codeRowBreaks(line, width);
      for (const at of rows) breaks.push(offset + at);
      for (let row = 0; row <= rows.length; row++) rowSources.push(index);
      offset += line.length + 1;
    }
    if (breaks.length === 0) return undefined;
    const wrapped: TextChunk[] = [];
    let position = 0;
    let next = 0;
    for (const chunk of chunks) {
      let piece = "";
      for (let index = 0; index < chunk.text.length; index++) {
        if (breaks[next] === position + index) {
          piece += "\n";
          next++;
        }
        piece += chunk.text[index];
      }
      position += chunk.text.length;
      wrapped.push({ ...chunk, text: piece });
    }
    this.rowSources = rowSources;
    this.addedBreaks = breaks.map((at, index) => at + index);
    return wrapped;
  }

  override get lineInfo(): LineInfo {
    const info = super.lineInfo;
    const sources = this.rowSources;
    if (!sources || sources.length !== this.lineCount) return info;
    return { ...info, lineSources: info.lineSources.map((line) => sources[line] ?? line) };
  }

  override getSelectedText(): string {
    const text = super.getSelectedText();
    const range = this.getSelection();
    if (!range || this.addedBreaks.length === 0 || !this.rowSources || this.rowSources.length !== this.lineCount) return text;
    const start = Math.min(range.start, range.end);
    const added = new Set(this.addedBreaks.filter((at) => at >= start && at < start + text.length).map((at) => at - start));
    if (added.size === 0) return text;
    let copied = "";
    for (let index = 0; index < text.length; index++) if (!(added.has(index) && text[index] === "\n")) copied += text[index];
    return copied;
  }
}
