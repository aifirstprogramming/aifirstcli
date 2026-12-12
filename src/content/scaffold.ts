import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { Content, Step } from "./types";
import type { GeneratedFileStore } from "../generatedFiles";

type ScaffoldFile = NonNullable<Step["scaffold"]>["files"][number] & {
  contentBase64?: string;
};

export function scaffoldFileData(
  file: ScaffoldFile,
  content: Content,
): { data: string | Uint8Array; binary: boolean } | undefined {
  if (file.contentBase64 !== undefined) {
    return { data: Buffer.from(file.contentBase64, "base64"), binary: true };
  }
  const text = file.fromExercise
    ? content.steps.find((step) => step.id === file.fromExercise)?.response
    : file.content;
  if (text === undefined) return undefined;
  return { data: text, binary: false };
}

/** Trailing-newline differences are not a difference in the code. */
function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n").replace(/\n+$/, "") === b.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

/** True when this text is one of the book's own printed responses. */
function isBookVersion(text: string, content: Content): boolean {
  return content.steps.some((candidate) => sameText(candidate.response, text));
}

/** Where a reader's edited copy is saved before the book's version replaces it: `<file>.mine`, then `.mine.2`, … */
export function backupPath(path: string): string {
  if (!existsSync(`${path}.mine`)) return `${path}.mine`;
  for (let index = 2; ; index++) {
    if (!existsSync(`${path}.mine.${index}`)) return `${path}.mine.${index}`;
  }
}

/** What the reader chose for one of their edited files: run it as it is, or save it aside and use the book's. */
export type EditedFileChoice = "keep" | "replace";

/** What writing an exercise's scaffold did to each file. */
export interface ScaffoldReport {
  /** Every file written, new or updated, in scaffold order. */
  written: string[];
  /** Files that held an earlier AI First version and now hold this exercise's. */
  updated: string[];
  /** Files this exercise needs in a different version, kept because the reader changed them. */
  kept: string[];
  /** Kept because the reader chose to keep their edits (see `choices`). */
  keptByChoice: string[];
  /** The reader's edited files saved aside before the book's version replaced them. */
  saved: { path: string; backup: string }[];
}

/**
 * Write an exercise's scaffold files.
 *
 * A file AI First generated (for any exercise) that the reader has not edited
 * is replaced with the version this exercise needs: the book's project builds
 * up over a chapter, and later listings replace earlier ones. A file the reader
 * changed is never written over unless `force` is set; it is reported in
 * `kept` so the caller can say so instead of skipping it silently.
 */
export function writeScaffoldFiles(
  root: string,
  step: Step,
  content: Content,
  options: {
    binaryOnly?: boolean;
    generatedFiles?: GeneratedFileStore;
    owner?: string;
    force?: boolean;
    /** The reader's choice for an edited file, by absolute path. */
    choices?: Record<string, EditedFileChoice>;
  } = {},
): ScaffoldReport {
  const report: ScaffoldReport = { written: [], updated: [], kept: [], keptByChoice: [], saved: [] };
  for (const rawFile of step.scaffold?.files ?? []) {
    const file = rawFile as ScaffoldFile;
    if (isAbsolute(file.path) || file.path.split(/[\\/]+/).includes("..")) continue;
    const source = scaffoldFileData(file, content);
    if (!source || (options.binaryOnly && !source.binary)) continue;
    const target = resolve(root, file.path);
    const data = !source.binary && typeof source.data === "string" && !source.data.endsWith("\n")
      ? `${source.data}\n`
      : source.data;
    const expected = Buffer.from(data);
    let updated = false;
    if (existsSync(target)) {
      const existing = readFileSync(target);
      if (existing.equals(expected)) {
        options.generatedFiles?.record(target, options.owner);
        continue;
      }
      const unedited = options.generatedFiles?.matches(target) === true ||
        (!source.binary && isBookVersion(existing.toString("utf8"), content));
      const choice = options.choices?.[target];
      if (!unedited && choice === "keep") {
        report.keptByChoice.push(file.path);
        continue;
      }
      if (!unedited && !options.force && choice !== "replace") {
        report.kept.push(file.path);
        continue;
      }
      if (!unedited) {
        // Never lose the reader's edits: they go beside the file first.
        const backup = backupPath(target);
        copyFileSync(target, backup);
        report.saved.push({ path: file.path, backup });
      }
      updated = true;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    options.generatedFiles?.record(target, options.owner);
    report.written.push(file.path);
    if (updated) report.updated.push(file.path);
  }
  return report;
}

/** Write scaffolds and return the files written (see writeScaffoldFiles). */
export function writeScaffold(
  root: string,
  step: Step,
  content: Content,
  options: { binaryOnly?: boolean; generatedFiles?: GeneratedFileStore; owner?: string; force?: boolean } = {},
): string[] {
  return writeScaffoldFiles(root, step, content, options).written;
}
