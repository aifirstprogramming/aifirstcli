/**
 * The files an exercise writes, for every view that names them without
 * writing anything: Read, Review, `aifirst show` in book mode and
 * `aifirst next`.
 *
 * A read-only view used to name the title-derived file (py-9-02
 * `add_a_fox_enemy.py`), which a project exercise never writes, and to leave
 * out the files a replay only edits (py-9-03, py-10-01, java-12-01). The list
 * here is built from what running the exercise actually touches.
 */

import { posix } from "node:path";
import { exercisePath } from "@aifirst/content";
import type { Example, ReplayStep, Step } from "./content/types";

type LayoutScaffold = NonNullable<Step["scaffold"]> & { projectRoot?: string; responsePath?: string };
type ScaffoldEntry = NonNullable<Step["scaffold"]>["files"][number] & { contentBase64?: string };

function safe(path: string): boolean {
  return !posix.isAbsolute(path) && !path.split(/[\\/]+/).includes("..");
}

/** The exercise's own file, relative to the book workspace. */
export function responseFilePath(example: Example, step: Step): string {
  return exercisePath(example, step);
}

/** The directory scaffold paths are relative to, relative to the book workspace ("" for the root). */
export function projectDirectory(example: Example, step: Step): string {
  const path = responseFilePath(example, step);
  const scaffold = step.scaffold as LayoutScaffold | undefined;
  let directory = posix.dirname(path);
  if (scaffold?.projectRoot && scaffold.responsePath) {
    const depth = posix.dirname(scaffold.responsePath).split(/[\\/]+/).filter((part) => part && part !== ".").length;
    for (let index = 0; index < depth; index++) directory = posix.dirname(directory);
  }
  return directory === "." ? "" : directory;
}

/** The files a step's captured replay writes or edits, in the order it first touches them. */
export function replayChangedFiles(step: Step): string[] {
  const replay = (step as ReplayStep).replay;
  if (!replay) return [];
  const operations = replay.events?.length
    ? replay.events.flatMap((event) => event.type === "operation" ? [event.operation] : [])
    : replay.operations;
  return [...new Set(operations.flatMap((operation) =>
    operation.type === "write" || operation.type === "edit" ? [operation.path.replace(/^\.\//, "")] : []
  ))];
}

/**
 * Every file running this step writes or changes, relative to the book
 * workspace. A replay exercise writes exactly what its replay writes or
 * edits; any other exercise writes its own file and its scaffold.
 */
export function exerciseWrites(example: Example, step: Step): string[] {
  const replayed = replayChangedFiles(step);
  if (replayed.length > 0) return replayed;
  const directory = projectDirectory(example, step);
  const scaffold = (step.scaffold?.files ?? [])
    .filter((file) => safe(file.path))
    .map((file) => directory ? posix.join(directory, file.path) : posix.normalize(file.path));
  return [...new Set([responseFilePath(example, step), ...scaffold])];
}

/** A companion source file shown beside the exercise's own code. */
export interface CompanionFile {
  /** Relative to the book workspace. */
  path: string;
  language: string;
  code: string;
}

function languageOf(path: string): string | undefined {
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".java")) return "java";
  return undefined;
}

/**
 * The other source files this exercise writes from the book: java-8-01
 * writes PlaylistApp.java beside Song.java, java-9-05 WeatherApp.java beside
 * WeatherEntry.java. Only files whose text this exercise brings: a file
 * copied from an earlier exercise was shown there, and a shared project's
 * other files (chapter 6's Maven project) are earlier exercises' code.
 */
export function companionFiles(example: Example, step: Step): CompanionFile[] {
  if (replayChangedFiles(step).length > 0) return [];
  const scaffold = step.scaffold as LayoutScaffold | undefined;
  if (!scaffold) return [];
  // In a project that builds up over a chapter (chapter 6's Maven project,
  // the java-8/ and java-9/ apps), inline scaffold files are usually earlier
  // book state or hidden runners. Show one only when the prompt asks for it
  // by name: java-8-01's PlaylistApp.java, java-9-01's FarmersMarketApp.java.
  const prompt = step.prompt ?? "";
  const directory = projectDirectory(example, step);
  const files: CompanionFile[] = [];
  for (const raw of scaffold.files ?? []) {
    const file = raw as ScaffoldEntry;
    if (!safe(file.path) || file.fromExercise || file.contentBase64 !== undefined || file.content === undefined) continue;
    const language = languageOf(file.path);
    if (!language) continue;
    if (scaffold.projectRoot && !prompt.includes(posix.basename(file.path))) continue;
    files.push({
      path: directory ? posix.join(directory, file.path) : posix.normalize(file.path),
      language,
      code: file.content,
    });
  }
  return files;
}
