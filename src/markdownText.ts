/**
 * Putting stored plain text into Markdown without it being read as Markdown.
 *
 * Explanations are written as prose with occasional `code spans`. Rendered
 * as-is, `car[0]` lost its brackets and `__init__` became a bold "init" (book
 * run K10, K15). Escaping the prose keeps every character literal while code
 * spans still render as code.
 */

const CODE_SPAN = /(`+)([\s\S]*?[^`])\1(?!`)/g;
const SPECIAL = /([\\`*_[\]<>~|])/g;

/** Escape Markdown punctuation in prose, leaving well-formed code spans alone. */
export function escapeMarkdownText(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(CODE_SPAN)) {
    out += text.slice(last, match.index).replace(SPECIAL, "\\$1");
    out += match[0];
    last = match.index! + match[0].length;
  }
  return out + text.slice(last).replace(SPECIAL, "\\$1");
}

/** A Markdown code span that holds `code` exactly, even when it contains backticks. */
export function markdownCodeSpan(code: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${fence}${pad}${code}${pad}${fence}`;
}
