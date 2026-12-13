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
import { resolveContent } from "./content";
import type { Content, Example, ReplayStep, Step } from "./content/types";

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

/**
 * Why a file is shown beside the exercise's own code:
 * - `book`: the book prints it (a test written alongside, a second listing,
 *   a module of a multi-file project), so it is shown in full;
 * - `carried`: the book's code from an earlier exercise, unchanged (`from`
 *   names it), so it is shown collapsed;
 * - `helper`: not in the book, only used to run it (run_tests.py,
 *   FarmersMarketBookRun.java), so it is shown collapsed and labelled.
 */
export type CompanionRole = "book" | "carried" | "helper";

/** A companion source file shown beside the exercise's own code. */
export interface CompanionFile {
  /** Relative to the book workspace. */
  path: string;
  language: string;
  code: string;
  role: CompanionRole;
  /** The exercise a `carried` file comes from. */
  from?: string;
}

function languageOf(path: string): string | undefined {
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".java")) return "java";
  return undefined;
}

function stem(path: string): string {
  return posix.basename(path).replace(/\.[^.]+$/, "");
}

/** A test file the book prints beside the code it tests (java CB 6-5, py Listing 7-5). */
function isTestFile(path: string): boolean {
  const name = posix.basename(path);
  return /(^|\/)src\/test\//.test(path) || /Tests?\.java$/.test(name) || /^test_.*\.py$|_test\.py$/.test(name);
}

/**
 * The file a step actually launches, when the scaffold provides it: the
 * Python entrypoint (`run_tests.py`), or the class or script the last
 * command runs (`java … EnergyPlaylistDemo`, `python3 main.py`).
 */
function runEntryStem(step: Step): string | undefined {
  if (step.execution.entrypoint) return stem(step.execution.entrypoint);
  const last = step.execution.commands?.at(-1);
  if (!last?.length) return undefined;
  const program = posix.basename(last[0] ?? "");
  if (program === "java") return last.at(-1)?.split(".").at(-1);
  if (/^python/.test(program)) {
    const script = last.slice(1).find((argument) => argument.endsWith(".py"));
    return script ? stem(script) : undefined;
  }
  return undefined;
}

/** Whether `code` uses the class or module named `name`. */
function mentions(code: string, name: string): boolean {
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(code);
}

/** Beyond this many source files, a project replay shows only the files the step changes. */
const MAX_PROJECT_FILES = 8;

/**
 * Every source file a step writes beside its own code, classified for
 * display (book run 7, java 5.1, 6.1, 8.22, 9.6; py 6.1, 7.1). Content marks
 * only some of these (`fromExercise`, `printed`), so the rest is inferred:
 * - the program a run launches instead of the exercise's own file is a run
 *   helper, and so is a file only helpers use (java-9's MarketData);
 * - a test file is the book's (chapter 6 prints each test after its class);
 * - inline text equal to another exercise's response is that exercise's code.
 * Anything else inline is shown as the book's: hiding a book file cost more
 * than showing a helper (book run 7, A3).
 *
 * A replay that writes or edits a project (py-9-0x, py-10-01) has no single
 * response file; its other source files are listed from the scaffold, which
 * holds each file as the step leaves it (py 9.21, 10.19).
 */
export function exerciseCodeFiles(example: Example, step: Step, content?: Content): CompanionFile[] {
  const scaffold = step.scaffold as LayoutScaffold | undefined;
  if (!scaffold) return [];
  const directory = projectDirectory(example, step);
  const at = (path: string) => directory ? posix.join(directory, path) : posix.normalize(path);
  const replayed = replayChangedFiles(step);
  const own = scaffoldResponseFile(step);
  const steps = () => content?.steps ?? resolveContent().content.steps;
  const files: CompanionFile[] = [];
  for (const raw of scaffold.files ?? []) {
    const file = raw as ScaffoldEntry;
    if (!safe(file.path) || file.contentBase64 !== undefined) continue;
    const language = languageOf(file.path);
    if (!language) continue;
    if (replayed.length > 0) {
      // A project replay: the files it writes or edits, other than the one
      // its response is (main.py, level_editor.py), then the modules it
      // builds on unchanged (py-9-03's assets_gen.py, from py-9-02).
      if (file.content === undefined || sameCode(file.content, step.response)) continue;
      if (own && posix.normalize(file.path) === own.path) continue;
      const changed = replayed.includes(file.path.replace(/^\.\//, ""));
      const from = (step as ReplayStep).replay?.initialState?.fromExercise;
      if (changed) files.push({ path: at(file.path), language, code: file.content, role: "book" });
      else if (from) files.push({ path: at(file.path), language, code: file.content, role: "carried", from });
      continue;
    }
    if (file.fromExercise) {
      const code = steps().find((candidate) => candidate.id === file.fromExercise)?.response;
      if (code === undefined) continue;
      files.push({ path: at(file.path), language, code, role: "carried", from: file.fromExercise });
      continue;
    }
    if (file.content === undefined || sameCode(file.content, step.response)) continue;
    const earlier = file.printed ? undefined : steps().find((candidate) => candidate.id !== step.id && sameCode(candidate.response, file.content!));
    files.push({
      path: at(file.path),
      language,
      code: file.content,
      role: earlier ? "carried" : "book",
      ...(earlier ? { from: earlier.id } : {}),
    });
  }
  const order: Record<CompanionRole, number> = { book: 0, carried: 1, helper: 2 };
  const sorted = (list: CompanionFile[]) => list.sort((a, b) => order[a.role] - order[b.role]);
  if (replayed.length > 0) {
    // A large project's unchanged files (java-12-01 builds on all of
    // java-11-02) would bury the files this step changed.
    return sorted(files.length > MAX_PROJECT_FILES ? files.filter((file) => file.role === "book") : files);
  }

  // The program the run launches, when it is not the exercise's own file, is
  // a helper, unless the book prints it.
  const entry = runEntryStem(step);
  const ownStem = stem(responseFilePath(example, step));
  const prompt = step.prompt ?? "";
  const printed = new Set((scaffold.files as ScaffoldEntry[]).filter((file) => file.printed).map((file) => at(file.path)));
  for (const file of files) {
    // A file the prompt asks for by name is the book's even when it is what
    // runs (java-8-01's PlaylistApp.java beside Song.java).
    if (file.role === "book" && entry && entry !== ownStem && stem(file.path) === entry && !printed.has(file.path) &&
      !isTestFile(file.path) && !prompt.includes(posix.basename(file.path))) {
      file.role = "helper";
    }
  }
  // A file that only helpers use is part of the harness (MarketData, used by FarmersMarketBookRun).
  const helpers = files.filter((file) => file.role === "helper");
  if (helpers.length > 0) {
    for (const file of files) {
      if (file.role !== "book" || printed.has(file.path) || isTestFile(file.path)) continue;
      const name = stem(file.path);
      const users = [step.response, ...files.filter((other) => other !== file && other.role !== "helper").map((other) => other.code)];
      if (helpers.some((helper) => mentions(helper.code, name)) && !users.some((code) => mentions(code, name))) file.role = "helper";
    }
  }
  return sorted(files);
}

/**
 * The book files this exercise writes beside its own code, shown in full:
 * java-8-01 writes PlaylistApp.java beside Song.java, java-6-04
 * RestaurantTest.java beside Restaurant.java. Earlier exercises' code and
 * run helpers are left to exerciseCodeFiles' callers that can collapse them,
 * and so are a project replay's files, which a run shows as it writes them.
 */
export function companionFiles(example: Example, step: Step, content?: Content): CompanionFile[] {
  if (replayChangedFiles(step).length > 0) return [];
  return exerciseCodeFiles(example, step, content).filter((file) => file.role === "book");
}

/**
 * The scaffold file a project replay's response is (main.py, level_editor.py),
 * relative to the book workspace; see scaffoldResponseFile.
 */
export function replayResponseFile(example: Example, step: Step): string | undefined {
  return scaffoldResponseFile(step) ? responseFilePath(example, step) : undefined;
}

/**
 * The helper a run launches instead of the exercise's own file
 * (FarmersMarketBookRun.java, run_tests.py), or undefined when the book's
 * code runs itself.
 */
export function runHelperFile(example: Example, step: Step, content?: Content): CompanionFile | undefined {
  const entry = runEntryStem(step);
  if (!entry) return undefined;
  return exerciseCodeFiles(example, step, content).find((file) => file.role === "helper" && stem(file.path) === entry);
}
