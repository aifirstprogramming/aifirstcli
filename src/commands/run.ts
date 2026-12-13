/**
 * `aifirst run <id>` — write the book's code, run it, and record it.
 *
 * This is what "done" means. Writing a file proves nothing; a learner has
 * finished an exercise when its authored compile, test, build, or run check
 * succeeds. Completion is recorded here, on that verified outcome.
 *
 * stdin, in order of preference:
 *   1. the exercise's authored sample, when it reads input
 *   2. the learner's own keyboard, when attached to a real terminal
 *   3. nothing — and for an input-reading exercise that is an error, not a hang
 *
 * An assistant cannot type into a running program (Claude Code's `!` prefix does
 * not attach an interactive stdin), which is exactly why case 1 exists.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { exercisePath, resolve, runCommand } from "@aifirst/content";
import type { Content } from "../content/types";
import { which } from "../agents/util";
import type { Args } from "../cli";
import { boolFlag, formatFlag, numberFlag, stringFlag } from "../cli";
import { resolveContent } from "../content";
import { backupPath, scaffoldFileData, writeScaffoldFiles, type EditedFileChoice } from "../content/scaffold";
import type { Example, Execution, ExecutionMode, Step } from "../content/types";
import { GeneratedFileStore } from "../generatedFiles";
import { scaffoldResponseFile } from "../exerciseFiles";
import { bookFileOwner, normalProjectPath, projectStateAt, safeProjectPath } from "../projectState";
import { preflightDependencies } from "./dependencies";
import type { PythonRuntime } from "../dependencies";
import { withPythonRuntime } from "../dependencies";
import { bookOrderCompare, completesExample, finalResponse } from "../exercises";
import { markIfNew, read as readLog } from "../log/progress";
import { CliError, bold, codeBlock, cyan, dim, explanationBlock, glyph, green, json, out, red, yellow } from "../output";
import { defaultExercisePath } from "../workspace";
import { failedOnlyAssertions, isMaven, javaUtf8Command, mavenCommand, mavenTestSummary, runsMavenTests } from "../maven";
import { runAsyncProcess, type ProcessInput } from "../process";

const PROGRAM_TIMEOUT_MS = 30_000;
const VERIFICATION_TIMEOUT_MS = 180_000;

export function runTimeoutMs(
  args: Args,
  execution?: Execution,
  commandIndex = 0,
  commandCount = 1,
): number | undefined {
  return executionTimeoutMs(boolFlag(args, "no-timeout"), execution, commandIndex, commandCount);
}

function executionTimeoutMs(
  noTimeout: boolean,
  execution?: Execution,
  commandIndex = 0,
  commandCount = 1,
): number | undefined {
  if (noTimeout) return undefined;
  const finalLaunch = execution?.launch && commandIndex === commandCount - 1
    ? execution.launch
    : undefined;
  if (finalLaunch?.surface === "external") return undefined;
  return finalLaunch ? PROGRAM_TIMEOUT_MS : execution ? VERIFICATION_TIMEOUT_MS : PROGRAM_TIMEOUT_MS;
}

/** Trailing-newline differences are not a difference in the code. */
function sameCode(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n").replace(/\n+$/, "") === b.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

/**
 * Which exercise's canonical code is this, if any?
 *
 * Used to tell "the tool wrote this for the previous exercise" from "the learner
 * wrote this themselves". The first is safe to replace; the second is the most
 * valuable thing in the directory.
 */
function canonicalOwner(text: string, content: Content): string | undefined {
  return content.steps.find((s) => sameCode(s.response, text))?.id;
}

/**
 * Where the JUnit console launcher lives.
 *
 * Java test exercises run through it rather than a build tool, so the books need no
 * pom.xml and a learner needs no Maven. It is not bundled: it is a 2.6 MB jar, and
 * fetching it silently at run time would be a surprise. `aifirst doctor` explains how
 * to get it, and running a test exercise without it says so plainly.
 */
export function junitJar(): string {
  return process.env.AIFIRST_JUNIT_JAR ?? join(homedir(), ".aifirst-toolcache", "junit-console.jar");
}

export const JUNIT_URL =
  "https://repo1.maven.org/maven2/org/junit/platform/junit-platform-console-standalone/1.10.2/" +
  "junit-platform-console-standalone-1.10.2.jar";

/**
 * How to run this exercise here.
 *
 * Java needs a compile step whenever the scaffold supplies other sources: the
 * single-file launcher only pulls in siblings on JDK 22 and later, and a learner on
 * an LTS release would otherwise see "cannot find symbol" for code that is right.
 */
export function commandsFor(example: Example, step: Step, file: string, python?: PythonRuntime): string[][] {
  return baseCommandsFor(example, step, file, python)
    .map((command) => javaUtf8Command(mavenCommand(command, step.execution.mode)));
}

function baseCommandsFor(example: Example, step: Step, file: string, python?: PythonRuntime): string[][] {
  if (step.execution.commands?.length) return step.execution.commands;
  const entry = step.execution.entrypoint;
  if (example.language === "java") {
    if (example.kind === "test") {
      const jar = junitJar();
      const cls = file.replace(/\.java$/, "");
      return [
        ["javac", "-cp", `${jar}:.`, "-sourcepath", ".", "-d", "out", file],
        ["java", "-jar", jar, "execute", "-cp", "out", "--select-class", cls, "--details=summary"],
      ];
    }
    const extraSources = (step.scaffold?.files ?? []).some((f) => f.path.endsWith(".java"));
    const runFile = entry ?? file;
    const hasMain = entry !== undefined || /static\s+void\s+main\s*\(/.test(step.response);
    if (!hasMain) return [["javac", "-d", "out", file]];
    if (extraSources) {
      return [
        ["javac", "-d", "out", "-sourcepath", ".", runFile],
        ["java", "-cp", "out", runFile.replace(/\.java$/, "")],
      ];
    }
    return [runCommand("java", runFile) ?? ["java", runFile]];
  }
  // A bare "-" means stdin to Python, but --into - intentionally creates a
  // file with that name. Prefix it so every launcher treats it as a path.
  const runFile = file === "-" ? "./-" : file;
  const command = entry ? ["python3", entry] : (runCommand(example.language, runFile) ?? ["python3", runFile]);
  return [python ? withPythonRuntime(command, python) : command];
}

/**
 * What actually runs, when it is not simply the response file.
 *
 * Scaffolded exercises often run a driver (`run_shelter.py`) or a build
 * (`mvn -q test`) around the reader's file. The "using <file>" line alone named
 * the response file, so a reader saw one file and another one ran. Returns the
 * entrypoint or the command to name, or undefined when the response file runs.
 */
export function runTargetLabel(step: Step, commands: string[][], responsePath: string): string | undefined {
  const file = basename(responsePath);
  const entry = step.execution.entrypoint;
  if (entry) return basename(entry) === file ? undefined : entry;
  if (!step.execution.commands?.length) return undefined;
  const last = commands.at(-1);
  if (!last || last.some((argument) => basename(argument) === file)) return undefined;
  return readableCommand(last);
}

/**
 * A command as a reader would type it: without the flags AI First adds only
 * for readable output (UTF-8 pinning, Maven batch mode, transfer progress and colour).
 */
export function readableCommand(argv: string[]): string {
  const shown: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "-encoding" && argv[index + 1] === "UTF-8") {
      index++;
      continue;
    }
    if (/^-D(?:file|stdout|stderr)\.encoding=UTF-8$/.test(argument)) continue;
    if (isMaven(argv) && (argument === "-B" || argument === "-ntp" || argument === "-Dstyle.color=never")) continue;
    shown.push(argument);
  }
  return shown.join(" ");
}

/** Output to show a learner: a Maven test run is summarised, anything else is as-is. */
export function learnerOutput(step: Step, commands: string[][], output: string): string {
  const testRun = step.execution.mode === "test" ||
    (step.execution.mode === "build" && commands.some(runsMavenTests));
  if (!testRun || !commands.some(isMaven)) return output;
  return mavenTestSummary(output) ?? output;
}

export function executionMode(_example: Example, step: Step): ExecutionMode {
  return step.execution.mode;
}

export function executionSuccessText(mode: ReturnType<typeof executionMode>): string {
  if (mode === "compile") return "compiled clean";
  if (mode === "test") return "tests passed";
  if (mode === "build") return "built clean";
  return "ran clean";
}

/**
 * Whether a failed run is the failure the book asks for (`expectsException`).
 *
 * A program step must have printed output before it threw. A test step must
 * have compiled and run its tests, with assertions failing: a compile error or
 * a build that never reached the tests is a real failure.
 */
export function isDeliberateFailure(
  step: Pick<Step, "expectsException" | "execution">,
  result: { exitCode: number; timedOut: boolean; stdout: string; stderr: string },
): boolean {
  if (step.expectsException !== true || result.exitCode === 0 || result.timedOut) return false;
  if (step.execution.mode === "test") return failedOnlyAssertions(`${result.stdout}\n${result.stderr}`);
  return result.stdout.trim() !== "";
}

/** What a deliberate failure is called on screen. */
export function deliberateFailureText(step: Pick<Step, "execution">): string {
  return step.execution.mode === "test" ? "tests failed as the book intends" : "threw as the book intends";
}

/** Pick the step to run, honouring --step and a step-level id. */
function pickStep(args: Args, example: Example, addressed?: Step): Step {
  const stepNumber = numberFlag(args, "step");
  if (stepNumber !== undefined) {
    const found = example.steps.find((s) => s.index === stepNumber);
    if (!found) {
      throw new CliError(
        `${example.id} has ${example.steps.length} step(s); there is no step ${stepNumber}`,
        "unknown_step",
      );
    }
    return found;
  }
  // A whole multi-step example runs its final step: the steps are progressive,
  // so earlier ones are half-built versions of the same program.
  return addressed ?? finalResponse(example);
}

export interface PreparedExerciseFiles {
  path: string;
  cwd: string;
  wrote: boolean;
  replaced?: string;
  /** Every scaffold file written, new or updated (project-relative). */
  scaffoldFiles: string[];
  /** Unedited AI First files replaced with the version this exercise needs. */
  updatedFiles: string[];
  /** Unedited AI First files removed because this exercise does not use them. */
  removedFiles: string[];
  /**
   * Files the reader edited, left alone although this exercise wanted to change
   * them: `chosen` when the reader picked Keep for it.
   */
  keptFiles: { path: string; reason: "needed" | "obsolete" | "chosen" }[];
  /** The reader's edited copy of the exercise's own file, kept and used instead of the book's. */
  keptResponse?: boolean;
  /** Where the reader's edited copy of the exercise's own file was saved before it was replaced. */
  backup?: string;
  /** The reader's other edited files saved aside before the book's version replaced them. */
  savedFiles?: { path: string; backup: string }[];
  /** Newer book files this earlier exercise replaced with its own versions, or removed (see newerBookFiles). */
  rolledBackFiles?: NewerFile[];
  /**
   * Files of earlier exercises in a shared project that were missing (`added`)
   * or out of date, written so the project is as the book has it at this step.
   */
  restoredFiles?: { path: string; from: string; added: boolean }[];
  /** After going back in a shared project: the exercise to run to return to the latest project. */
  latestStep?: string;
}

/**
 * Lines that tell the reader what preparing an exercise did to files it did
 * not create: updates and removals of AI First's own unedited files, and the
 * reader's edited files it left alone. Each kept file says how to get the
 * book's version, so a build that fails because of it is never a mystery.
 */
export function preparedFileNotices(
  prepared: PreparedExerciseFiles,
  stepId: string,
  options: { learner?: boolean } = {},
): { text: string; warning: boolean }[] {
  const rolledBack = new Map((prepared.rolledBackFiles ?? []).filter((file) => !file.removed).map((file) => [file.path, file.from]));
  const removedNewer = new Map((prepared.rolledBackFiles ?? []).filter((file) => file.removed).map((file) => [file.path, file.addedBy ?? file.from]));
  const restoredPaths = new Set((prepared.restoredFiles ?? []).map((file) => file.path));
  const howToGetTheBook = options.learner
    ? `move your copy aside and run ${stepId} again to get the book's version`
    : `To use the book's version, move your copy aside and run ${stepId} again, or run: aifirst run ${stepId} --force`;
  return [
    ...(prepared.keptResponse
      ? [{ text: `running your version of ${basename(prepared.path)}, not the book's version for ${stepId}`, warning: true }]
      : []),
    ...(prepared.backup
      ? [{ text: `saved your version of ${basename(prepared.path)} as ${basename(prepared.backup)}; ` +
          `${basename(prepared.path)} now holds the book's version for ${stepId}`, warning: true }]
      : []),
    ...(prepared.savedFiles ?? []).map((file) => ({
      text: `saved your version of ${file.path} as ${basename(file.backup)}; it now holds the book's version for ${stepId}`,
      warning: true,
    })),
    ...[...rolledBack].map(([file, from]) => ({
      text: `went back to ${stepId}'s version of ${file} (it held ${from}'s newer version)`,
      warning: true,
    })),
    ...prepared.updatedFiles.filter((file) => !rolledBack.has(file) && !restoredPaths.has(file)).map((file) => ({
      text: `updated ${file} to the book's version for ${stepId}`,
      warning: false,
    })),
    ...(prepared.restoredFiles ?? []).filter((file) => !rolledBack.has(file.path)).map((file) => ({
      text: file.added
        ? `added ${file.path} from ${file.from}, which ${stepId} builds on`
        : `restored ${file.path} to ${file.from}'s version, which ${stepId} builds on`,
      warning: false,
    })),
    ...prepared.removedFiles.map((file) => ({
      text: removedNewer.has(file)
        ? `removed ${file} (added by ${removedNewer.get(file)}, after ${stepId})`
        : `removed ${file} (not part of ${stepId})`,
      warning: removedNewer.has(file),
    })),
    ...prepared.keptFiles.map(({ path, reason }) => ({
      text: reason === "needed"
        ? `kept your edits to ${path}; ${stepId} uses the book's version of it. ${howToGetTheBook}`
        : reason === "chosen"
          ? `kept your edits to ${path}, as you chose; ${stepId} was written for the book's version`
          : `kept your edits to ${path}, although ${stepId} does not use it. If it stops the build, move it out of the project.`,
      warning: true,
    })),
    ...(prepared.rolledBackFiles?.length
      ? [{
          text: `the project is now as the book has it at ${stepId}` +
            (prepared.latestStep ? `; run ${prepared.latestStep} again to return to the latest project` : ""),
          warning: true,
        }]
      : []),
  ];
}

/** The update/remove/keep lists for `--format json`, omitting empty ones. */
export function preparedFilesJson(prepared: PreparedExerciseFiles): Record<string, unknown> {
  return {
    ...(prepared.updatedFiles.length > 0 ? { updated: prepared.updatedFiles } : {}),
    ...(prepared.removedFiles.length > 0 ? { removed: prepared.removedFiles } : {}),
    ...(prepared.keptFiles.length > 0 ? { kept: prepared.keptFiles } : {}),
    ...(prepared.keptResponse ? { keptResponse: true } : {}),
    ...(prepared.backup ? { backup: prepared.backup } : {}),
    ...(prepared.savedFiles?.length ? { saved: prepared.savedFiles } : {}),
    ...(prepared.rolledBackFiles?.length ? { rolledBack: prepared.rolledBackFiles } : {}),
    ...(prepared.restoredFiles?.length ? { restored: prepared.restoredFiles } : {}),
    ...(prepared.latestStep ? { latestStep: prepared.latestStep } : {}),
  };
}

/** Print preparedFileNotices: dim for routine changes, yellow for kept edits. */
export function printPreparedFileNotices(
  prepared: PreparedExerciseFiles,
  stepId: string,
  options: { learner?: boolean } = {},
): void {
  for (const notice of preparedFileNotices(prepared, stepId, options)) {
    out(notice.warning ? `  ${yellow(glyph.todo)} ${notice.text}` : dim(`  ${notice.text}`));
  }
}

export interface ExerciseRunOptions {
  runtime?: PythonRuntime;
  /** False to run without recording progress (the reader's files launched as they are). */
  record?: boolean;
  inputMode?: "authored-sample" | "reader";
  noTimeout?: boolean;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onInputReady?: (input: ProcessInput) => void;
}

export interface ExerciseRunResult {
  ok: boolean;
  deliberate: boolean;
  recorded: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  timedOutAfterMs?: number;
  commands: string[][];
  /** The command that failed, when one did (a compile before the run, say). */
  failedCommand?: string[];
  aborted: boolean;
}

export interface PrepareOptions {
  into?: string;
  force?: boolean;
  generatedFiles?: GeneratedFileStore;
  /**
   * What to do when the exercise's own file holds the reader's edits: keep
   * and use them, or save them beside the file and write the book's
   * version. Without either (and without `force`) preparing refuses.
   */
  editedResponse?: EditedFileChoice;
  /**
   * The reader's choice for other edited files the exercise needs (its
   * scaffold files), by absolute path; see editedNeededFiles. Without one the
   * file is kept and reported.
   */
  editedFiles?: Record<string, EditedFileChoice>;
  /**
   * Go back to this earlier step although later exercises' newer book files
   * are in the project (see newerBookFiles). Without it (or `force`)
   * preparing refuses rather than roll a cumulative project back.
   */
  goBack?: boolean;
}

/** Safely materialize an exercise without executing or recording it. */
export function prepareExerciseFiles(
  content: Content,
  example: Example,
  step: Step,
  options: PrepareOptions = {},
): PreparedExerciseFiles {
  const body = step.response.endsWith("\n") ? step.response : step.response + "\n";
  const { path, projectRoot, scaffold } = exerciseLayout(example, step, options.into);
  const generatedFiles = options.generatedFiles ?? new GeneratedFileStore();

  const edited = editedResponseFile(content, example, step, { into: path, generatedFiles }) !== undefined;
  const editedChoice = edited ? options.editedResponse ?? (options.force ? "replace" : undefined) : undefined;
  if (edited && !editedChoice) throw editedResponseError(path);
  const rolledBackFiles = newerBookFiles(content, example, step, { into: path, generatedFiles });
  if (rolledBackFiles.length > 0 && !options.goBack && !options.force) {
    throw olderStepError(step, rolledBackFiles, latestProjectExercise(content, example, step, rolledBackFiles, generatedFiles, path));
  }
  for (const cleanPath of scaffold?.clean ?? []) {
    if (!safeProjectPath(cleanPath)) throw new CliError(`Unsafe project cleanup path ${cleanPath}`, "unsafe_path");
  }

  if (scaffold?.projectRoot) {
    return prepareProjectFiles(content, example, step, options, {
      path,
      projectRoot,
      scaffold,
      body,
      editedChoice,
      rolledBackFiles,
      generatedFiles,
    });
  }

  const display = (target: string) => relative(projectRoot, target).split("\\").join("/");
  const removedFiles: string[] = [];
  const keptFiles: PreparedExerciseFiles["keptFiles"] = [];

  // `clean` names files that do not belong in this exercise's version of the
  // project. AI First's own unedited files (from any exercise) are removed; a
  // file the reader changed is never deleted, only reported.
  for (const cleanPath of scaffold?.clean ?? []) {
    const target = resolvePath(projectRoot, cleanPath);
    if (!existsSync(target)) continue;
    if (target === path) continue;
    if (!generatedFiles.matches(target)) {
      keptFiles.push({ path: display(target), reason: "obsolete" });
      continue;
    }
    unlinkSync(target);
    generatedFiles.forget(target);
    removedFiles.push(display(target));
  }

  // When the response is one of the project's files, the scaffold writes it,
  // as the book has it (java-11-01's Transaction.java with its package line);
  // a separate response file would be a stray copy (book run 7, java 10.13).
  const own = scaffoldResponseFile(step);
  const ownPath = own && resolvePath(projectRoot, own.path) === path ? own.path : undefined;
  const response = ownPath
    ? { wrote: false }
    : writeResponseFile(content, example, path, body, editedChoice, generatedFiles);
  const scaffoldReport = writeScaffoldFiles(projectRoot, step, content, {
    generatedFiles,
    owner: example.id,
    force: options.force,
    choices: ownPath && editedChoice ? { ...options.editedFiles, [path]: editedChoice } : options.editedFiles,
  });
  if (ownPath) {
    response.wrote = scaffoldReport.written.includes(ownPath);
    const saved = scaffoldReport.saved.find((file) => file.path === ownPath);
    if (saved) Object.assign(response, { backup: saved.backup });
    scaffoldReport.saved = scaffoldReport.saved.filter((file) => file.path !== ownPath);
    scaffoldReport.kept = scaffoldReport.kept.filter((file) => file !== ownPath);
    scaffoldReport.keptByChoice = scaffoldReport.keptByChoice.filter((file) => file !== ownPath);
  }
  keptFiles.push(...scaffoldReport.kept.map((file) => ({ path: file, reason: "needed" as const })));
  keptFiles.push(...scaffoldReport.keptByChoice.map((file) => ({ path: file, reason: "chosen" as const })));
  return {
    path,
    cwd: projectRoot,
    ...response,
    scaffoldFiles: scaffoldReport.written.filter((file) => file !== ownPath),
    updatedFiles: scaffoldReport.updated.filter((file) => file !== ownPath),
    removedFiles,
    keptFiles,
    ...(editedChoice === "keep" ? { keptResponse: true } : {}),
    ...(scaffoldReport.saved.length > 0 ? { savedFiles: scaffoldReport.saved } : {}),
    ...(rolledBackFiles.length > 0 ? { rolledBackFiles } : {}),
  };
}

/** Write the exercise's own file, unless the reader chose to keep their version. */
function writeResponseFile(
  content: Content,
  example: Example,
  path: string,
  body: string,
  editedChoice: EditedFileChoice | undefined,
  generatedFiles: GeneratedFileStore,
): { wrote: boolean; replaced?: string; backup?: string } {
  if (editedChoice === "keep") {
    // The reader chose to run their own version; it stays exactly as it is.
    return { wrote: false };
  }
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    generatedFiles.record(path, example.id);
    return { wrote: true };
  }
  const existing = readFileSync(path, "utf8");
  if (sameCode(existing, body)) {
    // Already exactly this exercise's code.
    generatedFiles.record(path, example.id);
    return { wrote: false };
  }
  const previous = canonicalOwner(existing, content);
  let backup: string | undefined;
  if (editedChoice === "replace") {
    // Never lose the reader's edits: they go beside the file first.
    backup = backupPath(path);
    copyFileSync(path, backup);
  }
  writeFileSync(path, body);
  generatedFiles.record(path, example.id);
  return { wrote: true, ...(previous ? { replaced: previous } : {}), ...(backup ? { backup } : {}) };
}

/**
 * Prepare an exercise of a shared project: write the whole project as the
 * book has it at this step (see projectStateAt), not only this exercise's
 * files. AI First's own unedited files are written or removed to match; the
 * reader's edited files are kept and reported (or saved aside, by choice).
 * Going back to an earlier step and running the latest one again both land
 * on that step's complete project (java r3 6.21b).
 */
function prepareProjectFiles(
  content: Content,
  example: Example,
  step: Step,
  options: PrepareOptions,
  context: {
    path: string;
    projectRoot: string;
    scaffold: ExerciseScaffold;
    body: string;
    editedChoice: EditedFileChoice | undefined;
    rolledBackFiles: NewerFile[];
    generatedFiles: GeneratedFileStore;
  },
): PreparedExerciseFiles {
  const { path, projectRoot, scaffold, body, editedChoice, rolledBackFiles, generatedFiles } = context;
  const display = (target: string) => relative(projectRoot, target).split("\\").join("/");
  const state = projectStateAt(content, example, step, display(path))!;
  const goingBack = rolledBackFiles.length > 0;
  const newer = new Set(rolledBackFiles.map((file) => file.path));
  const stepScaffold = (scaffold.files ?? [])
    .filter((file) => safeProjectPath(file.path))
    .map((file) => normalProjectPath(file.path));
  const cleanList = new Set((scaffold.clean ?? []).map(normalProjectPath));
  const removedFiles: string[] = [];
  const keptFiles: PreparedExerciseFiles["keptFiles"] = [];
  const handled = new Set<string>();

  // Files AI First wrote that the project does not have at this step: later
  // exercises' files when going back, and anything `clean` takes out.
  for (const record of generatedFiles.recordsUnder(projectRoot)) {
    const shown = display(record.path);
    if (state.files.has(shown) || record.path === path) continue;
    if (!state.known.has(shown) && record.owner !== example.id && !cleanList.has(shown)) continue;
    handled.add(shown);
    if (!existsSync(record.path)) {
      generatedFiles.forget(record.path);
    } else if (generatedFiles.matches(record.path)) {
      unlinkSync(record.path);
      generatedFiles.forget(record.path);
      removedFiles.push(shown);
    } else if (goingBack || cleanList.has(shown)) {
      keptFiles.push({ path: shown, reason: "obsolete" });
    }
  }
  for (const cleanPath of cleanList) {
    const target = resolvePath(projectRoot, cleanPath);
    if (handled.has(cleanPath) || state.files.has(cleanPath) || target === path || !existsSync(target)) continue;
    keptFiles.push({ path: cleanPath, reason: "obsolete" });
  }

  const response = writeResponseFile(content, example, path, body, editedChoice, generatedFiles);

  const scaffoldFiles: string[] = [];
  const updatedFiles: string[] = [];
  const savedFiles: { path: string; backup: string }[] = [];
  const restoredFiles: { path: string; from: string; added: boolean }[] = [];
  // This exercise's scaffold first, in its order, then the rest of the project.
  const ordered = [
    ...stepScaffold.map((file) => state.files.get(file)).filter((file) => file !== undefined),
    ...[...state.files.values()].filter((file) => !stepScaffold.includes(file.path)),
  ];
  for (const file of ordered) {
    const target = resolvePath(projectRoot, file.path);
    if (target === path) continue;
    const ofThisStep = stepScaffold.includes(file.path);
    const expected = Buffer.from(file.data);
    let existed = false;
    if (existsSync(target)) {
      const existing = readFileSync(target);
      if (existing.equals(expected)) {
        generatedFiles.record(target, file.from);
        continue;
      }
      existed = true;
      const unedited = generatedFiles.matches(target) ||
        (!file.binary && bookFileOwner(existing.toString("utf8"), content) !== undefined);
      const choice = options.editedFiles?.[target];
      if (!unedited) {
        if (choice === "keep") {
          keptFiles.push({ path: file.path, reason: "chosen" });
          continue;
        }
        if (choice !== "replace" && !options.force) {
          // Another exercise's file the reader made their own is theirs; it
          // is reported only where this step depends on it.
          if (ofThisStep || goingBack) keptFiles.push({ path: file.path, reason: "needed" });
          continue;
        }
        // Never lose the reader's edits: they go beside the file first.
        const backup = backupPath(target);
        copyFileSync(target, backup);
        savedFiles.push({ path: file.path, backup });
      }
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data);
    generatedFiles.record(target, file.from);
    if (ofThisStep) {
      scaffoldFiles.push(file.path);
      if (existed) updatedFiles.push(file.path);
    } else if (!newer.has(file.path)) {
      restoredFiles.push({ path: file.path, from: file.from, added: !existed });
    }
  }

  const latestStep = goingBack ? latestProjectExercise(content, example, step, rolledBackFiles, generatedFiles, path) : undefined;
  return {
    path,
    cwd: projectRoot,
    ...response,
    scaffoldFiles,
    updatedFiles,
    removedFiles,
    keptFiles,
    ...(editedChoice === "keep" ? { keptResponse: true } : {}),
    ...(savedFiles.length > 0 ? { savedFiles } : {}),
    ...(goingBack ? { rolledBackFiles } : {}),
    ...(restoredFiles.length > 0 ? { restoredFiles } : {}),
    ...(latestStep ? { latestStep } : {}),
  };
}

/**
 * The exercise to run again to return to the latest project after going back
 * to `step`: the latest, in book order, of the exercises whose newer files are
 * in the project now. Running it (or any later exercise) writes that step's
 * complete project.
 */
export function latestProjectExercise(
  content: Content,
  example: Example,
  step: Step,
  newer: { from: string }[],
  generatedFiles = new GeneratedFileStore(),
  into?: string,
): string | undefined {
  const later = bookOrderCompare(content);
  const candidates = new Set(newer.map((file) => file.from));
  const { projectRoot, scaffold } = exerciseLayout(example, step, into);
  if (scaffold?.projectRoot) {
    const members = new Set(projectStateAt(content, example, step)?.members ?? []);
    for (const record of generatedFiles.recordsUnder(projectRoot)) {
      if (record.owner && members.has(record.owner) && later(record.owner, example.id) > 0) candidates.add(record.owner);
    }
    const reached = furthestCompleted(content, members, example.id);
    if (reached) candidates.add(reached);
  }
  return [...candidates].sort(later).at(-1);
}

/**
 * The furthest of a project's exercises after `after` that the reader has
 * completed. After going back and running forward again, the files only show
 * the step last run (java-12-04), and "the latest step" then stopped short of
 * the java-12-06 the project had reached (book run 7, java R.3).
 */
export function furthestCompleted(content: Content, members: Iterable<string>, after: string): string | undefined {
  const later = bookOrderCompare(content);
  const log = readLog();
  return [...members]
    .filter((id) => later(id, after) > 0 && log.exercises[id]?.status === "done")
    .sort(later)
    .at(-1);
}

/**
 * Said before a program that opens its own window runs: the window holds the
 * terminal until it is closed, and `aifirst run` gave no hint of that while
 * `next --run` did (book run 7, py 8.14).
 */
export function printWindowHint(step: Step): void {
  if (step.execution.launch?.surface !== "external") return;
  out();
  out(`  ${cyan(glyph.arrow)} Opening the program window… close it to finish.`);
}

type ExerciseScaffold = NonNullable<Step["scaffold"]> & { projectRoot?: string; responsePath?: string; clean?: string[] };

/** Where an exercise's own file goes, and the project root its scaffold paths are relative to. */
function exerciseLayout(
  example: Example,
  step: Step,
  into?: string,
): { path: string; projectRoot: string; scaffold: ExerciseScaffold | undefined } {
  const path = resolvePath(into ?? exercisePath(example, step));
  const scaffold = step.scaffold as ExerciseScaffold | undefined;
  // The response is one of the project's own files (py-9-01 main.py, java-11-01
  // src/main/java/…/Transaction.java): the project root is above it.
  const own = scaffoldResponseFile(step);
  const responseDirectory = scaffold?.responsePath
    ? dirname(scaffold.responsePath)
    : own && path.split(sep).join("/").endsWith(`/${own.path}`) ? dirname(own.path) : ".";
  const projectRoot = scaffold?.projectRoot || responseDirectory !== "."
    ? resolvePath(dirname(path), ...responseDirectory.split(/[\\/]+/).filter((part) => part && part !== ".").map(() => ".."))
    : dirname(path);
  return { path, projectRoot, scaffold };
}

/** A later exercise's file going back would replace (or, `removed`, delete). */
export interface NewerFile {
  path: string;
  from: string;
  removed?: boolean;
  /** For a removed file: the exercise that first wrote it, which `from` (its last writer) may not be (java 6.3). */
  addedBy?: string;
}

/**
 * Files this exercise would replace with an OLDER book version: each holds,
 * unedited, the output of an exercise that comes later in the book. Re-running
 * an earlier checkpoint of a cumulative project (java-6-03 after 6-15) rolled
 * those back while later files stayed, and the build broke (java r3 6.21).
 * In a shared project this covers every file of the project at this step,
 * and later exercises' files going back would remove. Paths are
 * project-relative; `from` is the later exercise.
 */
export function newerBookFiles(
  content: Content,
  example: Example,
  step: Step,
  options: { into?: string; generatedFiles?: GeneratedFileStore } = {},
): NewerFile[] {
  const { path, projectRoot, scaffold } = exerciseLayout(example, step, options.into);
  const generatedFiles = options.generatedFiles ?? new GeneratedFileStore();
  const later = bookOrderCompare(content);
  const display = (target: string) => relative(projectRoot, target).split("\\").join("/");
  const ownerOf = (target: string, text: string | undefined) =>
    generatedFiles.ownerOf(target) ?? (text === undefined ? undefined : bookFileOwner(text, content));
  const isNewer = (owner: string | undefined) => owner !== undefined && owner !== example.id && later(owner, example.id) > 0;

  if (scaffold?.projectRoot) {
    const state = projectStateAt(content, example, step, display(path))!;
    const newer: NewerFile[] = [];
    for (const file of state.files.values()) {
      const target = resolvePath(projectRoot, file.path);
      if (!existsSync(target)) continue;
      const existing = readFileSync(target);
      if (existing.equals(Buffer.from(file.data))) continue;
      const text = file.binary ? undefined : existing.toString("utf8");
      if (text !== undefined && typeof file.data === "string" && sameCode(text, file.data)) continue;
      // Only AI First's own unedited files; the reader's edits are asked about separately.
      const bookOwner = text === undefined ? undefined : bookFileOwner(text, content);
      if (!generatedFiles.matches(target) && !bookOwner) continue;
      const owner = ownerOf(target, text);
      if (isNewer(owner)) newer.push({ path: file.path, from: owner! });
    }
    for (const record of generatedFiles.recordsUnder(projectRoot)) {
      const shown = display(record.path);
      if (state.files.has(shown) || record.path === path || !state.known.has(shown)) continue;
      if (!existsSync(record.path) || !generatedFiles.matches(record.path)) continue;
      if (isNewer(record.owner)) {
        const addedBy = state.creators.get(shown);
        newer.push({ path: shown, from: record.owner!, removed: true, ...(addedBy && addedBy !== record.owner ? { addedBy } : {}) });
      }
    }
    return newer;
  }

  const targets: { target: string; text: string; shown: string }[] = [
    { target: path, text: step.response, shown: display(path) },
  ];
  for (const file of scaffold?.files ?? []) {
    if (isAbsolute(file.path) || file.path.split(/[\\/]+/).includes("..")) continue;
    const source = scaffoldFileData(file, content);
    if (!source || source.binary || typeof source.data !== "string") continue;
    const target = resolvePath(projectRoot, file.path);
    // py-9-01's own file is also one of its scaffold files: one entry, or the
    // guard counted "6 newer files" and listed main.py twice (book run 7, py R.1).
    if (targets.some((known) => known.target === target)) continue;
    targets.push({ target, text: source.data, shown: file.path });
  }
  const newer: { path: string; from: string }[] = [];
  for (const { target, text, shown } of targets) {
    if (!existsSync(target)) continue;
    const existing = readFileSync(target, "utf8");
    if (sameCode(existing, text)) continue;
    const bookStep = canonicalOwner(existing, content);
    // Only AI First's own unedited files; the reader's edits are asked about separately.
    if (!generatedFiles.matches(target) && !bookStep) continue;
    const owner = generatedFiles.ownerOf(target) ?? content.steps.find((candidate) => candidate.id === bookStep)?.exampleId;
    if (isNewer(owner)) newer.push({ path: shown, from: owner! });
  }
  return newer;
}

/**
 * The reader's edited copies of files this exercise needs besides its own
 * file (its scaffold files): each exists, differs from the version this
 * exercise needs, and is neither AI First's unedited output nor a book
 * version. Absolute paths; the learner asks Keep or Use the book's version
 * for each instead of only reporting it.
 */
export function editedNeededFiles(
  content: Content,
  example: Example,
  step: Step,
  options: { into?: string; generatedFiles?: GeneratedFileStore } = {},
): string[] {
  const { path, projectRoot, scaffold } = exerciseLayout(example, step, options.into);
  const generatedFiles = options.generatedFiles ?? new GeneratedFileStore();
  const edited: string[] = [];
  for (const file of scaffold?.files ?? []) {
    if (!safeProjectPath(file.path)) continue;
    const source = scaffoldFileData(file, content);
    if (!source) continue;
    const target = resolvePath(projectRoot, file.path);
    if (target === path || !existsSync(target)) continue;
    const existing = readFileSync(target);
    if (source.binary) {
      if (existing.equals(Buffer.from(source.data))) continue;
    } else if (sameCode(existing.toString("utf8"), source.data as string)) {
      continue;
    }
    if (generatedFiles.matches(target)) continue;
    if (!source.binary && bookFileOwner(existing.toString("utf8"), content) !== undefined) continue;
    edited.push(target);
  }
  return edited;
}

function olderStepError(step: Step, newer: NewerFile[], latest?: string): CliError {
  const back = latest ?? [...new Set(newer.map((file) => file.from))].join(", ");
  return new CliError(olderStepSummary(step.id, newer), "older_step",
    `Newer files: ${newer.map((file) => `${file.path} (from ${file.from})`).join(", ")}. ` +
      `Keep the latest project and read this step with: aifirst show ${step.id}. ` +
      `To go back to it anyway: aifirst run ${step.id} --force (then run ${back} again to return).`,
    { newer },
  );
}

/** "java-6-03 is an earlier step: going back replaces 4 newer files … and removes 9 …". */
export function olderStepSummary(stepId: string, newer: NewerFile[]): string {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const replaced = newer.filter((file) => !file.removed).length;
  const removed = newer.length - replaced;
  const parts = [
    ...(replaced > 0
      ? [`replaces ${plural(replaced, "newer file")} with the version${replaced === 1 ? "" : "s"} from ${stepId}`]
      : []),
    ...(removed > 0 ? [`removes ${plural(removed, "file")} later exercises added`] : []),
  ];
  return `${stepId} is an earlier step: going back ${parts.join(" and ")}`;
}

/**
 * The exercise's own file, when it holds the reader's edits: it exists, is not
 * this exercise's code, is no exercise's book version, and is not a file AI
 * First wrote and nobody changed since. Undefined when preparing may write it.
 */
export function editedResponseFile(
  content: Content,
  example: Example,
  step: Step,
  options: { into?: string; generatedFiles?: GeneratedFileStore } = {},
): string | undefined {
  const path = resolvePath(options.into ?? exercisePath(example, step));
  if (!existsSync(path)) return undefined;
  const existing = readFileSync(path, "utf8");
  if (sameCode(existing, step.response) || canonicalOwner(existing, content)) return undefined;
  const own = scaffoldResponseFile(step);
  if (own && sameCode(existing, own.content)) return undefined;
  return (options.generatedFiles ?? new GeneratedFileStore()).matches(path) ? undefined : path;
}

export { backupPath };

function editedResponseError(path: string): CliError {
  return new CliError(
    `${path} already exists with different contents`,
    "file_exists",
    `That looks like your own work, so it was left alone. To run the book's version, run it again ` +
      `with --force (your copy is saved as ${basename(backupPath(path))}), or write this exercise ` +
      `somewhere else with --into <file>.`,
  );
}

/**
 * Whether a step's program takes the reader's keyboard when a terminal is
 * available: one that reads input, or one that opens its own window. A
 * windowed program may read input that the content never samples (the py ch10
 * level editor saves through input()), so it never gets an empty stdin.
 */
export function readsReaderInput(step: Pick<Step, "execution" | "interactive">): boolean {
  return step.interactive === true || step.execution.launch?.surface === "external";
}

/** Execute already-prepared exercise files with either deterministic or reader-provided input. */
export async function executePreparedExercise(
  example: Example,
  step: Step,
  prepared: PreparedExerciseFiles,
  options: ExerciseRunOptions = {},
): Promise<ExerciseRunResult> {
  const commands = commandsFor(example, step, basename(prepared.path), options.runtime);
  const command = commands[0];
  if (!command) {
    throw new CliError(
      `Don't know how to run ${example.language} exercises`,
      "unsupported_language",
      `The file is written at ${prepared.path}; run it yourself, then: aifirst done ${example.id}`,
    );
  }
  const usesJunitLauncher = commands.some((candidate) => candidate.includes(junitJar()));
  if (usesJunitLauncher && !existsSync(junitJar())) {
    throw new CliError(
      `${example.id} is a JUnit test and the JUnit launcher is not installed`,
      "missing_junit",
      `Fetch it once, then run this again:\n` +
        `    mkdir -p ${dirname(junitJar())}\n` +
        `    curl -sSLo ${junitJar()} ${JUNIT_URL}`,
    );
  }
  if (!which(command[0])) {
    throw new CliError(
      `${command[0]} is not installed`,
      "missing_runtime",
      example.language === "java"
        ? `Install a JDK (11 or newer) to run Java exercises. The file is written at ${prepared.path}.`
        : `Install Python 3 to run Python exercises. The file is written at ${prepared.path}.`,
    );
  }

  let stdout = "";
  let stderr = "";
  let exitCode = 0;
  let timedOut = false;
  let timedOutAfterMs: number | undefined;
  let aborted = false;
  let ranProgram = false;
  let failedCommand: string[] | undefined;

  for (let index = 0; index < commands.length; index++) {
    const argv = commands[index]!;
    const last = index === commands.length - 1;
    const readerInput = last && readsReaderInput(step) && options.inputMode === "reader";
    const timeoutMs = readerInput
      ? undefined
      : executionTimeoutMs(Boolean(options.noTimeout), step.execution, index, commands.length);
    const result = await runAsyncProcess(argv, {
      cwd: prepared.cwd,
      // Unbuffered Python output reaches the reader as it is printed (a
      // countdown counts down, a windowed program's console text appears while
      // the window is open) instead of all at once when the program exits.
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdin: readerInput
        ? options.onInputReady ? "interactive" : "inherit"
        : last && step.stdin !== undefined
          ? step.stdin
          : "ignore",
      timeoutMs,
      signal: options.signal,
      onStdout: options.onStdout,
      onStderr: options.onStderr,
      onInputReady: readerInput ? options.onInputReady : undefined,
    });
    stdout += result.stdout;
    stderr += result.stderr;
    exitCode = result.exitCode;
    timedOut = result.timedOut;
    aborted = result.aborted;
    if (timedOut) timedOutAfterMs = timeoutMs;
    ranProgram = last;
    if (exitCode !== 0 || timedOut || aborted) {
      if (!aborted) failedCommand = argv;
      break;
    }
  }

  const deliberate = ranProgram && isDeliberateFailure(step, { exitCode, timedOut, stdout, stderr });
  // A windowed app with no quit control (PocketCFO) is closed by stopping it
  // from Learn. Once its build steps succeeded and it launched, that is the
  // reader finishing with the program, not a failure (book run java 11.3).
  const closedByReader = aborted && ranProgram && step.execution.launch?.surface === "external";
  const ok = closedByReader || (!aborted && (exitCode === 0 || deliberate));
  // Only a clean run records progress, and only the final step of a multi-step
  // example finishes it; earlier steps are half-built versions of the program.
  const recorded = ok && completesExample(step) && options.record !== false ? markIfNew(example.id, { via: "run" }) !== null : false;
  return {
    ok,
    deliberate,
    recorded,
    stdout,
    stderr,
    exitCode,
    timedOut,
    ...(timedOutAfterMs === undefined ? {} : { timedOutAfterMs }),
    commands,
    ...(failedCommand ? { failedCommand } : {}),
    aborted,
  };
}

export async function run(args: Args): Promise<void> {
  const format = formatFlag(args, ["text", "json"]);
  const id = args.positionals[0];
  if (!id) {
    throw new CliError("run needs an exercise id", "missing_argument", "Try: aifirst run py-1-01");
  }

  const { content } = resolveContent();
  const hit = resolve(id, content);
  const example = hit.example;
  const step = pickStep(args, example, hit.kind === "step" ? hit.step : undefined);

  const into = stringFlag(args, "into");
  const destination = into ?? defaultExercisePath(content, example, step);
  const retryCommand = [
    "aifirst run",
    step.id,
    "--yes",
    ...(into ? ["--into", JSON.stringify(into)] : []),
    ...(boolFlag(args, "force") ? ["--force"] : []),
    ...(format === "json" ? ["--format json"] : []),
  ].join(" ");
  const dependencyReport = await preflightDependencies(args, example, step, format, retryCommand);

  const prepared = prepareExerciseFiles(content, example, step, {
    into: destination,
    force: boolFlag(args, "force"),
  });
  const { path, cwd, wrote, replaced, scaffoldFiles } = prepared;
  const body = step.response.endsWith("\n") ? step.response : step.response + "\n";

  const mode = executionMode(example, step);
  // Whatever happened above, the file about to run must hold this exercise's code.
  //
  // Recording a pass for a stale file is the one failure this command must not
  // have -- a learner banking a green tick for code that never ran is worse than
  // any error message. Before 0.3.1, `--force` skipped the refusal without writing,
  // so a previous exercise's file ran and was recorded as this one passing.
  const onDisk = readFileSync(path, "utf8");
  const projectVersion = scaffoldResponseFile(step)?.content;
  if (!sameCode(onDisk, body) && !(projectVersion !== undefined && sameCode(onDisk, projectVersion))) {
    throw new CliError(
      `${path} does not contain ${step.id}'s code, so running it would prove nothing`,
      "stale_file",
      `Write it first: aifirst run ${step.id} --force`,
    );
  }

  if (step.interactive && step.stdin === undefined && !process.stdin.isTTY) {
    throw new CliError(
      `${step.id} reads input and has no sample, and there is no terminal attached`,
      "needs_interactive_run",
      `Ask the learner to run it themselves: aifirst run ${step.id}`,
    );
  }
  const readerInput = format === "text" && readsReaderInput(step) && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const renderPrepared = (showAuthoredInput: boolean) => {
    out();
    out(`  ${wrote ? green(glyph.done) : dim(glyph.done)} ${wrote ? "wrote" : "using"} ${bold(path)}  ${dim(step.id)}`);
    const target = runTargetLabel(step, commandsFor(example, step, basename(path), dependencyReport.runtime), path);
    if (target) out(dim(`  runs ${target}`));
    const wentBack = prepared.rolledBackFiles?.some((file) => resolvePath(cwd, file.path) === path) === true;
    if (replaced && !wentBack) {
      out(dim(`  replaced ${replaced}'s code, which this exercise builds on`));
    }
    const newScaffoldFiles = scaffoldFiles.filter((file) => !prepared.updatedFiles.includes(file));
    if (newScaffoldFiles.length > 0) {
      out(dim(`  also wrote ${newScaffoldFiles.join(", ")} — the code this exercise needs around it`));
    }
    printPreparedFileNotices(prepared, step.id);
    if (showAuthoredInput && step.stdin !== undefined) {
      out(dim(`  input: ${JSON.stringify(step.stdin)}`));
    }

    out();
    out(`  ${cyan("Code")} ${dim(`(${example.language})`)}`);
    out(codeBlock(step.response));
  };
  if (readerInput) {
    renderPrepared(false);
    printWindowHint(step);
    out();
    out(`  ${cyan("Interactive output")}`);
    out();
  } else if (format === "text") {
    printWindowHint(step);
  }
  const executed = await executePreparedExercise(example, step, prepared, {
    runtime: dependencyReport.runtime,
    inputMode: readerInput ? "reader" : "authored-sample",
    noTimeout: boolFlag(args, "no-timeout"),
    onStdout: readerInput ? (chunk) => process.stdout.write(chunk) : undefined,
    onStderr: readerInput ? (chunk) => process.stderr.write(chunk) : undefined,
  });
  const { stdout, stderr, exitCode, timedOut, timedOutAfterMs, deliberate, ok, recorded, commands, failedCommand } = executed;
  const output = learnerOutput(step, commands, `${stdout}${stderr}`).replace(/\n$/, "");

  // Only the final step of a multi-step example records it (see executePreparedExercise).
  const final = completesExample(step);

  if (format === "json") {
    json({
      exerciseId: example.id,
      stepId: step.id,
      path,
      wrote,
      ran: {
        ok,
        exitCode,
        timedOut,
        stdout,
        stderr,
        commands: commands.map((c) => c.join(" ")),
        ...(failedCommand ? { failedCommand: failedCommand.join(" ") } : {}),
      },
      execution: {
        mode,
        ok,
        commands: commands.map((c) => c.join(" ")),
        ...(step.execution.launch ? { launch: step.execution.launch } : {}),
      },
      ...(scaffoldFiles.length > 0 ? { scaffold: scaffoldFiles } : {}),
      ...preparedFilesJson(prepared),
      ...(replaced ? { replaced } : {}),
      ...(step.stdin === undefined ? {} : { stdin: step.stdin }),
      recorded,
      dependencies: dependencyReport.dependencies,
    });
    if (!ok) process.exitCode = 1;
    return;
  }

  if (!readerInput) {
    renderPrepared(true);
    out();
    out(`  ${cyan("Output")}`);
    out();
    if (output) for (const line of output.split("\n")) out(`  ${line}`);
    else out(dim("  Program completed with no console output."));
  } else if (!output) {
    out(dim("  Program completed with no console output."));
  }
  out();

  if (ok) {
    const success = deliberate ? deliberateFailureText(step) : executionSuccessText(mode);
    out(
      !final
        ? `  ${green(glyph.done)} ${success} — ${dim(`step ${step.index} of ${step.total}; ${example.id} is recorded when its final step runs`)}`
        : recorded
          ? `  ${green(glyph.done)} ${success} — recorded ${bold(example.id)} as done`
          : `  ${green(glyph.done)} ${success} — ${dim(`${example.id} was already recorded`)}`,
    );
    if (step.explanation) {
      out();
      for (const line of explanationBlock(step.explanation, { ran: true })) out(line);
    }
    out();
    return;
  }

  out(
    `  ${red(glyph.todo)} ${
      timedOut ? `still running after ${(timedOutAfterMs ?? PROGRAM_TIMEOUT_MS) / 1000}s` : `exited ${exitCode}`
    } — not recorded`,
  );
  if (failedCommand && failedCommand !== commands.at(-1)) out(dim(`  ${readableCommand(failedCommand)} failed first`));
  out(dim(`  ${cyan(glyph.arrow)} fix it and run again, or: aifirst done ${example.id}`));
  out();
  process.exitCode = 1;
}
