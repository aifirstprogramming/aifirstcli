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

/** Trailing-newline differences are not a difference in the code. */
function sameCode(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n").replace(/\n+$/, "") === b.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

/**
 * The scaffold file that is this step's own file, when its captured replay
 * writes the response into the project: py-9-01's `main.py` (the same code),
 * java-11-01's `src/main/java/com/example/finance/Transaction.java` (the file
 * `scaffold.responseFile` names, with its package line). Running such a step
 * wrote a second copy under a title-derived name at the workspace root, which
 * the replay never writes: `save_the_duckling.py`, and a `Transaction.java`
 * with no package (book run 7, py 8.15, java 10.13). Relative to the
 * scaffold's root; undefined for every other step.
 */
export function scaffoldResponseFile(step: Step): { path: string; content: string } | undefined {
  const scaffold = step.scaffold as LayoutScaffold | undefined;
  if (!scaffold || scaffold.projectRoot) return undefined;
  const replayed = new Set(replayChangedFiles(step));
  if (replayed.size === 0) return undefined;
  const inline = (scaffold.files ?? []).filter((file): file is typeof file & { content: string } =>
    safe(file.path) && replayed.has(posix.normalize(file.path)) && typeof file.content === "string");
  const named = scaffold.responseFile
    ? inline.filter((file) => posix.basename(file.path) === scaffold.responseFile)
    : [];
  const match = named.length === 1 ? named[0] : inline.find((file) => sameCode(file.content, step.response));
  return match ? { path: posix.normalize(match.path), content: match.content } : undefined;
}

/** The exercise's own file, relative to the book workspace. */
export function responseFilePath(example: Example, step: Step): string {
  const own = scaffoldResponseFile(step);
  if (!own) return exercisePath(example, step);
  const directory = projectDirectory(example, step);
  return directory ? posix.join(directory, own.path) : own.path;
}

/** The directory scaffold paths are relative to, relative to the book workspace ("" for the root). */
export function projectDirectory(example: Example, step: Step): string {
  const path = exercisePath(example, step);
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

/**
 * Every file `aifirst run` (and `next --run`) writes for this step: what
 * exerciseWrites names, plus the scaffold files it writes without the
 * replay, such as py-9-01's nine generated images (book run 7, py 8.15).
 */
export function runWrites(example: Example, step: Step): string[] {
  const directory = projectDirectory(example, step);
  const scaffold = (step.scaffold?.files ?? [])
    .filter((file) => safe(file.path))
    .map((file) => directory ? posix.join(directory, file.path) : posix.normalize(file.path));
  return [...new Set([...exerciseWrites(example, step), ...scaffold])];
}

/**
 * A list of files for one line of text: a directory holding four or more of
 * them is named once with its count (`assets/ (9 files)`), and the list
 * stops after `limit` entries with how many more there are.
 */
export function fileList(files: string[], limit = 6): string {
  const parent = (file: string) => file.replace(/\\/g, "/").replace(/\/[^/]*$/, "");
  const counts = new Map<string, number>();
  for (const file of files) counts.set(parent(file), (counts.get(parent(file)) ?? 0) + 1);
  // The directory most files share is the workspace or project root, never grouped.
  const root = [...counts].sort((a, b) => a[0].length - b[0].length)[0]?.[0];
  const entries: string[] = [];
  const grouped = new Set<string>();
  for (const file of files) {
    const directory = parent(file);
    const count = counts.get(directory) ?? 0;
    if (directory !== root && count >= 4 && directory !== file) {
      if (!grouped.has(directory)) entries.push(`${directory}/ (${count} files)`);
      grouped.add(directory);
    } else {
      entries.push(file);
    }
  }
  if (entries.length === 1) return entries[0]!;
  return entries.slice(0, limit).join(", ") + (entries.length > limit ? `, and ${entries.length - limit} more` : "");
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
