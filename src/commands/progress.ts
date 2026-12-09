/**
 * `aifirst progress [--format text|json|md]`.
 *
 * The learner's own ledger. Percentages are over **authored** exercises only —
 * both books have chapters written ahead of their examples, and counting those
 * would tell a student they're 15% done when they've finished everything that
 * exists.
 *
 * `--format md` exists so a learner can paste a summary into a journal, a
 * standup, or a course forum. It's a convenience, not an attestation.
 */

import type { Args } from "../cli";
import { boolFlag, formatFlag, stringFlag } from "../cli";
import { resolveScope } from "../books";
import { resolveContent } from "../content";
import { report } from "../exercises";
import { read } from "../log/progress";
import { bar, bold, dim, glyph, green, json, out, table, yellow } from "../output";

export function progress(args: Args): void {
  const format = formatFlag(args);
  const { content, version, source } = resolveContent();
  const log = read();
  // Scoped to the reader's book so the denominator is one they can finish.
  const scope = resolveScope(content, {
    selector: args.positionals[0] ?? stringFlag(args, "book"),
    all: boolFlag(args, "all"),
  });
  const r = report(content, log, scope);

  if (format === "json") {
    json({ ...r, content: { pack: version, source } });
    return;
  }

  if (format === "md") {
    out(`# AI First progress`);
    out();
    out(`${r.overall.done} of ${r.overall.total} exercises complete (${pct(r.overall.fraction)}).`);
    if (r.overall.variants > 0) out(`${r.overall.variants} completed as verified variants.`);
    out();
    for (const book of r.books) {
      out(`## ${book.bookTitle}`);
      out();
      out(`${book.counts.done}/${book.counts.total} complete (${pct(book.counts.fraction)})`);
      out();
      // Every chapter is listed, as the learner's View progress does; one with
      // no exercises says so in its row rather than in a separate count.
      if (book.chapters.length > 0) {
        out(`| Chapter | Done | Total |`);
        out(`| --- | --: | --: |`);
        for (const c of book.chapters) {
          if (c.empty) out(`| ${c.title} | No exercises in this chapter | |`);
          else out(`| ${c.title} | ${c.counts.done} | ${c.counts.total} |`);
        }
        out();
      }
    }
    return;
  }

  out();
  out(`  ${bold("AI First progress")}   ${dim(`content pack ${version}`)}`);
  out();
  out(`  ${bar(r.overall.fraction)}  ${bold(pct(r.overall.fraction))}   ${dim(
    `${r.overall.done} done${r.overall.variants ? ` (${r.overall.variants} variants)` : ""}, ` +
      `${r.overall.skipped} skipped, ${r.overall.remaining} to go`,
  )}`);
  out();

  for (const book of r.books) {
    out(`  ${bold(book.bookTitle)}`);
    out(`  ${bar(book.counts.fraction, 16)} ${dim(`${book.counts.done}/${book.counts.total}`)}`);

    const rows: [string, string][] = book.chapters
      .map((c) => {
        if (c.empty) return [`${dim(glyph.todo)} ${c.title}`, dim("no exercises in this chapter")];
        const marker =
          c.counts.total > 0 && c.counts.done === c.counts.total
            ? green(glyph.done)
            : c.counts.done > 0
              ? yellow(glyph.partial)
              : dim(glyph.todo);
        return [`${marker} ${c.title}`, dim(`${c.counts.done}/${c.counts.total}`)];
      });
    if (rows.length > 0) {
      out();
      out(table(rows, "    "));
    }

    out();
  }

  out(dim(`  ${glyph.arrow} aifirst next          see the next exercise`));
  out(dim(`  ${glyph.arrow} aifirst next --run    write it, run it and record it`));
  out();
}

function pct(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}
