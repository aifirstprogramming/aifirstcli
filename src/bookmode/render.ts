import { notInBookNote } from "../content";
import type { Example, Step } from "../content/types";
import { type CompanionFile, exerciseCodeFiles, exerciseWrites, replayResponseFile, replayChangedFiles, responseFilePath } from "../exerciseFiles";
import { escapeMarkdownText, markdownCodeSpan } from "../markdownText";

function fence(language: string): string {
  return language === "java" ? "java" : "python";
}

/** Render the book metadata separately from the captured Claude transcript. */
export function renderBookEnvelope(example: Example, step: Step, phase: "start" | "complete"): string {
  if (phase === "complete") {
    const parts = ["## Replay completed", "", "### Explanation", ""];
    if (step.explanation) {
      parts.push(escapeMarkdownText(step.explanation.summary));
      for (const line of step.explanation.lines) {
        parts.push("", explanationLine(line));
      }
    }
    return parts.join("\n");
  }

  const parts = [
    "## AI First",
    `**Book:** ${example.bookTitle}`,
    `**Chapter:** ${example.chapterTitle}`,
    `**Exercise:** ${example.title} (${step.id})`,
  ];
  if (example.description) parts.push(`**Description:** ${example.description}`);
  parts.push(`**Prompt:** ${step.prompt}`);
  return parts.join("\n");
}

/**
 * One explained code line. A dash separates code from prose, as the learner's
 * "What happened" panel does: ": " doubled the colon after code ending in one
 * (`if x:: …`).
 */
function explanationLine(line: { code: string; text: string }): string {
  return `- ${markdownCodeSpan(line.code.trim())} — ${escapeMarkdownText(line.text)}`;
}

/**
 * A read-only exercise page as blocks, so the learner can show code in its
 * own Code panel (which keeps every blank line and wraps long lines) while
 * book mode joins the same blocks into one Markdown reply.
 */
export type DocumentBlock =
  | { kind: "markdown"; text: string }
  | {
      kind: "code";
      language: string;
      code: string;
      path?: string;
      level?: 2 | 3;
      /** Said beside the path: "from py-6-06", "not in the book, used to run it". */
      note?: string;
      /** Shown as its title only until the reader expands it. */
      collapsed?: boolean;
    };

/** Beyond this many companion files, even the book's are collapsed (java-11-01 writes 27). */
const MAX_OPEN_COMPANIONS = 8;

/**
 * How a companion file is shown: the book's in full, an earlier exercise's
 * code and a run helper collapsed under a label (book run 7, A3).
 */
export function companionBlock(file: CompanionFile, crowded: boolean): { note?: string; collapsed: boolean } {
  if (file.role === "carried") return { note: `from ${file.from}`, collapsed: true };
  if (file.role === "helper") return { note: "not in the book, used to run it", collapsed: true };
  return { collapsed: crowded };
}

/**
 * Render stored learning material in the order a reader uses it: the prompt,
 * the code (and any companion files the exercise writes beside it), the
 * explanation, then the files a run writes. Every step of a multi-step
 * exercise is shown, in book order (java 3.5). `running` is set only when a
 * run of the exercise follows; a read-only view (Review, Read, `aifirst
 * show`) writes and runs nothing, so it says where a run would write.
 */
export function exerciseDocument(
  example: Example,
  steps: Step[] = example.steps,
  options: { running?: boolean } = {},
): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  const markdown = (text: string) => {
    const last = blocks.at(-1);
    if (last?.kind === "markdown") last.text = `${last.text}\n\n${text}`;
    else blocks.push({ kind: "markdown", text });
  };
  const final = steps.at(-1)!;
  // A step the tool adds is labelled here as in Browse and on its prompt
  // screen (book run 7, java 6.2).
  markdown(`**${example.title}**${notInBookNote(example)}  ·  ${steps.length === 1 ? final.id : example.id}\n${example.bookTitle} - ${example.chapterTitle}`);

  for (const step of steps) {
    const heading = steps.length > 1 ? `## Step ${step.index} of ${step.total}` : undefined;
    if (heading) markdown(heading);
    markdown(`${heading ? "### Prompt" : "## Prompt"}\n\n${escapeMarkdownText(step.prompt.trim())}`);
    // A replay's response is one of several files it changes: it is named
    // only when it is one of them (py-9's main.py, py 9.21).
    const own = replayChangedFiles(step).length > 0 ? replayResponseFile(example, step) : responseFilePath(example, step);
    const level = heading ? 3 : 2;
    blocks.push({ kind: "code", language: fence(example.language), code: step.response, level, ...(own ? { path: own } : {}) });
    const companions = exerciseCodeFiles(example, step);
    const crowded = companions.length > MAX_OPEN_COMPANIONS;
    for (const companion of companions) {
      const shown = companionBlock(companion, crowded);
      blocks.push({
        kind: "code",
        language: companion.language,
        code: companion.code,
        path: companion.path,
        level,
        ...(shown.note ? { note: shown.note } : {}),
        ...(shown.collapsed ? { collapsed: true } : {}),
      });
    }
    const parts = [heading ? "### Explanation" : "## Explanation"];
    if (step.explanation) {
      parts.push("", escapeMarkdownText(step.explanation.summary));
      for (const line of step.explanation.lines) parts.push("", explanationLine(line));
    }
    markdown(parts.join("\n"));
  }

  markdown(writesSentence(example, steps, options.running === true));
  return blocks;
}

/**
 * "Running this exercise writes …": every file running `steps` writes or
 * changes. Learn walks every step of a multi-step exercise, so their files
 * are all named.
 */
export function writesSentence(example: Example, steps: Step[], running = false): string {
  const final = steps.at(-1)!;
  const path = responseFilePath(example, final);
  // The exercise's own file comes first, so the file whose code is on
  // screen is never the one left out as "and 1 more" (py 10.19).
  const own = replayResponseFile(example, final) ?? path;
  const all = [...new Set(steps.flatMap((step) => exerciseWrites(example, step)))];
  const written = all.includes(own) ? [own, ...all.filter((file) => file !== own)] : all;
  if (written.length === 1 && written[0] === path) {
    return running
      ? `Writing it to \`${path}\` and running it.`
      : `Running this exercise writes it to \`${path}\`.`;
  }
  const limit = 8;
  const shown = written.slice(0, limit).map((file) => `\`${file}\``).join(", ");
  const more = written.length > limit ? `, and ${written.length - limit} more` : "";
  return running ? `Writing ${shown}${more} and running it.` : `Running this exercise writes ${shown}${more}.`;
}

/** Join document blocks into one Markdown reply. */
export function documentMarkdown(blocks: DocumentBlock[]): string {
  return blocks.map((block) => {
    if (block.kind === "markdown") return block.text;
    const ticks = block.code.includes("```") ? "````" : "```";
    const hashes = "#".repeat(block.level ?? 2);
    const title = `${block.path ? `${hashes} Code - \`${block.path}\`` : `${hashes} Code`}${block.note ? ` (${block.note})` : ""}`;
    // Collapsed in a terminal; in Markdown its title is enough.
    if (block.collapsed) return title;
    return `${title}\n\n${ticks}${block.language}\n${block.code.replace(/\n+$/, "")}\n${ticks}`;
  }).join("\n\n");
}

/** One step (or, with `steps`, a whole exercise) as Markdown; see exerciseDocument. */
export function renderStep(example: Example, step: Step, options: { running?: boolean } = {}): string {
  return documentMarkdown(exerciseDocument(example, [step], options));
}

/** Every step of an exercise as Markdown, for Read and Review. */
export function renderExample(example: Example): string {
  return documentMarkdown(exerciseDocument(example));
}
