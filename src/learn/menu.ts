import { AmbiguousIdError, findMatchingStep, resolve } from "@aifirst/content";
import { inScope, type Scope } from "../books";
import type { Content, Example } from "../content/types";
import { inBook, notInBookNote } from "../content";
import { chapters, report, type ChapterView, type Counts } from "../exercises";
import type { ProgressLog } from "../log/progress";
import { dim, glyph, green, yellow } from "../output";

export interface LearnChapter {
  view: ChapterView;
  counts: Counts;
}

export type ExerciseLookup =
  | { kind: "exercise"; example: Example }
  | { kind: "matches"; examples: Example[] }
  | { kind: "none" };

export function learnChapters(
  content: Content,
  log: ProgressLog,
  scope: Scope,
): LearnChapter[] {
  const counts = new Map<string, Counts>();
  for (const book of report(content, log, scope).books) {
    for (const chapter of book.chapters) counts.set(`${book.bookId}:${chapter.number}`, chapter.counts);
  }
  return chapters(content)
    .filter((chapter) => inScope(scope, chapter.bookId))
    .map((view) => ({
      view,
      counts: counts.get(`${view.bookId}:${view.number}`) ?? emptyCounts(view.examples.length),
    }));
}

export function chapterLabel(chapter: LearnChapter): string {
  if (chapter.view.examples.length === 0) {
    return `${dim(glyph.todo)} ${chapter.view.title} ${dim("- no exercises in this chapter")}`;
  }
  const marker = chapter.counts.done === chapter.counts.total
    ? green(glyph.done)
    : chapter.counts.done > 0 || chapter.counts.skipped > 0
      ? yellow(glyph.partial)
      : dim(glyph.todo);
  const skipped = chapter.counts.skipped > 0 ? `, ${chapter.counts.skipped} skipped` : "";
  return `${marker} ${chapter.view.title} ${dim(`- ${chapter.counts.done}/${chapter.counts.total}${skipped}`)}`;
}

export function exerciseLabel(example: Example, log: ProgressLog, includeBook = false): string {
  const entry = log.exercises[example.id];
  const marker = entry?.status === "done"
    ? green(glyph.done)
    : entry?.status === "skipped"
      ? yellow(glyph.skipped)
      : dim(glyph.todo);
  const book = includeBook ? `${example.bookTitle} ${glyph.bullet} ` : "";
  return `${marker} ${dim(example.id.padEnd(11))} ${example.title}${dim(notInBookNote(example))} ${dim(`- ${book}${example.chapterTitle}`)}`;
}

/**
 * A "C.N" shorthand example that selects a real exercise in the reader's book:
 * the first chapter with at least two exercises, at position 6 or its last.
 */
export function shorthandHint(content: Content, scope: Scope): string {
  const chapter = chapters(content)
    .find((candidate) => inScope(scope, candidate.bookId) && candidate.examples.filter(inBook).length >= 2);
  return chapter ? `${chapter.number}.${Math.min(6, chapter.examples.filter(inBook).length)}` : "1.1";
}

/** Resolve exact ids/shorthand directly; text searches always return a reviewable list. */
export function lookupExercise(
  input: string,
  content: Content,
  scope: Scope,
): ExerciseLookup {
  const raw = input.trim();
  if (!raw) return { kind: "none" };

  // "C.N" is the N-th exercise of chapter C in book order, as the reader counts
  // them in the chapter, not the id py-C-0N: ids keep their authoring number
  // after exercises are reordered or retired. A step the book does not print
  // is not counted, so 6.12 is the book's 12th prompt (book run 7, java 6.2).
  const shorthand = /^(\d+)[.-](\d+)$/.exec(raw);
  if (shorthand) {
    const chapterNumber = Number(shorthand[1]);
    const position = Number(shorthand[2]);
    const candidates = chapters(content)
      .filter((chapter) => inScope(scope, chapter.bookId) && chapter.number === chapterNumber)
      .map((chapter) => (position >= 1 ? chapter.examples.filter(inBook)[position - 1] : undefined))
      .filter((example): example is Example => example !== undefined);
    if (candidates.length === 1) return { kind: "exercise", example: candidates[0] };
    if (candidates.length > 1) return { kind: "matches", examples: candidates };
    return { kind: "none" };
  }

  if (/^[a-z][a-z0-9]*-/i.test(raw)) {
    try {
      const hit = resolve(raw, content);
      return { kind: "exercise", example: hit.example };
    } catch (error) {
      if (error instanceof AmbiguousIdError) {
        const examples = uniqueExamples(
          error.candidates
            .map((id) => content.steps.find((step) => step.id === id)?.exampleId ?? id)
            .map((id) => content.examples.find((example) => example.id === id))
            .filter((example): example is Example => example !== undefined)
        );
        return examples.length > 0 ? { kind: "matches", examples } : { kind: "none" };
      }
      // An id that does not exist matches nothing. Anything else is not an id
      // after all: hyphenated prompt words such as "year-to-date" are searched
      // like any other words (java r3 12.11).
      if (/^[a-z]+(?:-\d+)+(?:\.\d+)?$/i.test(raw)) return { kind: "none" };
    }
  }

  const normalized = normalize(raw);
  if (normalized.replaceAll(" ", "").length < 3) return { kind: "none" };
  const words = normalized.split(" ").filter((word) => word.length > 2);
  const scoped = content.examples.filter((example) => inScope(scope, example.bookId));
  const exactTitles = scoped.filter((example) => normalize(example.title) === normalized);
  if (exactTitles.length > 0) return { kind: "matches", examples: exactTitles };

  const titleMatches = scoped.filter((example) => {
    const haystack = normalize(`${example.title} ${example.description ?? ""}`);
    return haystack.includes(normalized) || (words.length > 0 && words.every((word) => haystack.includes(word)));
  });
  if (titleMatches.length > 0) return { kind: "matches", examples: titleMatches.slice(0, 12) };

  const steps = content.steps.filter((step) => {
    const example = content.examples.find((candidate) => candidate.id === step.exampleId);
    return Boolean(example && inScope(scope, example.bookId));
  });
  const language = scope.kind === "book" ? scope.book.language : undefined;
  const step = findMatchingStep(raw, steps, language);
  const example = step ? content.examples.find((candidate) => candidate.id === step.exampleId) : undefined;
  return example ? { kind: "matches", examples: [example] } : { kind: "none" };
}

/**
 * Book prompts that launch a program the chapter already built rather than
 * ask for new code: "Launch savetheduckling" (py ch9) and "Launch the level
 * editor" (py ch10). Each maps to the project's exercises in book order.
 */
const LAUNCH_PROMPTS: { pattern: RegExp; exercises: string[] }[] = [
  { pattern: /^(?:please )?(?:launch|run|start|play) (?:the )?save ?the ?ducklings?(?: game)?$/, exercises: ["py-9-01", "py-9-02", "py-9-03"] },
  { pattern: /^(?:please )?(?:launch|run|start|open) (?:the )?level editor$/, exercises: ["py-10-01", "py-10-02", "py-10-03"] },
];

/**
 * The exercise whose program a "Launch …" prompt runs: the latest one of
 * that project the reader has finished, or its first exercise (py 9.8, 10.3).
 */
export function launchTarget(input: string, content: Content, log: ProgressLog): Example | undefined {
  const typed = normalize(input);
  const entry = LAUNCH_PROMPTS.find((candidate) => candidate.pattern.test(typed));
  if (!entry) return undefined;
  const examples = entry.exercises
    .map((id) => content.examples.find((example) => example.id === id))
    .filter((example): example is Example => example !== undefined);
  return examples.filter((example) => log.exercises[example.id]?.status === "done").at(-1) ?? examples[0];
}

/** "7.13 is exercise 13 of chapter 7: py-7-12 …", when "C.N" shorthand opened an exercise whose id differs (py 7.5). */
export function shorthandResolution(input: string, example: Example): string | undefined {
  const match = /^(\d+)[.-](\d+)$/.exec(input.trim());
  if (!match) return undefined;
  return `${match[1]}.${match[2]} is exercise ${Number(match[2])} of chapter ${Number(match[1])} in book order: ${example.id} ${example.title}`;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function uniqueExamples(examples: Example[]): Example[] {
  return [...new Map(examples.map((example) => [example.id, example])).values()];
}

function emptyCounts(total: number): Counts {
  return { total, done: 0, variants: 0, skipped: 0, remaining: total, fraction: 0 };
}
