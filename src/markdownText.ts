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

/** The longest quoted literal, or `{…}` group, kept on one line when it holds spaces. */
const SHORT_QUOTE = 24;
const SHORT_GROUP = 40;

/**
 * Indexes of the spaces in `chars` (a line split into characters) that a line must not
 * break at: inside a closed `{…}` group such as an f-string placeholder, and
 * inside a short quoted literal such as `" 25 "`. Wrapping broke there and
 * left a dangling `{` or `"` at the end of a row (book run 7, py 2.2, java 4.1).
 */
export function unbreakableSpaces(chars: readonly string[]): Set<number> {
  const kept = new Set<number>();
  const protect = (from: number, to: number) => {
    for (let inner = from + 1; inner < to; inner++) if (chars[inner] === " ") kept.add(inner);
  };
  const opens: number[] = [];
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!;
    if (char === "{") opens.push(index);
    else if (char === "}" && opens.length > 0) {
      const open = opens.pop()!;
      if (opens.length === 0 && index - open - 1 <= SHORT_GROUP) protect(open, index);
    } else if ((char === '"' || char === "'") && (index === 0 || /[\s([{=,:]/.test(chars[index - 1]!))) {
      const close = chars.indexOf(char, index + 1);
      const after = chars[close + 1];
      if (close > index && close - index - 1 <= SHORT_QUOTE && (after === undefined || !/\w/.test(after))) {
        protect(index, close);
        index = close;
      }
    }
  }
  return kept;
}
