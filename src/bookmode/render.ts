import { exercisePath } from "@aifirst/content";
import type { Example, ReplayStep, Step } from "../content/types";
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
 * Render stored learning material in the order a reader uses it. `running` is
 * set only when a run of the exercise follows; a read-only view (Review, Read,
 * `aifirst show`) writes and runs nothing, so it says where a run would write.
 */
export function renderStep(example: Example, step: Step, options: { running?: boolean } = {}): string {
  const parts = [
    `**${example.title}**  ·  ${example.id}`,
    `${example.bookTitle} - ${example.chapterTitle}`,
    "",
    "## Code",
    "",
    `\`\`\`${fence(example.language)}`,
    step.response,
    "```",
    "",
    "## Explanation",
  ];

  if (step.explanation) {
    parts.push("", escapeMarkdownText(step.explanation.summary));
    for (const line of step.explanation.lines) parts.push("", explanationLine(line));
  }

  const path = exercisePath(example, step);
  const written = replayWrittenFiles(step);
  if (written.length > 0 && !written.includes(path)) {
    // A project replay writes its own files, not the title-derived name
    // (py-9-01 named save_the_duckling.py, which is never written).
    const shown = written.slice(0, 4).map((file) => `\`${file}\``).join(", ");
    const more = written.length > 4 ? `, and ${written.length - 4} more` : "";
    parts.push("", options.running
      ? `Writing ${shown}${more} and running it.`
      : `Running this exercise writes ${shown}${more}.`);
    return parts.join("\n");
  }
  parts.push("", options.running
    ? `Writing it to \`${path}\` and running it.`
    : `Running this exercise writes it to \`${path}\`.`);
  return parts.join("\n");
}

/** The files a step's captured replay writes, in the order it writes them. */
function replayWrittenFiles(step: Step): string[] {
  const replay = (step as ReplayStep).replay;
  if (!replay) return [];
  const operations = replay.events?.length
    ? replay.events.flatMap((event) => event.type === "operation" ? [event.operation] : [])
    : replay.operations;
  return [...new Set(operations.flatMap((operation) => operation.type === "write" ? [operation.path] : []))];
}
