import { copyFileSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, extname, isAbsolute, join, posix, relative, resolve as resolvePath } from "node:path";
import { emitKeypressEvents } from "node:readline";
import type { Args } from "../cli";
import { boolFlag } from "../cli";
import { bookMenu, resolveScope, type Scope } from "../books";
import { ALL_BOOKS, setBook } from "../config";
import { notInBookNote, resolveContent } from "../content";
import { declaredDependencies, type Content, type Example, type ReplayOperation, type ReplayStep, type Step } from "../content/types";
import {
  checkDependencies,
  dependencyNames,
  installDependencies,
  installPythonRuntime,
  pythonRuntimeInstallPlan,
  resolvePythonRuntime,
} from "../dependencies";
import { bookOrderCompare, bookOrdered, finalResponse, report, resume } from "../exercises";
import { mark, read as readLog } from "../log/progress";
import { bar, bold, cyan, dim, glyph, green, indentedLines, out, outMuted, red, yellow } from "../output";

// Moved to output so CLI errors wrap the same way; still exported from here for callers.
export { indentedLines };
import { choose, chooseOrInput, confirm, consumePromptInterrupt, isInteractive } from "../prompt";
import { executeReplayOperationAsync, graphicalLaunchSkipped, type ReplayOperationExecution } from "../replay/executor";
import type { NativeLearnAction } from "./actions";
import {
  replayModeFor,
  replayStepForMode,
  respond,
  type DependencySession,
  type Reply,
  type RequestMessage,
  type ToolDefinition,
} from "../bookmode/responder";
import type { PlanningSession } from "../bookmode/planning";
import { chapterLabel, exerciseLabel, launchTarget, learnChapters, lookupExercise, shorthandHint, shorthandResolution } from "./menu";
import { learnTextRate } from "./pacing";
import { renderExercisePrompt, renderTerminalMarkdown, type TerminalRenderOptions } from "./terminalRenderer";
import { unifiedPatch } from "../textdiff";
import { mavenTestSummary, mavenTestTotals, runsMavenTests, stripAnsiEscapes } from "../maven";
import { currentTuiSession } from "../tui/session";
import { runWithTui, shouldUseTui } from "../tui";
import {
  backupPath,
  commandsFor,
  deliberateFailureText,
  editedNeededFiles,
  editedResponseFile,
  executePreparedExercise,
  furthestCompleted,
  latestProjectExercise,
  newerBookFiles,
  olderStepSummary,
  executionSuccessText,
  learnerOutput,
  prepareExerciseFiles,
  printPreparedFileNotices,
  readableCommand,
  readsReaderInput,
  runTargetLabel,
  type NewerFile,
  type PrepareOptions,
  type PreparedExerciseFiles,
} from "../commands/run";
import type { PythonRuntime } from "../dependencies";
import type { ProcessInput } from "../process";
import { applyKnownEdit, applyReplayGoBack, ReplayStateGuard, replayGoBack } from "./replayState";
import { stateDir } from "../paths";
import { defaultExercisePath, ensureWorkspace as resolveWorkspace } from "../workspace";
import { projectStateAt } from "../projectState";
import { GeneratedFileStore } from "../generatedFiles";
import { escapeMarkdownText, markdownCodeSpan } from "../markdownText";
import { writeScaffold } from "../content/scaffold";
import { companionBlock, exerciseDocument } from "../bookmode/render";
import { exerciseCodeFiles, projectDirectory, replayChangedFiles, replayResponseFile, responseFilePath, runHelperFile } from "../exerciseFiles";

const TOOLS: ToolDefinition[] = [
  { name: "Bash", input_schema: { properties: { command: { type: "string" } } } },
  { name: "Write", input_schema: { properties: { file_path: { type: "string" }, content: { type: "string" } } } },
  { name: "Edit", input_schema: { properties: { file_path: { type: "string" } } } },
  { name: "Read", input_schema: { properties: { file_path: { type: "string" } } } },
  { name: "AskUserQuestion", input_schema: { properties: { questions: { type: "array" } } } },
];

interface ConfirmationSession {
  stepId?: string;
  stepIds?: string[];
  confirmationToolId?: string;
  ambiguityToolId?: string;
}

interface Question {
  question: string;
  header?: string;
  options: { label: string; description?: string; preview?: string }[];
}

interface BookSelection {
  key: string;
  title: string;
}

interface ExerciseDriveResult {
  failed: boolean;
  readyToRun: boolean;
  preparedInto?: string;
  /** The reader stopped the lesson at a file choice; nothing failed. */
  stopped?: boolean;
  /** The reader chose Finish without running, so the program has not run yet. */
  finishedWithoutRun?: boolean;
}

interface ToolExecutionResult {
  failed: boolean;
  /** What goes back to the replay as the tool result. */
  content: string;
  /** What the reader sees in the result card, when it differs from `content`. */
  display?: string;
  /** The result card's title, when the operation's own name does not fit. */
  label?: string;
  files?: string[];
  prepared?: boolean;
  preparedInto?: string;
  /** The reader chose to stop here (a file choice); the replay does not go on. */
  stopped?: boolean;
  review?: boolean;
  /** A failure already shown in full; the lesson pauses without a replay message. */
  halt?: boolean;
}

/** A preparation the reader called off at a file choice. */
interface StoppedPreparation {
  failed: true;
  stopped: true;
  /** Show the exercise to read instead of running it. */
  review?: boolean;
  content: string;
}

/** `queue`: an exercise to start next (the latest step, or the next one after a go-back). */
type PostLessonAction = "retry" | "menu" | "exit" | { queue: Example };

/**
 * The workspace the learner is in, spelled the way it was configured.
 *
 * Learn changes into the workspace, but the working directory comes back
 * resolved: macOS reports /var/folders/... as /private/var/folders/.... Paths
 * built from that spelling never matched the ones built from the configured
 * workspace, so Run missed the file the replay wrote and wrote a second copy,
 * and file prompts named the reader's file as ../../../var/folders/....
 */
let learnWorkspace: string | undefined;

function enterWorkspace(workspace: string): void {
  process.chdir(workspace);
  learnWorkspace = workspace;
}

function workspaceRoot(): string {
  const cwd = process.cwd();
  if (!learnWorkspace) return cwd;
  try {
    return realpathSync(learnWorkspace) === realpathSync(cwd) ? learnWorkspace : cwd;
  } catch {
    return cwd;
  }
}

export async function nativeLearn(args: Args): Promise<void> {
  if (shouldUseTui(args) && !currentTuiSession()) {
    return runWithTui(args, () => nativeLearn(args), "AI First Learn");
  }
  if (!isInteractive()) {
    out("The built-in learner needs an interactive terminal.");
    out(dim("Run aifirst learn in a terminal, or use explicit commands with --format json."));
    process.exitCode = 1;
    return;
  }

  const { content } = resolveContent();
  let selection = await ensureBook(content);
  if (!selection) return;

  let workspace = resolveWorkspace(content, selection.key).path;
  enterWorkspace(workspace);
  updateTuiWorkspace(selection, workspace);

  out();
  out(`  ${bold("AI First learner")}`);
  out(`  ${green(glyph.done)} ${dim("built in, no AI account or model required")}`);
  let confirmation: ConfirmationSession = {};
  let planning: PlanningSession = { answers: {}, questionMode: "sequential" };
  let dependencies: DependencySession = {};
  let queuedExample: Example | undefined;
  let queuedBrowsing = false;
  // The progress block is printed once per arrival at the menu. Coming back to
  // it with Esc, from a list, or after a search miss leaves the copy already
  // above it; reprinting stacked two to four identical blocks in the scrollback.
  // After a lesson or Read it is printed again only when it changed (py 1.1).
  let showDashboard = true;
  let changedDashboard = false;
  const dashboard: { shown?: string } = {};
  const activateSelection = (next: BookSelection): void => {
    selection = next;
    if (next.key === ALL_BOOKS) setBook(ALL_BOOKS);
    else setBook(content.books.find((book) => book.tag === next.key)!.id);
    workspace = resolveWorkspace(content, next.key).path;
    enterWorkspace(workspace);
    updateTuiWorkspace(next, workspace);
    confirmation = {};
    planning = { answers: {}, questionMode: "sequential" };
    dependencies = {};
    showDashboard = true;
  };
  const renderOptions: TerminalRenderOptions = {
    charsPerSecond: learnTextRate(),
    noAnimation: boolFlag(args, "no-animation"),
  };

  while (true) {
    const scope = resolveScope(content);
    let example = queuedExample;
    queuedExample = undefined;
    let browsing = queuedBrowsing;
    queuedBrowsing = false;

    if (!example) {
      const nextExample = renderDashboard(content, scope, selection, workspace, showDashboard ? "always" : changedDashboard ? "if-changed" : "never", dashboard);
      showDashboard = false;
      changedDashboard = false;
      const choices = [
        ...(nextExample ? [{ key: "continue", label: `Continue with ${nextExample.id}: ${nextExample.title}` }] : []),
        { key: "browse", label: "Browse chapters and run an exercise" },
        { key: "read", label: "Read an exercise without running it" },
        { key: "progress", label: "View progress" },
        { key: "book", label: "Change book" },
        { key: "exit", label: "Exit learning" },
      ];
      const action = await chooseOrInput(
        "What would you like to do?",
        choices,
        `Choose a number, or type an exercise ID, ${shorthandHint(content, scope)}, title, or prompt words.`,
      );
      if (!action) {
        if (consumePromptInterrupt()) return;
        continue;
      }
      if (action.kind === "input") {
        const requestedBook = selectionFromInput(action.value, content);
        if (requestedBook) {
          activateSelection(requestedBook);
          continue;
        }
        const launch = launchTarget(action.value, content, readLog());
        if (launch) {
          const owner = selectionForExample(launch, content);
          if (owner.key !== selection.key) activateSelection(owner);
          await launchProgram(launch, renderOptions);
          showDashboard = true;
          continue;
        }
        example = await chooseLookupResult(action.value, content, scope, readLog());
        if (!example) continue;
      } else if (action.key === "exit") {
        return;
      } else if (action.key === "continue") {
        example = nextExample ?? undefined;
      } else if (action.key === "browse" || action.key === "progress") {
        example = await browseExercise(content, scope, action.key === "progress");
        if (!example) continue;
        browsing = true;
      } else if (action.key === "read") {
        const toRead = await browseExercise(content, scope, false, "Choose an exercise to read");
        if (!toRead) continue;
        const owner = selectionForExample(toRead, content);
        if (owner.key !== selection.key) activateSelection(owner);
        // Reading is not progress: the bookmark moves only when an exercise is
        // completed, so Continue keeps offering the reader's place in the book.
        await readExercise(toRead, renderOptions);
        changedDashboard = true;
        continue;
      } else if (action.key === "book") {
        const changed = await chooseBook(content, "Choose a book");
        if (!changed) continue;
        activateSelection(changed);
        continue;
      }
    }

    if (!example) continue;
    const owner = selectionForExample(example, content);
    if (owner.key !== selection.key) activateSelection(owner);
    // The lesson's output now sits above the menu, so it gets a fresh block
    // if the lesson changed it.
    changedDashboard = true;
    const walked = await driveExerciseSteps(example, content, confirmation, planning, dependencies, renderOptions);
    if (walked === "exit") return;
    if (walked === "back" && browsing) {
      // Esc from a prompt opened through Browse goes back to that chapter's
      // exercise list, not the main menu (java 3.7).
      const chapter = learnChapters(content, readLog(), scope)
        .find((candidate) => candidate.view.examples.some((item) => item.id === example!.id));
      const again = await browseExercise(content, scope, false, undefined, chapter ? String(chapter.view.number) : undefined, example.id);
      if (again) {
        queuedExample = again;
        queuedBrowsing = true;
      }
      continue;
    }
    if (walked === "back" || walked === "menu") continue;
    const { step, result } = walked;
    if (result.readyToRun && walked.final) {
      const completion = await runOrFinishExercise(
        example,
        step,
        content,
        confirmation,
        planning,
        dependencies,
        renderOptions,
        result.preparedInto,
      );
      if (completion === "exit") return;
      if (completion === "menu") continue;
      if (completion === "retry") {
        queuedExample = example;
        continue;
      }
      if (completion === "finished") result.finishedWithoutRun = true;
    }
    const post = await postLessonMenu(
      example,
      step,
      result,
      content,
      confirmation,
      planning,
      dependencies,
      renderOptions,
    );
    if (post === "exit") return;
    if (post === "retry") queuedExample = example;
    if (typeof post === "object") queuedExample = post.queue;
  }
}

function updateTuiWorkspace(selection: BookSelection, workspace: string): void {
  const tui = currentTuiSession();
  if (!tui) return;
  tui.setContext(`${selection.title} • ${workspace}`);
  tui.setPostExitMessage(`AI First workspace: ${workspace}`);
}

async function ensureBook(content: Content): Promise<BookSelection | undefined> {
  const current = resolveScope(content);
  if (current.kind === "book") {
    return selectionForBook(current.book);
  }
  if (current.kind === "all") return { key: ALL_BOOKS, title: "All books" };

  return chooseBook(content, "Which book are you reading?");
}

async function chooseBook(content: Content, question: string): Promise<BookSelection | undefined> {
  const menu = bookMenu(content);
  const picked = await choose(question, menu.choices, menu.current);
  if (!picked) return undefined;
  if (picked === ALL_BOOKS) {
    setBook(ALL_BOOKS);
    return { key: ALL_BOOKS, title: "All books" };
  }
  const book = content.books.find((candidate) => candidate.tag === picked)!;
  setBook(book.id);
  return selectionForBook(book);
}

function selectionFromInput(input: string, content: Content): BookSelection | undefined {
  const normalized = input.trim().toLowerCase();
  if (normalized === ALL_BOOKS || normalized === "both") return { key: ALL_BOOKS, title: "All books" };
  const book = content.books.find((candidate) =>
    candidate.tag.toLowerCase() === normalized ||
    candidate.language.toLowerCase() === normalized ||
    candidate.title.toLowerCase() === normalized
  );
  return book ? selectionForBook(book) : undefined;
}

function selectionForExample(example: Example, content: Content): BookSelection {
  return selectionForBook(content.books.find((book) => book.id === example.bookId)!);
}

function selectionForBook(book: Content["books"][number]): BookSelection {
  return { key: book.tag, title: book.title };
}

function renderDashboard(
  content: Content,
  scope: Scope,
  selection: BookSelection,
  workspace: string,
  /** "if-changed" prints only when the block differs from the one last shown. */
  print: "always" | "if-changed" | "never" = "always",
  memo: { shown?: string } = {},
): Example | null {
  const log = readLog();
  const progress = report(content, log, scope);
  const resumed = resume(content, log, scope);
  const next = resumed.example;
  const signature = [selection.key, workspace, progress.overall.done, progress.overall.skipped, next?.id ?? ""].join("|");
  if (print === "never" || (print === "if-changed" && memo.shown === signature)) return next;
  memo.shown = signature;

  out();
  out(`  ${bold(selection.title)}`);
  out(`  ${bar(progress.overall.fraction, 16)} ${bold(`${Math.round(progress.overall.fraction * 100)}%`)} ${dim(
    `${progress.overall.done}/${progress.overall.total} done, ${progress.overall.skipped} skipped`,
  )}`);
  out(`  ${dim(`workspace: ${workspace}`)}`);

  if (next) {
    const book = progress.books.find((candidate) => candidate.bookId === next.bookId);
    const chapter = book?.chapters.find((candidate) => candidate.number === next.chapterNumber);
    if (chapter) {
      out(`  ${dim(`${next.chapterTitle}: ${chapter.counts.done}/${chapter.counts.total} complete`)}`);
    }
    out(`  ${cyan(glyph.arrow)} next ${bold(next.id)}  ${next.title}`);
    if (resumed.earlierUnfinished > 0) {
      const count = resumed.earlierUnfinished;
      out(`  ${dim(`${count} earlier exercise${count === 1 ? "" : "s"} unfinished; browse to go back to ${count === 1 ? "it" : "them"}.`)}`);
    }
  } else if (progress.overall.total > 0 && progress.overall.done === progress.overall.total) {
    // The end of the book deserves more than "handled" (book run py 10.11).
    out(`  ${green(glyph.done)} ${bold(`You have completed every exercise in ${selection.title}. Congratulations!`)}`);
    out(dim("  You can still browse, read, rerun exercises, or review progress."));
  } else {
    out(`  ${green(glyph.done)} ${bold("Every available exercise is handled.")}`);
    out(dim("  Some were skipped; browse to go back to them, or review progress."));
  }
  return next;
}

async function browseExercise(
  content: Content,
  scope: Scope,
  detailedProgress: boolean,
  question = "Choose a chapter",
  /** Open this chapter's exercise list straight away, as when Esc returns from one of its prompts. */
  openChapter?: string,
  /** The exercise the reopened list starts on: the one just left (java r3 3.9). */
  openExercise?: string,
): Promise<Example | undefined> {
  let browseScope = scope;
  if (scope.kind === "all") {
    const picked = await choose("Choose a book to browse", [
      ...content.books.map((book) => ({ key: book.tag, label: book.title })),
      { key: "back", label: "Back to the learning menu" },
    ]);
    if (!picked || picked === "back") return undefined;
    const book = content.books.find((candidate) => candidate.tag === picked);
    if (!book) return undefined;
    browseScope = { kind: "book", book };
  }

  // The overview is printed once per visit: nothing below changes progress, and
  // reprinting it on every return to the list stacked copies in the scrollback.
  if (detailedProgress) {
    const bookProgress = report(content, readLog(), browseScope).books[0];
    if (bookProgress) renderProgressOverview(bookProgress.bookTitle, bookProgress.counts);
  }
  // The list reopens on the chapter the reader last chose, and first opens on
  // the chapter they are reading, not chapter 1 (java ch4 Browse).
  const reading = resume(content, readLog(), browseScope).example;
  let cursor: string | undefined = openChapter ?? (reading ? String(reading.chapterNumber) : undefined);
  let reopen = openChapter;

  while (true) {
    const log = readLog();

    const chapterChoices = learnChapters(content, log, browseScope).map((chapter) => ({
      key: String(chapter.view.number),
      label: chapterLabel(chapter),
    }));
    const picked: Awaited<ReturnType<typeof chooseOrInput>> = reopen
      ? { kind: "choice", key: reopen }
      : await chooseOrInput(
          question,
          [...chapterChoices, { key: "back", label: "Back to the learning menu" }],
          `Choose a chapter, or type an exercise ID, ${shorthandHint(content, browseScope)}, title, or prompt words.`,
          cursor,
        );
    reopen = undefined;
    // An empty chapter's header is for this list only (book run 7, py 8.12).
    currentTuiSession()?.clearTransient();
    // Esc (or Ctrl+C) goes back to the learning menu instead of redrawing the list.
    if (!picked) {
      consumePromptInterrupt();
      return undefined;
    }
    if (picked.kind === "input") {
      const example = await chooseLookupResult(picked.value, content, browseScope, log);
      if (example) return example;
      continue;
    }
    if (picked.key === "back") return undefined;
    cursor = picked.key;

    const chapter = learnChapters(content, log, browseScope)
      .find((candidate) => String(candidate.view.number) === picked.key);
    if (!chapter) continue;
    if (chapter.view.examples.length === 0) {
      const lines = [
        "",
        `  ${bold(chapter.view.title)}`,
        ...(chapter.view.goal ? indentedLines(chapter.view.goal) : []),
        dim("  No exercises in this chapter."),
      ];
      const tui = currentTuiSession();
      if (tui) tui.showTransient(lines.join("\n"));
      else for (const line of lines) out(line);
      continue;
    }

    let exerciseCursor = openExercise;
    openExercise = undefined;
    while (true) {
      const exerciseLog = readLog();
      const exerciseChoices = chapter.view.examples.map((example) => ({
        key: example.id,
        label: exerciseLabel(example, exerciseLog),
      }));
      const selected = await chooseOrInput(
        chapter.view.title,
        [...exerciseChoices, { key: "back", label: "Back to chapters" }],
        "Choose an exercise, or type an exercise ID, title, or prompt words.",
        exerciseCursor,
      );
      if (!selected) {
        if (consumePromptInterrupt()) return undefined;
        // Esc goes back to the chapter list.
        break;
      }
      if (selected.kind === "input") {
        const example = await chooseLookupResult(selected.value, content, browseScope, exerciseLog);
        if (example) return example;
        continue;
      }
      if (selected.key === "back") break;
      exerciseCursor = selected.key;
      const example = chapter.view.examples.find((candidate) => candidate.id === selected.key);
      if (example) return example;
    }
  }
}

/** An exercise id from the reader's own book, so a Java reader is not told to type py-2-06. */
export function exampleIdHint(content: Content, scope: Scope): string {
  const books = scope.kind === "book" ? [scope.book] : content.books;
  const ids = books
    .map((book) => book.sections.flatMap((section) => section.chapters).flatMap((chapter) => chapter.examples))
    .map((examples) => (examples[5] ?? examples.at(-1))?.id)
    .filter((id): id is string => Boolean(id));
  return ids.length > 0 ? ids.join(" or ") : "py-2-06";
}

async function chooseLookupResult(
  input: string,
  content: Content,
  scope: Scope,
  log: ReturnType<typeof readLog>,
): Promise<Example | undefined> {
  const result = lookupExercise(input, content, scope);
  if (result.kind === "exercise") {
    const resolved = shorthandResolution(input, result.example);
    if (resolved) out(dim(`  ${resolved}`));
    return result.example;
  }
  if (result.kind === "none") {
    out();
    out(`  ${yellow(glyph.todo)} No exercise matches ${bold(input.replace(/[.\s]+$/, ""))}.`);
    const shorthand = shorthandHint(content, scope);
    const [chapterNumber, position] = shorthand.split(".");
    out(dim(`  Try an ID such as ${exampleIdHint(content, scope)}, chapter shorthand such as ${shorthand} (exercise ${position} of chapter ${chapterNumber}), or browse the chapters.`));
    return undefined;
  }

  const includeBook = scope.kind !== "book";
  const picked = await chooseOrInput(
    `Choose the exercise matching ${input}`,
    [
      ...result.examples.map((example) => ({ key: example.id, label: exerciseLabel(example, log, includeBook) })),
      { key: "back", label: "Cancel this search" },
    ],
    "Choose an exercise, or type an exercise ID or other words to search again.",
  );
  if (!picked) return undefined;
  // Text typed on the results list is a new search, never silently dropped (java 3.2b).
  if (picked.kind === "input") return chooseLookupResult(picked.value, content, scope, log);
  if (picked.key === "back") return undefined;
  return result.examples.find((example) => example.id === picked.key);
}

function renderProgressOverview(title: string, counts: ReturnType<typeof report>["overall"]): void {
  out();
  out(`  ${bold(`${title} progress`)}`);
  out(`  ${bar(counts.fraction)} ${bold(`${Math.round(counts.fraction * 100)}%`)} ${dim(
    `${counts.done}/${counts.total} done, ${counts.skipped} skipped, ${counts.remaining} remaining`,
  )}`);
}

/**
 * Read (and Review) an exercise without running it: every step's prompt,
 * code and explanation, then the files a run writes. Code goes in the same
 * Code panel a run uses, which keeps the listing's blank lines and wraps
 * long lines (py 2.11a, java 5.16).
 */
async function readExercise(example: Example, renderOptions: TerminalRenderOptions): Promise<void> {
  for (const block of exerciseDocument(example)) {
    if (block.kind === "code") {
      await renderCode(block.code, block.language, renderOptions, block.path, block.collapsed ? 0 : Number.POSITIVE_INFINITY, block.note);
      continue;
    }
    if (!currentTuiSession()) process.stdout.write("\n");
    await renderTerminalMarkdown(block.text, renderOptions);
    if (!currentTuiSession()) process.stdout.write("\n");
  }
}

/**
 * The menu after a lesson. A lesson whose replay failed is paused, with Try
 * again, even when an earlier run already recorded the exercise as done: a
 * failed re-run under "Lesson complete" offered only Continue (java 6.22).
 */
export function postLessonState(
  status: string | undefined,
  failed: boolean,
  stopped = false,
): { heading: string; retry: boolean; skipped: boolean } {
  // The reader cancelled at a file choice or kept the latest project to
  // review: nothing ran, so "Lesson complete" would be untrue (java r3 N5).
  if (stopped) return { heading: "Stopped; nothing was run", retry: status !== "done", skipped: false };
  if (failed) return { heading: "Lesson paused", retry: true, skipped: false };
  if (status === "done") return { heading: "Lesson complete", retry: false, skipped: false };
  if (status === "skipped") return { heading: "Lesson finished", retry: false, skipped: true };
  return { heading: "Lesson paused", retry: true, skipped: false };
}

/** The exercise after `example` in its book, in book order. */
export function nextInBook(content: Content, example: Example): Example | undefined {
  const book = bookOrdered(content).filter((candidate) => candidate.bookId === example.bookId);
  const index = book.findIndex((candidate) => candidate.id === example.id);
  return index >= 0 ? book[index + 1] : undefined;
}

/**
 * Where "Continue" goes after `example`: the next exercise in book order, or
 * after the book's last exercise the next unfinished one. With none left there
 * is no Continue: "Continue to the next exercise" on py-10-03 of a finished
 * book opened the learning menu, which the menu already offers (book run 7,
 * py R2.1).
 */
export function continueTarget(
  content: Content,
  example: Example,
  log = readLog(),
  scope: Scope = resolveScope(content),
): Example | undefined {
  const target = nextInBook(content, example) ?? resume(content, log, scope).example ?? undefined;
  return target?.id === example.id ? undefined : target;
}

/** The Continue option, labelled like Browse when the tool added the step (book run 7, java 6.2). */
/**
 * The furthest completed exercise of this step's project, when the project in
 * the workspace is behind it: its files are at an earlier step (after going
 * back, and Continue from there) rather than at that exercise's.
 */
export function latestStepAhead(content: Content, example: Example, step: Step): Example | undefined {
  const later = bookOrderCompare(content);
  // A replay-built project (py-9/10, java-12) by its replays, as driveExercise
  // asks about going back; an `aifirst run` project (java-6) by its scaffold.
  const goBack = (step as ReplayStep).replay
    ? replayGoBack(content, step as ReplayStep, workspaceRoot(), new GeneratedFileStore(), later)
    : undefined;
  let members: string[];
  let inFiles: string | undefined;
  if (goBack?.later?.length) {
    members = goBack.later;
    inFiles = goBack.latest;
  } else {
    const state = projectStateAt(content, example, step);
    if (!state) return undefined;
    members = state.members;
    const target = defaultExercisePath(content, example, step);
    inFiles = newerBookFiles(content, example, step, { into: target }).map((file) => file.from).sort(later).at(-1);
  }
  const reached = furthestCompleted(content, members, inFiles ?? example.id);
  return reached ? content.examples.find((candidate) => candidate.id === reached) : undefined;
}

export function continueLabel(target: Example): string {
  return `Continue with ${target.id}: ${target.title}${notInBookNote(target)}`;
}

async function postLessonMenu(
  example: Example,
  step: ReplayStep,
  result: ExerciseDriveResult,
  content: Content,
  confirmation: ConfirmationSession,
  planning: PlanningSession,
  dependencies: DependencySession,
  renderOptions: TerminalRenderOptions,
): Promise<PostLessonAction> {
  // After going back, the next unfinished exercise is usually in a later
  // chapter, and continuing there left this project rolled back (book run 7,
  // java 6.4): offer the way back to the latest step, then the step after
  // this one in book order. Offered on every step while the project is
  // behind, not only the one gone back to (book run 7, py R2.3, java R.3);
  // on that one, the latest step its files held, even when not marked done.
  const ahead = latestStepAhead(content, example, step)?.id ?? (wentBack?.stepId === step.id ? wentBack.latest : undefined);
  const latest = ahead ? content.examples.find((candidate) => candidate.id === ahead) : undefined;
  while (true) {
    const { heading, retry, skipped } = postLessonState(readLog().exercises[example.id]?.status, result.failed, result.stopped === true);
    if (skipped) out(dim(`  ${example.id} ran, but it remains marked skipped in your progress.`));
    // After a clean run the program can run again, with different input
    // (py 3.9), or the project's other program (main.py, py 10.2).
    // A project replay that launched its program can run it again too (java 11.24).
    // Not after a stop: nothing ran, and "Run the program again" launched the
    // latest project instead (book run 7, java R.1).
    const runnable = !retry && !result.failed && !result.stopped && (result.readyToRun || rerunsBuiltProject(step));
    const targets = runnable && result.readyToRun ? alternateRunTargets(step) : [];
    // Continue goes on from the exercise just run, in book order, here too:
    // after a re-run (a finished book, or forward again after going back) the
    // next unfinished exercise was none or elsewhere, and Continue went to the
    // menu or skipped java-12-05 (book run 7, py R.3, java R.3).
    const following = continueTarget(content, example);
    const picked = await choose(heading, [
      ...(retry ? [{ key: "retry", label: "Try this exercise again" }] : []),
      ...(latest ? [{ key: "latest", label: `Return to the latest step (rerun ${latest.id})` }] : []),
      ...(!retry && following ? [{ key: "following", label: continueLabel(following) }] : []),
      ...(runnable ? [{ key: "rerun", label: result.finishedWithoutRun ? "Run the program" : "Run the program again" }] : []),
      ...targets.map((target) => ({ key: target.key, label: target.label.replace(/ instead$/, "") })),
      { key: "menu", label: "Return to the learning menu" },
      { key: "review", label: "Review this exercise" },
      { key: "exit", label: "Exit learning" },
    ]);
    if (!picked || picked === "menu") return "menu";
    if (picked === "exit") return "exit";
    if (picked === "retry") return "retry";
    if (picked === "latest" && latest) return { queue: latest };
    if (picked === "following" && following) return { queue: following };
    if (picked === "rerun") {
      if (result.readyToRun) await runPreparedStep(example, step, renderOptions, result.preparedInto);
      else await rerunBuiltProject(example, step);
      continue;
    }
    const target = targets.find((candidate) => candidate.key === picked);
    if (target) {
      await runPreparedStep(example, step, renderOptions, result.preparedInto, target);
      continue;
    }
    await readExercise(example, renderOptions);
  }
}

async function runOrFinishExercise(
  example: Example,
  step: ReplayStep,
  content: Content,
  confirmation: ConfirmationSession,
  planning: PlanningSession,
  dependencies: DependencySession,
  renderOptions: TerminalRenderOptions,
  preparedInto?: string,
): Promise<"completed" | "finished" | "retry" | "menu" | "exit"> {
  let failed = false;
  while (true) {
    const targets = alternateRunTargets(step);
    const picked = await choose(failed ? "The program did not run cleanly" : "Your program is ready", [
      { key: "run", label: failed ? "Try running it again" : "Run the program" },
      ...targets.map((target) => ({ key: target.key, label: target.label })),
      { key: "finish", label: "Finish without running" },
      { key: "review", label: "Review the exercise and code" },
      { key: "menu", label: "Return to the learning menu" },
      { key: "exit", label: "Exit learning" },
    ]);
    if (!picked || picked === "menu") return "menu";
    if (picked === "exit") return "exit";
    if (picked === "review") {
      await readExercise(example, renderOptions);
      continue;
    }
    if (picked === "finish") {
      mark(example.id, { via: "self" });
      out(`  ${green(glyph.done)} Finished ${bold(example.id)} without launching the program.`);
      await renderExerciseExplanation(step, renderOptions, "The final run was skipped.");
      return "finished";
    }

    const target = targets.find((candidate) => candidate.key === picked);
    if (!(await runPreparedStep(example, step, renderOptions, preparedInto, target))) {
      failed = true;
      continue;
    }
    return "completed";
  }
}

/**
 * Whether a program that opens its own window reads from the terminal. It
 * always may: content does not mark every windowed program that calls input()
 * (py-10-03 has no stdin), so each one runs with the reader's keyboard as
 * stdin and the terminal panel, never /dev/null, and without a timeout.
 */
export function externalProgramReadsInput(step: Pick<ReplayStep, "execution" | "interactive">): boolean {
  return opensExternalWindow(step as ReplayStep);
}

/** Another program of the same project the book has the reader launch. */
export interface AlternateRunTarget {
  key: string;
  file: string;
  label: string;
  step: ReplayStep;
}

/**
 * The project's other program to offer beside the exercise's own: the
 * chapter 10 level editor exercises run level_editor.py, but the book also
 * has the reader launch main.py to play the level they made (py 10.2).
 */
export function alternateRunTargets(step: ReplayStep): AlternateRunTarget[] {
  if (step.language !== "python" || !opensExternalWindow(step)) return [];
  const entry = step.execution.entrypoint ?? step.execution.commands?.at(-1)?.at(-1);
  const files = (step.scaffold?.files ?? []).map((file) => file.path);
  if (!entry || basename(entry) === "main.py" || !files.includes("main.py")) return [];
  return [{
    key: "run-main",
    file: "main.py",
    label: "Run main.py (the game) instead",
    step: { ...step, execution: { ...step.execution, entrypoint: "main.py", commands: [["python3", "main.py"]] } },
  }];
}

/**
 * Run the program a "Launch …" book prompt asks for (py 9.8, 10.3). The
 * reader's project runs as it is when its program is in the workspace, and
 * records nothing; otherwise the exercise is prepared from the book and run.
 */
async function launchProgram(example: Example, renderOptions: TerminalRenderOptions): Promise<void> {
  const step = finalResponse(example) as ReplayStep;
  const workspace = workspaceRoot();
  const entry = step.execution.entrypoint ?? step.execution.commands?.at(-1)?.at(-1);
  const program = entry ? resolvePath(workspace, entry) : undefined;
  if (!program || !existsSync(program)) {
    out();
    out(dim(`  ${example.title} is not in your workspace yet, so ${example.id} is prepared from the book first.`));
    await runPreparedStep(example, step, renderOptions);
    return;
  }
  out();
  out(`  ${cyan(glyph.arrow)} ${bold(`Launching ${entry}`)} ${dim(`(${example.id}: ${example.title}), as it is in your workspace`)}`);
  await runAsItIs(example, step, program, workspace, entry ?? program);
}

/** Run the reader's project as it is in the workspace, recording nothing. */
async function runAsItIs(example: Example, step: ReplayStep, program: string, cwd: string, label: string): Promise<boolean> {
  const run: PreparedRun = {
    example,
    step,
    prepared: { path: program, cwd, wrote: false, scaffoldFiles: [], updatedFiles: [], removedFiles: [], keptFiles: [] },
    runtime: resolvePythonRuntime(),
    record: false,
  };
  const tui = currentTuiSession();
  const result = tui
    ? await tui.withTerminalProgram(`Running ${example.title}`, readsReaderInput(step), (context) => executeRun(run, true, context.signal, context))
    : await executeRun(run, true, undefined, undefined, Boolean(process.stdin.isTTY));
  if (result.failed) renderExecutionFailure("Program failure", result.content);
  else out(`  ${green(glyph.done)} ${label} finished.`);
  return !result.failed;
}

/**
 * Whether the lesson built a program in the workspace that can run again as
 * it is: a project replay that launches its program (PocketCFO's
 * `mvn javafx:run`), which never reports "ready to run" because the replay
 * itself ran it (java 11.24).
 */
export function rerunsBuiltProject(step: ReplayStep): boolean {
  return Boolean(step.execution.launch) && replayChangedFiles(step).length > 0;
}

/** Run a project replay's program again, as the lesson left it (java 11.24). */
async function rerunBuiltProject(example: Example, step: ReplayStep): Promise<void> {
  const workspace = workspaceRoot();
  const command = step.execution.commands?.at(-1);
  const entry = step.execution.entrypoint ?? command?.at(-1);
  const label = command ? readableCommand(command) : entry ?? example.title;
  out();
  out(`  ${cyan(glyph.arrow)} ${bold(`Running ${label}`)} ${dim(`(${step.id}), as it is in your workspace`)}`);
  await runAsItIs(example, step, resolvePath(workspace, replayResponseFile(example, step) ?? entry ?? "."), workspace, label);
}

/** Launch a prepared step, then explain it. Returns whether it ran cleanly. */
async function runPreparedStep(
  example: Example,
  step: ReplayStep,
  renderOptions: TerminalRenderOptions,
  preparedInto?: string,
  /** Run this program of the exercise instead of its own (main.py beside the level editor, py 10.2). */
  target?: AlternateRunTarget,
): Promise<boolean> {
  out();
  out(`  ${cyan(glyph.arrow)} ${bold(target ? `Running ${target.file} from ${step.id}` : `Running ${step.id}`)}`);
  const tui = currentTuiSession();
  const externalWindow = opensExternalWindow(step);
  // A windowed program always gets the reader's keyboard and the terminal
  // panel: it may read input the content never samples (the py ch10 level
  // editor saves through input()), and /dev/null crashed it with EOFError.
  const externalReadsInput = externalProgramReadsInput(step);
  const prepared = await prepareRun(step.id, preparedInto, target?.file);
  if ("stopped" in prepared) {
    out(dim(`  ${prepared.content.replace(/ Here is .*$/, "")}`));
    return false;
  }
  const run = "failed" in prepared || !target ? prepared : { ...prepared, step: target.step };
  const result = "failed" in run
    ? run
    : tui
      ? await tui.withTerminalProgram(
          `Running ${example.title}`,
          readsReaderInput(step),
          (context) => executeRun(run, externalWindow, context.signal, context),
        )
      : await executeRun(run, externalWindow, undefined, undefined, externalReadsInput && Boolean(process.stdin.isTTY));
  if (result.failed) {
    out(`  ${red(glyph.todo)} The program did not run cleanly.`);
    renderExecutionFailure("Program failure", result.content);
    return false;
  }
  await renderExerciseExplanation(step, renderOptions);
  return true;
}

type WalkedExercise =
  | { step: ReplayStep; result: ExerciseDriveResult; final: boolean }
  | "back"
  | "menu"
  | "exit";

/**
 * Walk every prompt of an exercise in book order.
 *
 * Multi-step exercises are progressive: each prompt asks the learner to change
 * the program the previous prompt produced ("Update the code to add an else…").
 * Jumping straight to the final step would skip the prompts that teach the
 * earlier versions, so each step is introduced and replayed in turn. Between
 * steps the learner can run the version they just built before moving on.
 */
async function driveExerciseSteps(
  example: Example,
  content: Content,
  confirmation: ConfirmationSession,
  planning: PlanningSession,
  dependencies: DependencySession,
  renderOptions: TerminalRenderOptions,
): Promise<WalkedExercise> {
  const steps = example.steps as ReplayStep[];
  readerChoices.clear();
  wentBack = undefined;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const final = index === steps.length - 1;
    const promptAction = await renderExerciseIntroduction(example, step, renderOptions);
    if (promptAction === "exit") return "exit";
    if (promptAction === "back") return "back";
    const result = await driveExercise(
      step.prompt,
      content,
      example.language,
      confirmation,
      planning,
      dependencies,
      renderOptions,
      step,
    );
    // A failed intermediate step pauses the lesson rather than building the
    // next prompt on top of a program that never came together.
    if (final || result.failed || result.stopped) return { step, result, final };
    if (!result.readyToRun) continue;

    const next = steps[index + 1];
    let ran = false;
    let runFailed = false;
    while (true) {
      const stepLabel = `Step ${index + 1} of ${steps.length}`;
      // The title follows the step: it is ready only until it has run (java 2.9).
      const title = ran ? `${stepLabel} ran cleanly` : runFailed ? `${stepLabel} did not run cleanly` : `${stepLabel} is ready`;
      // After a clean run the version can run again, with other input: the
      // explanations invite it (java 2.1, py 3.9).
      const picked = await choose(title, [
        ...(ran ? [] : [{ key: "run", label: "Run this version" }]),
        { key: "continue", label: `Continue to step ${index + 2}: ${next.prompt}` },
        ...(ran ? [{ key: "run", label: "Run this version again" }] : []),
        { key: "menu", label: "Return to the learning menu" },
        { key: "exit", label: "Exit learning" },
      ]);
      if (!picked || picked === "menu") return "menu";
      if (picked === "exit") return "exit";
      if (picked === "continue") break;
      ran = await runPreparedStep(example, step, renderOptions, result.preparedInto);
      runFailed = !ran;
    }
  }
  // Unreachable: the final step always returns above.
  return "menu";
}

async function renderExerciseExplanation(
  step: ReplayStep,
  options: TerminalRenderOptions,
  note?: string,
): Promise<void> {
  await renderTerminalMarkdown(explanationMarkdown(step.explanation, note), options);
}

/** The "What happened" section, with the stored prose escaped so it renders literally. */
export function explanationMarkdown(explanation: ReplayStep["explanation"], note?: string): string {
  return explanation
    ? [
        "## What happened",
        "",
        ...(note ? [note, ""] : []),
        escapeMarkdownText(explanation.summary),
        ...explanation.lines.flatMap((line) => ["", `- ${markdownCodeSpan(line.code.trim())} — ${escapeMarkdownText(line.text)}`]),
      ].join("\n")
    : ["## What happened", "", ...(note ? [note, ""] : []), "The program is ready in your learning workspace."].join("\n");
}

async function renderExerciseIntroduction(
  example: Example,
  step: ReplayStep,
  options: TerminalRenderOptions,
): Promise<"run" | "back" | "exit"> {
  if (!currentTuiSession()) process.stdout.write("\n");
  await renderTerminalMarkdown(exerciseHeading(example, step), { ...options, noAnimation: true });
  const result = await renderExercisePrompt(step.prompt, options);
  if (!currentTuiSession()) process.stdout.write("\n");
  return result;
}

function exerciseHeading(example: Example, step: ReplayStep): string {
  return [
    // A step the tool adds is labelled as Browse labels it (book run 7, java 6.2).
    `## ${step.id}: ${example.title}${notInBookNote(example)}`,
    "",
    `${example.bookTitle} ${glyph.bullet} ${example.chapterTitle}`,
  ].join("\n");
}

export function exerciseIntroduction(example: Example, step: ReplayStep): string {
  return [
    exerciseHeading(example, step),
    "",
    "**Exercise prompt**",
    "",
    step.prompt,
  ].join("\n");
}

async function driveExercise(
  prompt: string,
  content: Content,
  language: string | undefined,
  confirmation: ConfirmationSession,
  planning: PlanningSession,
  dependencies: DependencySession,
  renderOptions: TerminalRenderOptions,
  step: ReplayStep,
): Promise<ExerciseDriveResult> {
  const messages: RequestMessage[] = [{ role: "user", content: prompt }];
  const shownCode = new Set<string>();
  let failed = false;
  let readyToRun = false;
  let preparedWithoutRun = false;
  let preparedInto: string | undefined;
  const generatedFiles = new GeneratedFileStore();
  const replayState = new ReplayStateGuard(content, step, generatedFiles);
  let scaffoldPrepared = false;
  // Re-running an earlier step of a replay-built project asks first, as the
  // `aifirst run` projects do, and going back removes the later steps' files
  // instead of leaving them to break the build (book run 7, java 11.23).
  const goBack = replayGoBack(content, step, workspaceRoot(), generatedFiles, bookOrderCompare(content));
  let undoGoBack: (() => void) | undefined;
  if (goBack.newer.length > 0) {
    const reached = furthestCompleted(content, goBack.later ?? [], goBack.latest ?? step.exampleId);
    // The files the reader changed are never among the newer ones; name them
    // here too, not only later at the edited-file question (book run 7, py RECHECK3).
    const newerPaths = new Set(goBack.newer.map((file) => file.path));
    const edited = existingProjectFiles(step, replayState, workspaceRoot(), content)
      .filter((file) => file.edited && !newerPaths.has(file.shown))
      .map((file) => file.shown);
    if (!(await chooseGoingBack(step, goBack.newer, reached ?? goBack.latest, "read", edited))) {
      const text = `Kept the latest project; nothing was changed, run or recorded. Here is ${step.id} to read.`;
      if (currentTuiSession()) currentTuiSession()!.appendToolCard("Stopped", text, true);
      else out(dim(`  ${text}`));
      const example = content.examples.find((candidate) => candidate.id === step.exampleId);
      if (example) await readExercise(example, renderOptions);
      return { failed: false, readyToRun: false, stopped: true };
    }
    undoGoBack = applyReplayGoBack(goBack, workspaceRoot(), step.exampleId, generatedFiles);
  }
  const existingFiles = existingProjectFiles(step, replayState, workspaceRoot(), content);
  noticeExistingProjectFiles(existingFiles);

  for (let turn = 0; turn < 200; turn++) {
    const reply = respond(
      { messages, tools: TOOLS },
      content,
      readLog(),
      { language, confirmation, planning, dependencies, deferNativeCompletion: true, relaxCommandOutput: true },
    );
    if (!preparedWithoutRun || reply.nativeReady || reply.toolUse) {
      await renderReply(reply, renderOptions);
    }
    readyToRun ||= reply.nativeReady === true;
    if (!reply.toolUse) return { failed, readyToRun, ...(preparedInto ? { preparedInto } : {}) };

    const id = reply.toolUse.id ?? `aifirst_native_${crypto.randomUUID()}`;
    messages.push({
      role: "assistant",
      content: [
        ...(reply.text ? [{ type: "text", text: reply.text }] : []),
        { type: "tool_use", id, name: reply.toolUse.name, input: reply.toolUse.input },
      ],
    });
    if (!scaffoldPrepared && reply.toolUse.nativeAction?.kind === "replay-operation") {
      // Before the first file is touched, ask about every file of the
      // project the reader changed, not one at a time mid-build (py 9.16).
      for (const file of existingFiles.filter((candidate) => candidate.edited)) {
        const choice = await chooseEditedFile(file.path, step.id, { canReplace: file.canReplace, canKeep: file.canKeep });
        if (choice === "cancel") {
          // Going back already took the later steps' files out: put them
          // back, so Cancel leaves the project as it was (book run 7, py R.2).
          if (undoGoBack) {
            undoGoBack();
            readerChoices.delete(`go-back:${step.id}`);
            if (wentBack?.stepId === step.id) wentBack = undefined;
          }
          const text = undoGoBack
            ? `${leftAlone(file.path).replace(/; nothing was run or recorded\.$/, "")} and kept the latest project; nothing was changed, run or recorded.`
            : leftAlone(file.path);
          if (currentTuiSession()) currentTuiSession()!.appendToolCard("Stopped", text, true);
          else out(dim(`  ${text}`));
          return { failed: false, readyToRun: false, stopped: true };
        }
      }
      writeScaffold(workspaceRoot(), step, content, { binaryOnly: true, generatedFiles });
      scaffoldPrepared = true;
    }
    renderToolCall(reply.toolUse.nativeAction, reply.toolUse.name, reply.toolUse.input);
    await renderActionCodeBefore(reply.toolUse.nativeAction, content, renderOptions, shownCode);
    const result = await executeTool(reply.toolUse.nativeAction, reply.toolUse.input, replayState, step);
    if (result.stopped) {
      // The reader called the lesson off at a file choice: say so plainly and
      // stop, rather than hand the replay a result it cannot match.
      if (currentTuiSession()) currentTuiSession()!.appendToolCard("Stopped", result.content, true);
      else out(dim(`  ${result.content}`));
      const example = content.examples.find((candidate) => candidate.id === step.exampleId);
      if (result.review && example) await readExercise(example, renderOptions);
      return { failed: false, readyToRun: false, stopped: true, ...(preparedInto ? { preparedInto } : {}) };
    }
    preparedWithoutRun ||= result.prepared === true;
    preparedInto = result.preparedInto ?? preparedInto;
    failed ||= result.failed;
    await renderActionCodeAfter(reply.toolUse.nativeAction, result.files, renderOptions);
    renderToolResult(reply.toolUse.nativeAction, result);
    if (result.halt) return { failed: true, readyToRun: false, ...(preparedInto ? { preparedInto } : {}) };
    messages.push({
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: id,
        content: result.content,
        ...(result.failed ? { is_error: true } : {}),
      }],
    });
  }

  throw new Error("The built-in learner exceeded its safe turn limit.");
}

/** A file a replay writes or edits that is already in the workspace. */
export interface ExistingProjectFile {
  /** Absolute. */
  path: string;
  /** Workspace-relative, as the replay names it. */
  shown: string;
  /** The reader changed it: it is no book version this replay builds on or writes. */
  edited: boolean;
  /** The replay writes the whole file (so the book's version can replace it), rather than edits it. */
  canReplace: boolean;
  /** Keeping the reader's version still leaves the project as this step builds it (see keepsStepChanges). */
  canKeep: boolean;
}

type FileOperation = Extract<ReplayOperation, { type: "write" | "edit" }>;

/**
 * Whether the reader's version of a file can stand in for the book's through
 * this step's operations on it. Keep skips a whole-file write, so that is fine
 * only when the write puts back the version the step started from (or the
 * step introduces the file, as when the reader built it first, py 9.16); an
 * edit is applied to the reader's version when its text is still there. When
 * the step changes the file any other way, keeping the reader's copy while
 * the rest of the project moves on breaks it: py-9-02 rewrites constants.py
 * and main.py imports the new names (book run 7, py 9.19).
 */
function keepsStepChanges(path: string, shown: string, operations: FileOperation[], replayState: ReplayStateGuard): boolean {
  const initial = replayState.initialContents(shown);
  if (initial.size === 0) return true;
  let current: string;
  try {
    current = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  for (const operation of operations) {
    if (operation.type === "write") {
      if (!initial.has(operation.content)) return false;
      continue;
    }
    const next = applyKnownEdit(current, operation);
    if (next === undefined) return false;
    current = next;
  }
  return true;
}

/** The write and edit operations the replay will run in this workspace (captured or self-contained). */
function selectedFileOperations(step: ReplayStep, content: Content, root: string): FileOperation[] {
  const replay = replayStepForMode(step, replayModeFor(step, content, root)).replay;
  if (!replay) return [];
  const operations = replay.events?.length
    ? replay.events.flatMap((event) => event.type === "operation" ? [event.operation] : [])
    : replay.operations;
  return operations.filter((operation): operation is FileOperation => operation.type === "write" || operation.type === "edit");
}

/**
 * The files a replay writes from scratch that are already in the workspace,
 * and any it touches that the reader changed, judged by each file's first
 * write or edit: a reader who tried the project first (or ran it with the
 * skill) has them already (py 9.16). It judges the operations the responder
 * will actually run: a changed file switches py-9-02 to whole-file writes, so
 * the book's version can replace it (book run 7, py 9.19).
 */
export function existingProjectFiles(
  step: ReplayStep,
  replayState: ReplayStateGuard,
  root = workspaceRoot(),
  content = resolveContent().content,
): ExistingProjectFile[] {
  const operations = selectedFileOperations(step, content, root);
  const seen = new Set<string>();
  const files: ExistingProjectFile[] = [];
  for (const operation of operations) {
    if (seen.has(operation.path)) continue;
    seen.add(operation.path);
    const path = resolvePath(root, operation.path);
    if (!existsSync(path)) continue;
    let edited = false;
    try {
      edited = replayState.decide(operation, root).kind === "reject";
    } catch {
      continue;
    }
    // A file the replay edits is expected to be there (py-9-02 builds on
    // py-9-01); only one it writes from scratch, or one the reader changed,
    // is news.
    if (operation.type !== "write" && !edited) continue;
    const ofFile = operations.filter((candidate) => candidate.path === operation.path);
    files.push({
      path,
      shown: operation.path,
      edited,
      // An edit can start over from the book's version the step builds on.
      canReplace: operation.type === "write" || replayState.initialContents(operation.path).size === 1,
      canKeep: !edited || keepsStepChanges(path, operation.path, ofFile, replayState),
    });
  }
  return files;
}

/** Say which of the exercise's files are already there, and what happens to them, before the replay starts. */
function noticeExistingProjectFiles(files: ExistingProjectFile[]): void {
  if (files.length === 0) return;
  const plural = files.length === 1 ? "" : "s";
  const edited = files.filter((file) => file.edited);
  const lines = [
    `Your workspace already has ${files.length} file${plural} this exercise writes: ${listFiles(files.map((file) => file.shown), 6)}.`,
    edited.length === files.length
      ? `You have changed ${files.length === 1 ? "it" : "them"}, so you will be asked before ${files.length === 1 ? "it is" : "any of them is"} replaced.`
      : `Copies that hold the book's code are reused or updated to the book's version for this step${
          edited.length > 0
            ? `; you changed ${listFiles(edited.map((file) => file.shown), 6)} and will be asked before ${edited.length === 1 ? "it is" : "they are"} replaced`
            : ""
        }.`,
  ];
  const tui = currentTuiSession();
  if (tui) tui.appendToolCard("Existing files", lines.join("\n"));
  else for (const line of lines) out(`  ${yellow(glyph.todo)} ${line}`);
}

async function renderReply(reply: Reply, options: TerminalRenderOptions): Promise<void> {
  if (reply.nativeBlocks && reply.nativeBlocks.length > 0) {
    for (const block of reply.nativeBlocks) {
      if (block.kind === "status") {
        const tui = currentTuiSession();
        if (tui) tui.appendToolCard("Claude activity", block.text);
        else out(`  ${dim(glyph.bullet)} ${dim(block.text)}`);
      } else if (block.text.trim()) {
        if (!currentTuiSession()) process.stdout.write("\n");
        await renderTerminalMarkdown(block.text, options);
        if (!currentTuiSession()) process.stdout.write("\n");
      }
    }
    return;
  }
  if (!reply.text.trim()) return;
  if (!currentTuiSession()) process.stdout.write("\n");
  await renderTerminalMarkdown(reply.text, options);
  if (!currentTuiSession()) process.stdout.write("\n");
}

async function executeTool(
  action: NativeLearnAction | undefined,
  input: Record<string, unknown>,
  replayState: ReplayStateGuard,
  step: ReplayStep,
): Promise<ToolExecutionResult> {
  if (!action) return answerQuestions(input);

  try {
    if (action.kind === "replay-operation") {
      if (action.operation.type === "command") {
        const run = aifirstRunCommand(action.operation.command);
        if (run) {
          const { content } = resolveContent();
          const runStep = content.steps.find((candidate) => candidate.id === run.id);
          if (!runStep) return { failed: true, content: `Unknown exercise ${run.id}` };
          const ran = runStep.execution.launch
            ? await prepareNativeExercise(run.id, run.into)
            : await runExercise(run.id, run.into);
          // The failure is on screen already (output, then the result card).
          // A run the captured session expected to succeed ends the lesson
          // here, instead of a "replay stopped" message repeating it (java 6.23).
          const halt = ran.failed && !ran.stopped && (action.operation.expectedExitCode ?? 0) === 0;
          return halt ? { ...ran, halt } : ran;
        }
      }
      if (action.operation.type === "write" || action.operation.type === "edit") {
        const decision = replayState.decide(action.operation, workspaceRoot());
        if (decision.kind === "reject" && existsSync(decision.path)) {
          const initial = replayState.initialContents(action.operation.path);
          const choice = await chooseEditedFile(decision.path, step.id, {
            canReplace: action.operation.type === "write" || initial.size === 1,
            canKeep: keepsStepChanges(decision.path, action.operation.path, [action.operation], replayState),
          });
          if (choice === "cancel") return { failed: true, stopped: true, content: leftAlone(decision.path, true) };
          if (choice === "keep") {
            // An edit whose text is still in the reader's version goes on top
            // of their changes, so the step's change is not lost (py 9.19).
            const merged = action.operation.type === "edit"
              ? applyKnownEdit(readFileSync(decision.path, "utf8"), action.operation)
              : undefined;
            if (merged !== undefined) {
              const result = await executeReplayOperationAsync(
                { type: "write", path: action.operation.path, content: merged },
                workspaceRoot(),
              );
              const text = result.ok ? `Kept your changes to ${action.operation.path} and applied this step's edit` : result.text;
              if (!currentTuiSession()) out(`  ${result.ok ? yellow(glyph.todo) : red(glyph.todo)} ${text.split("\n")[0]}`);
              return { failed: !result.ok, content: text, files: result.files };
            }
            const text = `Kept your version of ${action.operation.path}`;
            if (!currentTuiSession()) out(`  ${yellow(glyph.todo)} ${text}`);
            return { failed: false, content: text, files: [decision.path] };
          }
          const backup = backupPath(decision.path);
          copyFileSync(decision.path, backup);
          out(`  ${yellow(glyph.todo)} saved your version of ${action.operation.path} as ${relative(workspaceRoot(), backup)}`);
          if (action.operation.type === "edit") {
            // Start over from the book's version the step builds on, then edit it.
            const restored = await executeReplayOperationAsync(
              { type: "write", path: action.operation.path, content: initial.values().next().value! },
              workspaceRoot(),
            );
            if (!restored.ok) return { failed: true, content: restored.text, files: restored.files };
          }
        } else if (decision.kind === "reject") {
          return {
            failed: true,
            content: `${decision.path} already exists with different contents, so the replay left it alone.`,
          };
        }
        if (decision.kind === "already-applied") {
          replayState.record(decision.path);
          const text = `Already applied ${action.operation.path}`;
          if (!currentTuiSession()) out(`  ${green(glyph.done)} ${text}`);
          return { failed: false, content: text, files: [decision.path] };
        }
        if (decision.kind === "replace") {
          const result = await executeReplayOperationAsync(
            { type: "write", path: action.operation.path, content: decision.content },
            workspaceRoot(),
          );
          if (result.ok) replayState.record(decision.path);
          if (!currentTuiSession()) out(`  ${result.ok ? green(glyph.done) : red(glyph.todo)} Updated ${action.operation.path}`);
          return {
            failed: !result.ok,
            content: result.ok ? `Updated ${action.operation.path}` : result.text,
            files: result.files,
          };
        }
      }
      const operation = nativeReplayOperation(action.operation, step);
      const tui = currentTuiSession();
      let stoppedByReader = false;
      const result = tui && operation.type === "command"
        ? await tui.withTaskRunning(
            operation.display?.toolName ?? "Running verification",
            async (signal) => {
              const executed = await executeReplayOperationAsync(operation, workspaceRoot(), { signal });
              stoppedByReader = signal.aborted;
              return executed;
            },
            verificationTaskOptions(action.operation, resolveContent().content),
          )
        : await executeReplayOperationAsync(operation, workspaceRoot());
      // A program window the replay opened (mvn javafx:run) has no quit control
      // of its own; stopping it from Learn is how the reader closes it, not a
      // failed turn (book run java 11.3 recorded it as exit code 127).
      const opensWindow = operation.type === "command" &&
        (operation.graphical === true || verificationTaskOptions(action.operation, resolveContent().content).detail !== undefined);
      if (stoppedByReader && opensWindow) {
        const text = "The program window was closed from Learn.\nexit code 0";
        if (!currentTuiSession()) out(`  ${green(glyph.done)} The program window was closed from Learn.`);
        return { failed: false, content: text, display: "The program window was closed from Learn.", files: result.files };
      }
      const failed = replayOperationFailed(action.operation, result);
      if (!failed && (action.operation.type === "write" || action.operation.type === "edit")) {
        replayState.record(resolvePath(workspaceRoot(), action.operation.path));
      }
      const testResult = operation.type === "command" && result.command
        ? mavenTestRunDisplay(operation, failed, result.command.stdout, result.command.stderr, result.command.exitCode, result.command.timedOut)
        : undefined;
      if (!currentTuiSession()) {
        // The pass line carries its own ✔, which this line already leads with.
        const first = (testResult ?? result.text).split("\n")[0]!.replace(`${glyph.done} `, "");
        out(`  ${failed ? red(glyph.todo) : green(glyph.done)} ${first}`);
      }
      return {
        failed,
        content: summarizeReplayResult(action.operation, result.text, result.command?.stdout, result.command?.exitCode),
        ...(testResult ? { display: testResult } : {}),
        files: result.files,
      };
    }

    if (action.kind === "install-dependencies") {
      const { content } = resolveContent();
      const step = content.steps.find((candidate) => candidate.id === action.stepId) as ReplayStep | undefined;
      if (!step) return { failed: true, content: `Unknown exercise ${action.stepId}` };
      const tui = currentTuiSession();
      const stepDependencies = declaredDependencies(step);
      const installsSystemTool = stepDependencies.some((dependency) => dependency.kind === "system-command");
      const installed = tui && installsSystemTool
        ? await tui.suspendDuring(() => installDependencies(stepDependencies))
        : await installDependencies(stepDependencies);
      if (installed.ok) out(`  ${green(glyph.done)} installed ${dependencyNames(stepDependencies)}`);
      return { failed: !installed.ok, content: JSON.stringify({ ok: installed.ok, output: installed.output }) };
    }

    return await prepareNativeExercise(action.stepId);
  } catch (error) {
    return { failed: true, content: (error as Error).message };
  }
}

async function prepareNativeExercise(stepId: string, into?: string): Promise<ToolExecutionResult> {
  const { content } = resolveContent();
  const step = content.steps.find((candidate) => candidate.id === stepId);
  const example = step ? content.examples.find((candidate) => candidate.id === step.exampleId) : undefined;
  if (!step || !example) return { failed: true, content: `Unknown exercise ${stepId}` };
  try {
    const target = into ?? defaultExercisePath(content, example, step);
    const choices = await readerFileChoices(content, example, step, target);
    if ("stopped" in choices) return choices;
    const prepared = prepareExerciseFiles(content, example, step, { into: target, ...choices });
    out(`  ${green(glyph.done)} ${prepared.wrote ? "wrote" : "using"} ${prepared.path}`);
    printPreparedFileNotices(prepared, step.id, { learner: true });
    return {
      failed: false,
      prepared: true,
      preparedInto: prepared.path,
      content: JSON.stringify({ prepared: true, exerciseId: example.id, stepId: step.id, path: prepared.path }),
      display: preparedDisplay(prepared.path, prepared.scaffoldFiles, prepared.cwd),
      files: [prepared.path, ...prepared.scaffoldFiles],
    };
  } catch (error) {
    return { failed: true, content: (error as Error).message };
  }
}

/**
 * The reader's answers to file questions for the exercise in progress, by
 * file, so the final Run does not ask again what the replay already asked.
 */
const readerChoices = new Map<string, string>();

function leftAlone(path: string, partway = false): string {
  const shown = relative(workspaceRoot(), path) || path;
  // Partway through a build, earlier turns have run already (book run 7, py 9.20).
  return partway
    ? `Left ${shown} as it is and stopped the lesson here; nothing was recorded.`
    : `Left ${shown} as it is; nothing was run or recorded.`;
}

/**
 * Ask what to do when the exercise's own file holds the reader's edits (the
 * book's practice sections suggest exactly that, java r3 1.8), instead of
 * stopping the replay with an error. Keep runs the reader's version; replace
 * saves it as `<file>.mine` first.
 */
async function chooseEditedFile(
  path: string,
  stepId: string,
  { canReplace = true, canKeep = true, role = "own" }: { canReplace?: boolean; canKeep?: boolean; role?: "own" | "needed" } = {},
): Promise<"keep" | "replace" | "cancel"> {
  const remembered = readerChoices.get(path);
  if ((remembered === "keep" && canKeep) || (remembered === "replace" && canReplace)) return remembered;
  const shown = relative(workspaceRoot(), path) || path;
  out();
  out(role === "needed"
    ? `  ${yellow(glyph.todo)} ${bold(shown)} has your own changes; ${stepId} needs the book's version of it.`
    : `  ${yellow(glyph.todo)} ${bold(shown)} has your own changes; ${stepId} would replace it with the book's version.`);
  // Keeping it while the step moves the rest of the project on would leave
  // files from two different steps (book run 7, py 9.19), so say why it's not offered.
  if (!canKeep) out(dim(`    Keeping your version isn't offered: ${stepId} changes ${basename(path)} too, and the project's other files need those changes.`));
  const picked = await choose(`${basename(path)} has your changes`, [
    ...(canKeep ? [{ key: "keep", label: role === "needed" ? "Keep my version" : "Keep my version and run it" }] : []),
    ...(canReplace
      ? [{ key: "replace", label: `Use the book's version (yours is saved as ${basename(backupPath(path))})` }]
      : []),
    { key: "cancel", label: "Cancel and leave the file as it is" },
  ]);
  if (picked !== "keep" && picked !== "replace") return "cancel";
  readerChoices.set(path, picked);
  return picked;
}

/**
 * The reader's edited files, said apart from the counted list: listing them
 * among the "replaces 4 newer files" made five entries under a count of four
 * (book run 7, py R4.2).
 */
export function editedFilesNote(edited: string[]): string | undefined {
  if (edited.length === 0) return undefined;
  const names = edited.length === 1 ? edited[0]! : `${edited.slice(0, -1).join(", ")} and ${edited.at(-1)}`;
  return `Also, you changed ${names}: you'll be asked before ${edited.length === 1 ? "it's" : "each is"} replaced.`;
}

/** The go-back the reader chose in this lesson: Continue and the menu after it offer the way back (java 6.4). */
let wentBack: { stepId: string; latest?: string } | undefined;

/**
 * Re-running an earlier checkpoint of a cumulative project would put older
 * book files back over newer ones and break the build (java r3 6.21). Ask
 * first; keeping the latest project is the default. A step `aifirst run`
 * prepares then still runs, in a temporary copy, so the reader sees its output
 * (the book's chapter 10 walkthrough re-runs java-8-01 for Fig 10-5, book run
 * 7, java 10.11); a replay-built project's step is only shown, and says so.
 */
async function chooseGoingBack(
  step: Step,
  newer: NewerFile[],
  latest: string | undefined,
  keep: "temporary-copy" | "read" = "temporary-copy",
  edited: string[] = [],
): Promise<boolean> {
  const key = `go-back:${step.id}`;
  const remembered = readerChoices.get(key);
  if (remembered) return remembered === "back";
  const [title, rest] = olderStepSummary(step.id, newer).split(": ");
  out();
  // Wrapped under its own text, not at column 1 (book run 7, java R.2).
  const [first, ...more] = indentedLines(`${title}: ${rest}, so the project is as the book has it at ${step.id}.`, "    ");
  out(`  ${yellow(glyph.todo)} ${first!.trimStart().replace(`${title}:`, `${bold(title!)}:`)}`);
  for (const line of more) out(line);
  for (const file of newer.slice(0, 6)) out(dim(`    ${file.path} (${file.removed ? `added by ${file.addedBy ?? file.from}` : `now from ${file.from}`})`));
  if (newer.length > 6) out(dim(`    and ${newer.length - 6} more`));
  const note = editedFilesNote(edited);
  if (note) for (const line of indentedLines(note, "    ")) out(dim(line));
  const picked = await choose("This is an earlier step", [
    {
      key: "keep",
      label: keep === "temporary-copy"
        ? "Keep the latest project and run this step in a temporary copy"
        : "Keep the latest project and just read this step (nothing runs)",
    },
    {
      key: "back",
      label: `Go back to this step${keep === "read" ? " and run it" : ""}${latest ? ` (rerun ${latest} to return)` : ""}`,
    },
  ]);
  const back = picked === "back";
  readerChoices.set(key, back ? "back" : "keep");
  if (back) wentBack = { stepId: step.id, latest };
  return back;
}

/**
 * Where "Keep the latest project" runs an earlier step: a fresh copy of the
 * project as the book has it at that step, outside the workspace, at the same
 * place relative to it as `target`.
 */
function temporaryCopyTarget(step: Step, target: string): { base: string; into: string } {
  const base = join(stateDir(), "earlier-step", step.id);
  rmSync(base, { recursive: true, force: true });
  const inside = relative(workspaceRoot(), target);
  return { base, into: join(base, inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : basename(target)) };
}

type ReaderFileOptions = Pick<PrepareOptions, "editedResponse" | "editedFiles" | "goBack" | "into">;

/** Ask the reader about edited and newer files before preparing; the options to prepare with, or a stop. */
async function readerFileChoices(
  content: Content,
  example: Example,
  step: Step,
  target: string,
): Promise<ReaderFileOptions | StoppedPreparation> {
  const options: ReaderFileOptions = {};
  const edited = editedResponseFile(content, example, step, { into: target });
  if (edited) {
    const choice = await chooseEditedFile(edited, step.id);
    if (choice === "cancel") return { failed: true, stopped: true, content: leftAlone(edited) };
    options.editedResponse = choice;
  }
  // The files the exercise needs around its own (RestaurantTest.java for
  // java-6-15) get the same choice: `--force` is no answer inside Learn (6.22).
  for (const needed of editedNeededFiles(content, example, step, { into: target })) {
    const choice = await chooseEditedFile(needed, step.id, { role: "needed" });
    if (choice === "cancel") return { failed: true, stopped: true, content: leftAlone(needed) };
    options.editedFiles = { ...options.editedFiles, [needed]: choice };
  }
  const newer = newerBookFiles(content, example, step, { into: target });
  if (newer.length > 0) {
    const latest = latestProjectExercise(content, example, step, newer, undefined, target);
    if (!(await chooseGoingBack(step, newer, latest))) {
      // The reader's edits are in the workspace, not in the copy.
      const { base, into } = temporaryCopyTarget(step, target);
      out(`  ${green(glyph.done)} Kept the latest project. ${step.id} runs in a temporary copy, ${base}`);
      return { into };
    }
    options.goBack = true;
  }
  return options;
}

const PROGRAM_WINDOW_GUIDANCE = "When the program window opens, close it to return to Learn.";

/**
 * Extra guidance for the "Running verification" panel.
 *
 * Some replays finish by opening the finished program once (PocketCFO runs
 * `mvn javafx:run`), and that command only returns when the reader closes the
 * window. Without saying so, the panel just spins "Working..." and looks hung
 * while the app sits open in another window. Headless Linux skips the launch,
 * so it gets no guidance.
 */
export function verificationTaskOptions(
  operation: ReplayOperation,
  content: Content,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): { detail?: string } {
  if (operation.type !== "command") return {};
  const [executable, subcommand, action, stepId] = operation.command;
  const replayExecute = executable === "aifirst" && subcommand === "replay" && action === "execute";
  const step = replayExecute ? content.steps.find((candidate) => candidate.id === stepId) as ReplayStep | undefined : undefined;
  // `aifirst replay execute` runs exactly `replay.operations` (executeReplayAsync).
  const replayed = step?.replay ? step.replay.operations : [operation];
  const opensWindow = replayed.some((candidate) => candidate.type === "command" && candidate.graphical === true);
  return opensWindow && !graphicalLaunchSkipped(env, platform) ? { detail: PROGRAM_WINDOW_GUIDANCE } : {};
}

export function replayOperationFailed(
  operation: ReplayOperation,
  result: ReplayOperationExecution,
): boolean {
  if (operation.type !== "command") return !result.ok;
  if (operation.expectedTimeout === true) return result.command?.timedOut !== true;
  return (result.command?.exitCode ?? 127) !== (operation.expectedExitCode ?? 0);
}

export function nativeReplayOperation(
  operation: Extract<NativeLearnAction, { kind: "replay-operation" }>["operation"],
  step: ReplayStep,
): Extract<NativeLearnAction, { kind: "replay-operation" }>["operation"] {
  if (operation.type !== "command") return operation;
  if (aifirstRunId(operation.command)) {
    return { ...operation, command: selfCommand(operation.command.slice(1).filter((argument) => argument !== "--force")) };
  }
  if (operation.command[0] === "aifirst" && operation.command[1] === "replay" && operation.command[2] === "execute") {
    return { ...operation, command: selfCommand(operation.command.slice(1)) };
  }
  const entrypoint = step.execution.entrypoint ?? step.execution.commands?.at(-1)?.at(-1);
  const launchesGraphicalEntrypoint = Boolean(
    entrypoint &&
    opensExternalWindow(step) &&
    operation.command.some((argument) => argument.includes(entrypoint) && /(?:python|timeout)/.test(argument)),
  );
  if (!launchesGraphicalEntrypoint) return operation;
  const isPythonGame = step.dependencies?.some(
    (dependency) => dependency.kind === "python-package" && dependency.module === "pygame",
  );
  if (isPythonGame && entrypoint) {
    return {
      ...operation,
      portableCommand: ["<python>", "-m", "py_compile", entrypoint],
      timeoutMs: undefined,
      expectedTimeout: undefined,
      expectedExitCode: 0,
      expectedStdout: undefined,
      expectedStderr: undefined,
    };
  }
  return {
    ...operation,
    env: {
      ...operation.env,
      SDL_VIDEODRIVER: "dummy",
      SDL_AUDIODRIVER: "dummy",
    },
  };
}

async function renderActionCodeBefore(
  action: NativeLearnAction | undefined,
  content: Content,
  options: TerminalRenderOptions,
  shown: Set<string>,
): Promise<void> {
  if (action?.kind !== "replay-operation") return;
  const operation = action.operation;
  if (operation.type === "command") {
    const id = aifirstRunId(operation.command);
    if (!id || shown.has(`step:${id}`)) return;
    const step = content.steps.find((candidate) => candidate.id === id);
    if (!step) return;
    shown.add(`step:${id}`);
    // A multi-file exercise shows the companion files it writes too
    // (PlaylistApp.java beside Song.java, java 8.13), each under its name;
    // an earlier exercise's code and a run helper are collapsed under a
    // label, below the book's (book run 7, A3).
    const example = content.examples.find((candidate) => candidate.id === step.exampleId);
    const companions = example ? exerciseCodeFiles(example, step, content) : [];
    await renderCode(step.response, step.language, options, companions.length > 0 && example ? responseFilePath(example, step) : undefined);
    for (const companion of companions) {
      const shown = companionBlock(companion, false);
      await renderCode(companion.code, companion.language, options, companion.path, shown.collapsed ? 0 : 40, shown.note);
    }
    return;
  }
  if (operation.type === "write" && !shown.has(`write:${operation.path}`)) {
    shown.add(`write:${operation.path}`);
    await renderCode(operation.content, languageForPath(operation.path), options, operation.path);
  }
}

async function renderActionCodeAfter(
  action: NativeLearnAction | undefined,
  files: string[] | undefined,
  options: TerminalRenderOptions,
): Promise<void> {
  if (action?.kind !== "replay-operation" || action.operation.type !== "edit") return;
  if (!files?.[0]) return;
  const tui = currentTuiSession();
  if (tui) {
    tui.appendDiff(action.operation.path, action.operation.oldText, action.operation.newText);
    return;
  }
  if (!currentTuiSession()) process.stdout.write("\n");
  await renderTerminalMarkdown(editDiff(action.operation.path, action.operation.oldText, action.operation.newText), options);
  if (!currentTuiSession()) process.stdout.write("\n");
}

export function editDiff(path: string, oldText: string, newText: string): string {
  return [
    `## Edit - \`${path}\``,
    "",
    "```diff",
    unifiedPatch(path, oldText, newText),
    "```",
  ].join("\n");
}

async function renderCode(
  code: string,
  language: string,
  options: TerminalRenderOptions,
  path?: string,
  previewLines = 40,
  /** Said beside the path: "from py-6-06", "not in the book, used to run it". */
  note?: string,
): Promise<void> {
  const tui = currentTuiSession();
  const lines = code.replace(/\n+$/, "").split("\n");
  if (tui) {
    tui.appendCode(path, language, code, Math.min(previewLines, lines.length), note);
    return;
  }
  const fence = code.includes("```") ? "````" : "```";
  const title = `${path ? `## Code - \`${path}\`` : "## Code"}${note ? ` (${note})` : ""}`;
  if (previewLines === 0) {
    // Collapsed: its title is enough here, and a key prompt per file would stall Read.
    out(`  ${dim(`Code${path ? ` - ${path}` : ""}${note ? ` (${note})` : ""}: ${lines.length} lines, not shown`)}`);
    return;
  }
  const shown = lines.slice(0, previewLines).join("\n");
  if (!currentTuiSession()) process.stdout.write("\n");
  await renderTerminalMarkdown(`${title}\n\n${fence}${language}\n${shown}\n${fence}`, options);
  if (lines.length > previewLines) {
    const remaining = lines.length - previewLines;
    process.stdout.write(`  … ${remaining} more lines — press e to expand, Enter to continue\n`);
    if (await wantsCodeExpansion()) {
      await renderTerminalMarkdown(`${title} (full)\n\n${fence}${language}\n${code.replace(/\n+$/, "")}\n${fence}`, { ...options, noAnimation: true });
    }
  }
  if (!currentTuiSession()) process.stdout.write("\n");
}

async function wantsCodeExpansion(): Promise<boolean> {
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") return false;
  const previousRaw = Boolean(stdin.isRaw);
  emitKeypressEvents(stdin);
  if (!previousRaw) stdin.setRawMode(true);
  stdin.resume();
  return await new Promise<boolean>((resolve) => {
    const finish = (expanded: boolean) => {
      stdin.off("keypress", onKey);
      if (!previousRaw) stdin.setRawMode!(false);
      if (!previousRaw) stdin.pause();
      resolve(expanded);
    };
    const onKey = (text: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === "c") {
        finish(false);
        process.kill(process.pid, "SIGINT");
      } else if (text.toLowerCase() === "e" || key.name === "e") finish(true);
      else if (key.name === "return" || key.name === "enter" || key.name === "linefeed" || key.name === "escape") finish(false);
    };
    stdin.on("keypress", onKey);
  });
}

function renderToolCall(
  action: NativeLearnAction | undefined,
  fallbackName: string,
  input: Record<string, unknown>,
): void {
  const operation = action?.kind === "replay-operation" ? action.operation : undefined;
  const display = operation?.display;
  const name = display?.toolName ?? fallbackName;
  const detail = readableAifirstCommand(display?.command ?? display?.description ?? summarizeToolInput(operation, input));
  const tui = currentTuiSession();
  if (tui) tui.appendToolCard(name, detail || "Captured tool call");
  else out(`  ${dim(glyph.bullet)} ${bold(name)}${detail ? `  ${dim(detail.split("\n")[0])}` : ""}`);
}

function renderToolResult(action: NativeLearnAction | undefined, result: ToolExecutionResult): void {
  const operation = action?.kind === "replay-operation" ? action.operation : undefined;
  const label = result.label
    ?? (operation?.type === "command" ? "Command result" : operation ? `${operation.type} result` : "Tool result");
  const detail = result.display ?? result.content;
  if (result.failed) renderExecutionFailure(label, detail);
  else currentTuiSession()?.appendToolCard(label, detail || "Completed", true);
}

/**
 * The book's own CLI calls without their machine-facing flags. A reader types
 * `aifirst run py-1-01`; `--format json` and `--force` are for the replay.
 */
export function readableAifirstCommand(detail: string): string {
  if (!/^aifirst\s+(?:run|replay\s+execute)\b/.test(detail)) return detail;
  return detail.replace(/\s+--format(?:\s+|=)json\b/g, "").replace(/\s+--force\b/g, "");
}

/**
 * "Prepared <file>" for the result card, instead of the JSON sent back to the
 * replay. Scaffold files are relative to the project (`cwd`); they are shown
 * from the workspace like the exercise's own file, so java-8's
 * `src/main/java/PlaylistApp.java` reads `java-8/src/main/java/PlaylistApp.java`
 * (java 8.22c, 9.6b).
 */
export function preparedDisplay(path: string, scaffoldFiles: string[], cwd: string, root = workspaceRoot()): string {
  const fromRoot = (target: string) => {
    const shown = relative(root, target).split("\\").join("/");
    return !shown || shown.startsWith("..") ? target : shown;
  };
  return [
    `Prepared ${fromRoot(path)}`,
    ...(scaffoldFiles.length > 0 ? [`Also prepared ${listFiles(scaffoldFiles.map((file) => fromRoot(resolvePath(cwd, file))))}`] : []),
  ].join("\n");
}

function renderExecutionFailure(label: string, detail: string): void {
  const content = detail || "Failed";
  const tui = currentTuiSession();
  if (tui) tui.appendToolCard(label, content, false);
  else {
    out(`  ${red(glyph.todo)} ${bold(label)}`);
    for (const line of content.split("\n")) out(`  ${line}`);
  }
}

function summarizeToolInput(operation: ReplayOperation | undefined, input: Record<string, unknown>): string {
  if (operation?.type === "write" || operation?.type === "edit" || operation?.type === "read") return operation.path;
  if (operation?.type === "command") return operation.command.join(" ");
  if (typeof input.file_path === "string") return input.file_path;
  if (typeof input.command === "string") return input.command;
  return "";
}

function aifirstRunCommand(command: string[]): { id: string; into?: string } | undefined {
  const executable = command[0]?.split(/[\\/]/).at(-1)?.replace(/\.exe$/i, "");
  if (executable !== "aifirst" || command[1] !== "run") return undefined;
  const id = command[2];
  if (!id) return undefined;
  const intoIndex = command.indexOf("--into");
  const assigned = command.find((argument) => argument.startsWith("--into="))?.slice("--into=".length);
  const into = intoIndex >= 0 ? command[intoIndex + 1] : assigned;
  return { id, ...(into ? { into } : {}) };
}

function aifirstRunId(command: string[]): string | undefined {
  return aifirstRunCommand(command)?.id;
}

function languageForPath(path: string): string {
  if (path.split(/[\\/]/).at(-1)?.toLowerCase() === "pom.xml") return "maven";
  switch (extname(path).toLowerCase()) {
    case ".py": return "python";
    case ".java": return "java";
    case ".json": return "json";
    case ".sh": case ".bash": return "bash";
    case ".xml": case ".html": return "xml";
    case ".diff": case ".patch": return "diff";
    default: return "text";
  }
}

interface ReplayExecuteJson {
  ok?: boolean;
  files?: string[];
  commands?: {
    index?: number;
    executable?: string;
    exitCode?: number;
    matchesExpected?: boolean;
    command?: string[];
    timedOut?: boolean;
    stdout?: string;
    stderr?: string;
    /** The "Tests run:" totals of a test run, kept even when the command matched. */
    testTotals?: string;
  }[];
}

function isReplayExecute(command: string[]): boolean {
  const executable = command[0]?.split(/[\\/]/).at(-1)?.replace(/\.exe$/i, "");
  return executable === "aifirst" && command[1] === "replay" && command[2] === "execute";
}

function listFiles(files: string[], limit = 4): string {
  const shown = files.slice(0, limit).join(", ");
  return files.length > limit ? `${shown}, and ${files.length - limit} more` : shown;
}

/**
 * A readable account of `aifirst replay execute --format json` instead of the
 * raw JSON. A failure leads with the command that failed and its stderr (book
 * run java 11.2 showed only the start of a long file list). The last line keeps
 * the overall exit code, which the replay matcher reads.
 */
export function summarizeReplayExecute(stdout: string, exitCode: number): string | undefined {
  let result: ReplayExecuteJson;
  try {
    result = JSON.parse(stdout) as ReplayExecuteJson;
  } catch {
    return undefined;
  }
  if (!result || typeof result !== "object" || !Array.isArray(result.files)) return undefined;
  const files = result.files;
  const commands = result.commands ?? [];
  const failedCommand = commands.find((command) => command.matchesExpected === false);
  const lines: string[] = [];
  if (failedCommand) {
    const argv = failedCommand.command?.join(" ") ?? failedCommand.executable ?? "a command";
    lines.push(`Command ${failedCommand.index ?? "?"} did not give its captured result: ${argv}`);
    lines.push(failedCommand.timedOut ? "It timed out." : `It exited ${failedCommand.exitCode ?? "?"}.`);
    const errorText = failedCommandOutput(failedCommand.stdout ?? "", failedCommand.stderr ?? "");
    if (errorText) lines.push("", boundedCommandOutput(errorText, 15), "");
  }
  if (files.length > 0) lines.push(`Prepared ${files.length} file${files.length === 1 ? "" : "s"}: ${listFiles(files)}`);
  if (commands.length > 0 && !failedCommand) {
    lines.push(`Ran ${commands.length} verification command${commands.length === 1 ? "" : "s"}; each matched the book's session.`);
  }
  // A Maven test run says how many tests ran, as test mode does (K19).
  for (const command of commands) {
    const totals = command.testTotals ?? mavenTestTotals(`${command.stdout ?? ""}\n${command.stderr ?? ""}`);
    if (totals) lines.push(`${command.command ? readableCommand(command.command) : "Tests"}: ${totals}`);
  }
  lines.push(`exit code ${exitCode}`);
  return lines.join("\n");
}

/**
 * What to show of a failed verification command. Maven's stderr can hold only
 * colour-reset fragments while the compile errors are on stdout: the reader saw
 * ` [0m [` and no cause (book run 7, java 11.23). Escapes are stripped, a Maven
 * build shows its error and test summary, and stderr is preferred only when it
 * says something.
 */
export function failedCommandOutput(stdout: string, stderr: string): string {
  // Some fragments arrive without their ESC byte ("[0m"), so strip those too.
  const plain = (text: string) => stripAnsiEscapes(text).replace(/\[[0-9;]+m/g, "").trim();
  const plainOut = plain(stdout);
  const plainErr = plain(stderr);
  const maven = mavenTestSummary(`${plainOut}\n${plainErr}`);
  if (maven && /\[ERROR\]|BUILD FAILURE|Tests run:/.test(maven)) return maven;
  if (/[A-Za-z0-9]/.test(plainErr)) return plainErr;
  return plainOut;
}

/**
 * The result card of a replayed Maven test run that should pass: a pass or
 * fail line first, then the command and the test summary's tail. The card
 * showed Maven's first 12 `[INFO]` lines and "… 66 more lines", so the reader
 * never saw that the 89 tests passed (book run 7, java recheck 4 O.2). A run
 * the book expects to fail (expectedExitCode) keeps its plain output.
 */
export function mavenTestRunDisplay(
  operation: Extract<ReplayOperation, { type: "command" }>,
  failed: boolean,
  stdout: string,
  stderr: string,
  exitCode: number,
  timedOut = false,
): string | undefined {
  const source = operation.portableCommand ?? operation.command;
  if (!runsMavenTests(source) || (operation.expectedExitCode ?? 0) !== 0 || operation.expectedTimeout === true) return undefined;
  const command = `$ ${operation.display?.command ?? readableCommand(source)}`;
  const totals = mavenTestTotals(`${stdout}\n${stderr}`);
  if (!failed) {
    const count = Number(totals?.match(/^Tests run:\s*(\d+)/)?.[1] ?? NaN);
    const counted = Number.isFinite(count) ? ` (${count} test${count === 1 ? "" : "s"})` : "";
    const summary = mavenTestSummary(stripAnsiEscapes(stdout));
    // Card height: the result line, the command and at most ten summary lines.
    return [`${glyph.done} Tests passed${counted}`, command, ...(summary ? [boundedCommandOutput(summary, 9)] : [])].join("\n");
  }
  const reason = timedOut ? "timed out" : `exited ${exitCode}`;
  const detail = failedCommandOutput(stdout, stderr);
  return [
    `Tests failed: the test run ${reason}${totals ? ` (${totals})` : ""}`,
    command,
    ...(detail ? [boundedCommandOutput(detail, 9)] : []),
  ].join("\n");
}

function summarizeReplayResult(
  operation: Extract<NativeLearnAction, { kind: "replay-operation" }>["operation"],
  fallback: string,
  stdout: string | undefined,
  exitCode = 0,
): string {
  if (operation.type === "command" && isReplayExecute(operation.command) && stdout) {
    return summarizeReplayExecute(stdout, exitCode) ?? fallback;
  }
  if (operation.type !== "command" || !aifirstRunId(operation.command) || !stdout) return fallback;
  try {
    const result = JSON.parse(stdout) as {
      ran?: { exitCode?: number; stdout?: string; stderr?: string };
    };
    const output = `${result.ran?.stdout ?? ""}${result.ran?.stderr ?? ""}`.replace(/\n+$/, "");
    const exitCode = result.ran?.exitCode ?? 0;
    return [
      ...(output ? ["## Output", "", "```text", output, "```", ""] : []),
      `Exit code ${exitCode}.`,
    ].join("\n");
  } catch {
    return fallback;
  }
}

const BOOK_DEFAULT_BADGE = "BOOK DEFAULT";

async function answerQuestions(input: Record<string, unknown>): Promise<ToolExecutionResult> {
  const questions = Array.isArray(input.questions) ? input.questions as Question[] : [];
  if (questions.length === 0) return { failed: true, content: "No supported native action was provided." };
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const choices = question.options.map((option, index) => questionChoice(option, index));
    // The cursor starts on the book's own answer, not on option 1 (java r3, py 9.7).
    // Right moves on to the next planning question with that answer (py
    // 9.18); a consent question (installing packages) has no book answer and
    // never takes Right.
    const bookAnswer = choices.find((choice) => choice.badge === BOOK_DEFAULT_BADGE)?.key;
    const picked = await choose(question.question, choices, bookAnswer, { rightSelects: bookAnswer !== undefined });
    if (!picked) return { failed: true, content: "(no content)" };
    answers[question.question] = question.options[Number(picked) - 1].label;
  }
  // The replay gets the JSON answer; the reader gets the choices in words.
  return { failed: false, content: JSON.stringify({ answers }), display: answersSummary(answers), label: "Your answers" };
}

/**
 * One question option as a menu choice. The book's own answer carries the
 * BOOK DEFAULT badge; the marker the planner puts at the top of its preview is
 * dropped so the details do not print the label twice.
 */
export function questionChoice(option: Question["options"][number], index: number) {
  const marked = option.preview?.startsWith(BOOK_DEFAULT_BADGE) ?? false;
  const preview = marked ? option.preview!.slice(BOOK_DEFAULT_BADGE.length).trim() : option.preview;
  return {
    key: String(index + 1),
    label: option.label,
    description: option.description,
    ...(preview ? { preview } : {}),
    ...(option.label === "Use book default" || marked ? { badge: BOOK_DEFAULT_BADGE } : {}),
  };
}

/** "Question → answer" lines for the result card, in place of raw JSON. */
export function answersSummary(answers: Record<string, string>): string {
  return Object.entries(answers).map(([question, answer]) => `${question}\n${glyph.arrow} ${answer}`).join("\n\n");
}

export function opensExternalWindow(step: ReplayStep): boolean {
  return step.execution.launch?.surface === "external";
}

function boundedCommandOutput(value: string, limit = 40): string {
  const lines = value.split(/\r?\n/).filter((line) => line.trim() !== "");
  const shown = lines.slice(-limit);
  return [
    ...(lines.length > limit ? [`... ${lines.length - limit} earlier lines omitted ...`] : []),
    ...shown,
  ].join("\n");
}

interface ProgramDisplayContext {
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
  onInputReady: (input: ProcessInput) => void;
}

interface PreparedRun {
  example: Example;
  step: Step;
  prepared: PreparedExerciseFiles;
  runtime?: PythonRuntime;
  /** False when the run launches the reader's files as they are, which records nothing. */
  record?: boolean;
}

/**
 * Everything before the program starts: runtime and dependency checks, the
 * exercise files, and the lines that say what was written. These print before
 * the program runs, so an interactive program's prompt never comes first
 * (java 2.6c/5.13).
 */
async function prepareRun(
  stepId: string,
  into?: string,
  /** The project's other program, run instead of the exercise's own (main.py, py 10.18). */
  targetFile?: string,
): Promise<PreparedRun | StoppedPreparation | { failed: true; content: string }> {
  const { content } = resolveContent();
  const step = content.steps.find((candidate) => candidate.id === stepId);
  const example = step ? content.examples.find((candidate) => candidate.id === step.exampleId) : undefined;
  if (!step || !example) return { failed: true, content: `Unknown exercise ${stepId}` };

  let runtime = resolvePythonRuntime();
  if (step.language === "python" && !runtime) {
    const plan = pythonRuntimeInstallPlan();
    if (!plan) {
      return { failed: true, content: "Python 3 is not installed and no supported package manager was found." };
    }
    const accepted = await confirm(
      `Install Python 3 with ${plan.label}?`,
      "No runtime will be installed unless you approve.",
    );
    if (!accepted) return { failed: true, content: "Python installation was cancelled." };
    const installed = await installPythonRuntime(plan);
    if (!installed.ok || !installed.runtime) {
      return { failed: true, content: installed.output || "Python installation failed." };
    }
    runtime = installed.runtime;
    out(`  ${green(glyph.done)} installed Python 3 with ${plan.label}`);
  }

  const report = checkDependencies(step.dependencies, runtime);
  if (report.missing.length > 0) {
    const missingPython = report.missing.some((dependency) => dependency.kind === "python-package");
    if (missingPython && !report.runtime) return { failed: true, content: report.error ?? "Python 3 is unavailable." };
    const accepted = await confirm(
      `Install ${dependencyNames(report.missing)} now?`,
      "You can return Home without changing files.",
    );
    if (!accepted) return { failed: true, content: "Dependency installation was cancelled." };
    const tui = currentTuiSession();
    const installsSystemTool = report.missing.some((dependency) => dependency.kind === "system-command");
    const installed = tui && installsSystemTool
      ? await tui.suspendDuring(() => installDependencies(step.dependencies, report.runtime))
      : await installDependencies(step.dependencies, report.runtime);
    if (!installed.ok) return { failed: true, content: installed.output };
  }

  try {
    const target = into ?? defaultExercisePath(content, example, step);
    const choices = await readerFileChoices(content, example, step, target);
    if ("stopped" in choices) return choices;
    const prepared = prepareExerciseFiles(content, example, step, { into: target, ...choices });
    for (const line of preparedRunLines(example, step, prepared, content, targetFile)) out(`  ${green(glyph.done)} ${line}`);
    const projectRoot = step.scaffold?.projectRoot;
    for (const file of prepared.scaffoldFiles.filter((candidate) => !prepared.updatedFiles.includes(candidate))) {
      out(`  ${green(glyph.done)} prepared prerequisite ${projectRoot ? `${projectRoot}/${file}` : file}`);
    }
    printPreparedFileNotices(prepared, step.id, { learner: true });
    if (example.language === "java") {
      // How the program is compiled and run, as the book shows it (java r3 1.2).
      const commands = commandsFor(example, step, basename(prepared.path), report.runtime ?? runtime);
      outMuted(`  $ ${commands.map(readableCommand).join(" && ")}`);
    }
    return { example, step, prepared, runtime: report.runtime ?? runtime };
  } catch (error) {
    return { failed: true, content: (error as Error).message };
  }
}

/**
 * The lines that say which file runs. "using <file>" named the exercise's
 * own file even when another one ran: main.py chosen beside the level editor
 * (py 10.18), or a run helper that is not in the book (java 8.22a, 9.6a).
 */
export function preparedRunLines(
  example: Example,
  step: Step,
  prepared: Pick<PreparedExerciseFiles, "path" | "cwd" | "wrote">,
  content: Content,
  targetFile?: string,
): string[] {
  const helper = targetFile ? undefined : runHelperFile(example, step, content);
  const runs = targetFile
    ? resolvePath(prepared.cwd, targetFile)
    : helper ? resolvePath(prepared.cwd, posix.relative(projectDirectory(example, step) || ".", helper.path)) : undefined;
  if (!runs) return [`${prepared.wrote ? "wrote" : "using"} ${prepared.path}`];
  return [
    ...(prepared.wrote ? [`wrote ${prepared.path}`] : []),
    helper
      ? `running ${runs} (not in the book, used to run ${basename(prepared.path)})`
      : `${prepared.wrote ? "running" : "using"} ${runs}`,
  ];
}

/** The last "Tests run:" line of a test summary, for a one-line result. */
function testTotals(output: string): string | undefined {
  return output.split("\n").map((line) => line.trim()).filter((line) => /^Tests run:/.test(line)).at(-1);
}

async function executeRun(
  run: PreparedRun,
  noTimeout = false,
  signal?: AbortSignal,
  display?: ProgramDisplayContext,
  terminalInput = false,
): Promise<{ failed: boolean; content: string }> {
  const { example, step, prepared } = run;
  try {
    const executed = await executePreparedExercise(example, step, prepared, {
      runtime: run.runtime,
      record: run.record,
      inputMode: (display || terminalInput) && readsReaderInput(step) ? "reader" : "authored-sample",
      noTimeout,
      signal,
      onStdout: display?.onStdout,
      onStderr: display?.onStderr,
      onInputReady: display?.onInputReady,
    });
    if (executed.aborted && !executed.ok) return { failed: true, content: "Program stopped by the learner." };
    // Java runs already showed the command (`$ mvn test`); one line is enough.
    const target = example.language === "java" ? undefined : runTargetLabel(step, executed.commands, prepared.path);
    if (target) out(`  ${green(glyph.done)} ran ${target}`);
    const rawOutput = `${executed.stdout}${executed.stderr}`.trim();
    const programOutput = learnerOutput(step, executed.commands, rawOutput).trim();
    if (programOutput && (!display || programOutput !== rawOutput)) {
      // A streamed Maven test run is followed by its summary: the test names
      // and counts are what the chapter teaches, and they scroll past otherwise.
      out();
      out(`  ${cyan(programOutput !== rawOutput ? "Test results" : "Output")}`);
      for (const line of programOutput.split("\n")) out(`  ${line}`);
    }
    // The output is on screen by now (streamed or printed above), so the
    // result card and any replay message carry a one-line result instead of
    // a second and third copy of it (java 6.18).
    const totals = step.execution.mode === "test" ? testTotals(programOutput) : undefined;
    if (executed.ok && executed.deliberate) {
      // The book runs these to show them failing (java 6-13): say so, so the
      // reader does not take the red test output for a mistake of theirs.
      const expected = deliberateFailureText(step);
      return { failed: false, content: totals ? `${totals} (${expected})` : expected[0]!.toUpperCase() + expected.slice(1) };
    }
    if (executed.ok) {
      return { failed: false, content: totals ?? (programOutput ? executionSuccessText(step.execution.mode) : "Completed") };
    }
    const reason = executed.timedOut
      ? `${step.execution.mode} timed out.`
      : `${step.execution.mode} exited ${executed.exitCode}.`;
    return {
      failed: true,
      content: [
        reason,
        // The command that failed: a compile before the run, not the run it never reached.
        ...(executed.commands.length ? [`Command: ${readableCommand(executed.failedCommand ?? executed.commands.at(-1)!)}`] : []),
        ...(totals ? [totals] : []),
        ...(programOutput ? ["The output is shown above."] : []),
      ].join("\n"),
    };
  } catch (error) {
    return { failed: true, content: (error as Error).message };
  }
}

async function runExercise(
  stepId: string,
  into?: string,
  noTimeout = false,
  signal?: AbortSignal,
  display?: ProgramDisplayContext,
  terminalInput = false,
): Promise<{ failed: boolean; content: string; stopped?: boolean; review?: boolean }> {
  const run = await prepareRun(stepId, into);
  if ("failed" in run) return run;
  return executeRun(run, noTimeout, signal, display, terminalInput);
}

function selfCommand(args: string[]): string[] {
  const entry = process.argv[1];
  if (entry && /\.(?:ts|js|mjs|cjs)$/.test(entry)) return [process.execPath, "run", entry, ...args];
  return [process.execPath, ...args];
}
