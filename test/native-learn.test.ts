import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveContent } from "../src/content";
import { exerciseDocument } from "../src/bookmode/render";
import { continueLabel, continueTarget, editDiff, exerciseIntroduction, nextInBook, postLessonState, preparedDisplay, preparedRunLines, replayOperationFailed, rerunsBuiltProject } from "../src/learn/native";
import { authoredReplayState } from "../src/learn/replayState";
import { GeneratedFileStore } from "../src/generatedFiles";
import type { ReplayStep } from "../src/content/types";
import { seedScaffold } from "./helpers/scaffold";

const suite = process.platform === "win32" ? describe.skip : describe;
const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const DRIVER = join(import.meta.dir, "fixtures", "native-learn-driver.py");
let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

suite("built-in learning", () => {
  test("completes the first exercise without any AI tool", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-learn-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));
    const proc = Bun.spawn([
      "python3",
      DRIVER,
      process.execPath,
      "run",
      ENTRY,
      "learn",
      "--plain",
    ], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("AI First learner");
    expect(stdout).toContain("Hello, World!");
    expect(existsSync(join(workspace, "HelloWorld.py"))).toBe(true);
    // One file per exercise: Run executes the file the replay wrote rather
    // than writing a second copy as hello_world.py (book run K1, py 1.1).
    expect(readdirSync(workspace).filter((name) => name.endsWith(".py"))).toEqual(["HelloWorld.py"]);
    expect(stdout).toContain(join(workspace, "HelloWorld.py"));
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["py-1-01"].status).toBe("done");
  }, 35_000);

  test("shows canonical code and concise output for command-backed replays", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-code-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));
    writeFileSync(join(state, "progress.json"), JSON.stringify({
      version: 1,
      exercises: {
        "py-1-01": {
          status: "done",
          at: "2026-01-01T00:00:00.000Z",
          firstAt: "2026-01-01T00:00:00.000Z",
          via: "self",
        },
      },
    }));

    const proc = Bun.spawn([
      "python3",
      DRIVER,
      process.execPath,
      "run",
      ENTRY,
      "learn",
      "--plain",
    ], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("Code");
    expect(stdout).toContain("apples = 5");
    expect(stdout).toContain('print("Bananas:", bananas)');
    expect(stdout).toContain("Output");
    expect(stdout).toContain("Apples: 5");
    expect(stdout).not.toContain('"exerciseId": "py-2-01"');
    expect(existsSync(join(workspace, "basket_of_fruits.py"))).toBe(true);
  }, 35_000);

  test("runs selected-book shorthand directly without dragging the bookmark back", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-shorthand-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));
    writeFileSync(join(state, "progress.json"), JSON.stringify({
      version: 1,
      exercises: {},
      position: "py-7-01",
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["2.1", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("py-2-01");
    expect(existsSync(join(workspace, "basket_of_fruits.py"))).toBe(true);
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    // Completing an earlier exercise fills a gap; the reader's place stays put.
    expect(progress.position).toBe("py-7-01");
    expect(progress.exercises["py-2-01"].status).toBe("done");
  }, 35_000);

  test("drills from progress into a chapter and runs the selected exercise", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-progress-menu-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["4", "2", "py-2-01", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("AI First Python Programming progress");
    expect(stdout).toContain("Chapter 2: Core Concepts");
    expect(existsSync(join(workspace, "basket_of_fruits.py"))).toBe(true);
  }, 35_000);

  test("prints the progress blocks once per menu visit, not on every return", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-header-once-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        // A search miss, then View progress → Chapter 2 → Esc → empty Chapter 8 →
        // Esc, then Esc on the main menu, then Exit.
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["zzzz qqqq", "4", "2", "", "8", "", "", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("No exercise matches");
    expect(stdout).toContain("No exercises in this chapter.");
    expect(stdout.match(/workspace: /g)?.length).toBe(1);
    expect(stdout.match(/AI First Python Programming progress/g)?.length).toBe(1);
  }, 35_000);

  test("treats text typed on a search-results list as a new search", async () => {
    // java 3.2b: the text was discarded and item 1 opened.
    root = mkdtempSync(join(tmpdir(), "aifirst-native-research-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["coffee", "class", "", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("Choose the exercise matching coffee");
    expect(stdout).toContain("Choose the exercise matching class");
    expect(stdout).not.toContain("PRESS ENTER TO RUN THIS PROMPT");
  }, 35_000);

  test("reads an arbitrary exercise without writing or completing it", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-read-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["3", "2", "py-2-01", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("Basket of Fruits");
    expect(stdout).toContain("apples = 5");
    expect(existsSync(join(workspace, "basket_of_fruits.py"))).toBe(false);
    // Reading is not progress: nothing is recorded and the bookmark stays unset.
    const progressPath = join(state, "progress.json");
    const progress = existsSync(progressPath) ? JSON.parse(readFileSync(progressPath, "utf8")) : { exercises: {} };
    expect(progress.position).toBeUndefined();
    expect(progress.exercises).toEqual({});
  }, 35_000);

  test("Read shows an earlier exercise's file and a run helper collapsed under a label (book run 7, py 6.1)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-read-companions-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { py: workspace } }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["3", "2", "py-6-07", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toMatch(/Code - robot_pets\.py \(from py-6-06\): \d+ lines, not shown/);
    expect(stdout).toMatch(/Code - run_shelter\.py \(not in the book, used to run it\): \d+ lines, not shown/);
  }, 35_000);

  test("changes books and activates the remembered workspace without restarting", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-change-book-"));
    const state = join(root, "state");
    const pythonWorkspace = join(root, "python-workspace");
    const home = join(root, "home");
    mkdirSync(state, { recursive: true });
    mkdirSync(pythonWorkspace, { recursive: true });
    const content = resolveContent().content;
    const python = content.books.find((candidate) => candidate.tag === "py")!;
    const java = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: python.id,
      workspaces: { py: pythonWorkspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["5", "java", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("AI First Java Programming");
    const config = JSON.parse(readFileSync(join(state, "config.json"), "utf8"));
    expect(config.book).toBe(java.id);
    expect(config.workspaces.java).toBe(join(home, "aifirst", "java"));
    expect(existsSync(config.workspaces.java)).toBe(true);
  }, 35_000);

  test("accepts a book tag at the main menu before resolving shorthand", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-book-tag-"));
    const state = join(root, "state");
    const javaWorkspace = join(root, "java-workspace");
    const home = join(root, "home");
    mkdirSync(state, { recursive: true });
    mkdirSync(javaWorkspace, { recursive: true });
    const content = resolveContent().content;
    const java = content.books.find((candidate) => candidate.tag === "java")!;
    const python = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: java.id,
      workspaces: { java: javaWorkspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["py", "2.1", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).not.toContain("Choose the exercise matching py");
    expect(stdout).toContain("py-2-01");
    const config = JSON.parse(readFileSync(join(state, "config.json"), "utf8"));
    expect(config.book).toBe(python.id);
    expect(existsSync(join(config.workspaces.py, "basket_of_fruits.py"))).toBe(true);
  }, 35_000);

  test("uses a full id to cross books and activate the owning workspace", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-cross-book-id-"));
    const state = join(root, "state");
    const javaWorkspace = join(root, "java-workspace");
    const home = join(root, "home");
    mkdirSync(state, { recursive: true });
    mkdirSync(javaWorkspace, { recursive: true });
    const content = resolveContent().content;
    const java = content.books.find((candidate) => candidate.tag === "java")!;
    const python = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: java.id,
      workspaces: { java: javaWorkspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["py-2-01", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("py-2-01");
    const config = JSON.parse(readFileSync(join(state, "config.json"), "utf8"));
    expect(config.book).toBe(python.id);
    expect(existsSync(join(config.workspaces.py, "basket_of_fruits.py"))).toBe(true);
  }, 35_000);

  test("does not truncate decimal shorthand into a numbered search result", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-decimal-picker-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["Basket of Fruits", "2.1", "1", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    // "2.1" on the results list is a new search (shorthand for py-2-01), not item 2.
    expect(stdout).toContain("type an exercise ID or other words to search again");
    expect(stdout).toContain("py-2-01: Basket of Fruits");
    expect(existsSync(join(workspace, "basket_of_fruits.py"))).toBe(true);
  }, 35_000);

  /** Run py-2-01 over a reader-edited basket_of_fruits.py with these menu answers. */
  async function learnOverEditedFile(prefix: string, answers: string[]) {
    root = mkdtempSync(join(tmpdir(), prefix));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    const learnerCode = "print('my own work')\n";
    const learnerFile = join(workspace, "basket_of_fruits.py");
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));
    writeFileSync(learnerFile, learnerCode);

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(answers),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;
    const progressPath = join(state, "progress.json");
    const progress = existsSync(progressPath) ? JSON.parse(readFileSync(progressPath, "utf8")) : { exercises: {} };
    return { proc, stdout, stderr, learnerCode, learnerFile, workspace, progress };
  }

  test("never carries a captured force flag into a learner-owned file", async () => {
    // 3 = cancel at the file question, then the stopped menu: 2 = menu, 6 = exit.
    const { proc, stdout, stderr, learnerCode, learnerFile, progress } =
      await learnOverEditedFile("aifirst-native-owned-file-", ["2.1", "3", "2", "6"]);

    expect(proc.exitCode, stderr).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("basket_of_fruits.pyhasyourchanges");
    expect(flat).toContain("Keepmyversionandrunit");
    expect(flat).toContain("Leftbasket_of_fruits.pyasitis");
    // Nothing ran, so the menu says so rather than "Lesson complete" (java r3 N5).
    expect(stdout).toContain("Stopped; nothing was run");
    // A file choice is not a replay failure (java r3 1.8).
    expect(stdout).not.toContain("replay stopped");
    expect(readFileSync(learnerFile, "utf8")).toBe(learnerCode);
    expect(progress.exercises).toEqual({});
  }, 35_000);

  test("runs the reader's edited file when they keep it", async () => {
    const { proc, stdout, stderr, learnerCode, learnerFile, workspace } =
      await learnOverEditedFile("aifirst-native-keep-file-", ["2.1", "1", "1", "5"]);

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    expect(stdout).toContain("my own work");
    expect(stdout).toContain("running your version of basket_of_fruits.py");
    expect(stdout).not.toContain("replay stopped");
    expect(readFileSync(learnerFile, "utf8")).toBe(learnerCode);
    expect(existsSync(join(workspace, "basket_of_fruits.py.mine"))).toBe(false);
  }, 35_000);

  test("saves the reader's edits as .mine when they take the book's version", async () => {
    const { proc, stdout, stderr, learnerCode, learnerFile, workspace } =
      await learnOverEditedFile("aifirst-native-replace-file-", ["2.1", "2", "1", "5"]);

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    expect(stdout).toContain("saved your version of basket_of_fruits.py as basket_of_fruits.py.mine");
    expect(stdout).not.toContain("replay stopped");
    const book = resolveContent().content.steps.find((candidate) => candidate.id === "py-2-01")!;
    expect(readFileSync(learnerFile, "utf8").trimEnd()).toBe(book.response.trimEnd());
    expect(readFileSync(join(workspace, "basket_of_fruits.py.mine"), "utf8")).toBe(learnerCode);
  }, 35_000);

  test("offers the book's version, not Keep, for a changed file of a finished multi-file project (book run 7, py 9.19)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-9-19-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { py: workspace } }));
    seedScaffold(workspace, content.steps.find((candidate) => candidate.id === "py-9-01")!, content);
    const constants = join(workspace, "constants.py");
    const edited = readFileSync(constants, "utf8").replace("PLAYER_SPEED = 180.0", "PLAYER_SPEED = 240.0");
    writeFileSync(constants, edited);
    // The dependency check only imports pygame and Pillow; nothing here runs the game.
    const modules = join(root, "modules");
    for (const name of ["pygame", "PIL"]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(join(modules, name, "__init__.py"), "");
    }

    // 2 = cancel at the file question, then the stopped menu: 2 = menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["9.2", "2", "2", "6"]),
        PYTHONPATH: modules,
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("constants.pydiffersfromthebook'spy-9-01version");
    expect(flat).toContain("Yourworkspacealreadyhas5filesthisexercisewrites");
    expect(flat).toContain("Keepingyourversionisn'toffered");
    expect(flat).toContain("Usethebook'sversion(yoursissavedasconstants.py.mine)");
    expect(flat).not.toContain("Keepmyversion");
    expect(flat).toContain("Leftconstants.pyasitis;nothingwasrunorrecorded");
    // Cancel means nothing was written, not even the step's new image.
    expect(existsSync(join(workspace, "assets", "fox.png"))).toBe(false);
    expect(readFileSync(constants, "utf8")).toBe(edited);
  }, 35_000);

  test("Continue after re-running an exercise of a finished book goes to the next one in book order (book run 7, py R.3)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-continue-finished-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { py: workspace } }));
    const done = { status: "done", at: "2026-01-01T00:00:00.000Z", firstAt: "2026-01-01T00:00:00.000Z", via: "self" };
    const exercises = Object.fromEntries(content.examples.filter((example) => example.bookId === book.id).map((example) => [example.id, done]));
    writeFileSync(join(state, "progress.json"), JSON.stringify({ version: 1, exercises }));

    const following = nextInBook(content, content.examples.find((example) => example.id === "py-2-01")!)!;
    // py-2-01: 1 = run; Lesson complete: 1 = Continue (the next in book order); 1 = run; then 5 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["py-2-01", "1", "1", "1", "5"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    // Not "Continue to the next exercise", which went to the main menu.
    expect(flat).toContain(`Lessoncomplete1)Continuewith${following.id}:`);
    expect(flat).toContain(`Running${following.id}`);
  }, 35_000);

  test("Continue after the book's last exercise names the next unfinished one, or is left out (book run 7, py R2.1)", () => {
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    const scope = { kind: "book", book } as const;
    const inBook = content.examples.filter((example) => example.bookId === book.id);
    const done = { status: "done", at: "2026-01-01T00:00:00.000Z", firstAt: "2026-01-01T00:00:00.000Z", via: "self" } as const;
    const finished = { version: 1, exercises: Object.fromEntries(inBook.map((example) => [example.id, done])) } as Parameters<typeof continueTarget>[2];
    const byId = (id: string) => content.examples.find((example) => example.id === id)!;
    // A finished book: nothing to continue with, so the menu offers no Continue.
    expect(continueTarget(content, byId("py-10-03"), finished, scope)).toBeUndefined();
    // Elsewhere Continue stays the next exercise in book order.
    expect(continueTarget(content, byId("py-2-01"), finished, scope)?.id).toBe(nextInBook(content, byId("py-2-01"))!.id);
    // An exercise left unfinished earlier in the book is named.
    const { ["py-3-02"]: _left, ...rest } = finished!.exercises;
    expect(continueTarget(content, byId("py-10-03"), { ...finished!, exercises: rest }, scope)?.id).toBe("py-3-02");
  });

  test("Cancel at the edited-file question after going back puts the later steps' files back (book run 7, py R.2)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-go-back-cancel-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { py: workspace } }));
    // The finished chapter 10 project, recorded as py-10-03's output.
    const store = new GeneratedFileStore(join(state, "generated-files"));
    const last = content.steps.find((candidate) => candidate.id === "py-10-03") as ReplayStep;
    const files = authoredReplayState(content, last);
    for (const [path, text] of files) {
      const target = join(workspace, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text);
      store.record(target, "py-10-03");
    }
    const constants = join(workspace, "constants.py");
    const edited = readFileSync(constants, "utf8").replace("PLAYER_SPEED = 180.0", "PLAYER_SPEED = 240.0");
    expect(edited).not.toBe(files.get("constants.py"));
    writeFileSync(constants, edited);
    const modules = join(root, "modules");
    for (const name of ["pygame", "PIL"]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(join(modules, name, "__init__.py"), "");
    }

    // 2 = go back, 2 = cancel at constants.py; the stopped menu: 2 = learning menu; 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["py-9-02", "2", "2", "2", "6"]),
        PYTHONPATH: modules,
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("py-9-02isanearlierstep");
    // The notice names the reader's edited file, not only the newer ones (book run 7, py RECHECK3).
    const notice = flat.slice(flat.indexOf("py-9-02isanearlierstep"), flat.indexOf("Thisisanearlierstep"));
    expect(notice).toContain("Also,youchangedconstants.py:you'llbeaskedbeforeit'sreplaced.");
    // The edited file is said after the counted list, not inside it, so "replaces N newer files"
    // lists N entries (book run 7, py R4.2).
    const counted = Number(notice.match(/replaces(\d+)newerfile/)?.[1]);
    const listed = notice.slice(0, notice.indexOf("Also,youchanged")).match(/\(nowfrom/g)?.length;
    expect(listed).toBe(counted);
    expect(notice.indexOf("Also,youchanged")).toBeGreaterThan(notice.lastIndexOf("(nowfrom"));
    expect(flat).toContain("Leftconstants.pyasitisandkeptthelatestproject;nothingwaschanged,runorrecorded");
    expect(flat).not.toContain("Runtheprogramagain");
    // Every file is as it was: the later steps' files are back, the reader's edit kept.
    for (const [path, text] of files) {
      if (path === "constants.py") continue;
      expect(existsSync(join(workspace, path)), path).toBe(true);
      expect(readFileSync(join(workspace, path), "utf8"), path).toBe(text);
    }
    expect(existsSync(join(workspace, "level_editor.py"))).toBe(true);
    expect(readFileSync(constants, "utf8")).toBe(edited);
  }, 35_000);

  test("keeps the latest project when an earlier step would roll it back, and prepares the step in a temporary copy (10.11)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-older-step-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const env = {
      ...process.env,
      AIFIRST_STATE_DIR: state,
      AIFIRST_HOME_OVERRIDE: home,
      AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      NO_COLOR: "1",
    };
    for (const id of ["java-2-10", "java-2-12"]) {
      const applied = Bun.spawnSync([process.execPath, "run", ENTRY, "apply", id], { cwd: root, env });
      expect(applied.exitCode, applied.stderr.toString()).toBe(0);
    }
    const file = join(workspace, "WelcomeNameInput.java");
    const latest = readFileSync(file, "utf8");

    // 1 = keep the latest project (temporary copy), then "Your program is
    // ready": 4 = menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: { ...env, AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-2-10", "1", "4", "6"]) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("java-2-10isanearlierstep");
    expect(flat).toContain("WelcomeNameInput.java(nowfromjava-2-12)");
    expect(flat).toContain("Keepthelatestprojectandrunthisstepinatemporarycopy");
    expect(flat).toContain("Keptthelatestproject.java-2-10runsinatemporarycopy");
    expect(stdout).not.toContain("replay stopped");
    expect(stdout).toContain("Your program is ready");
    expect(readFileSync(file, "utf8")).toBe(latest);
    // The book's java-2-10 version is what runs, outside the workspace.
    const copy = join(state, "earlier-step", "java-2-10", "WelcomeNameInput.java");
    const step = content.steps.find((candidate) => candidate.id === "java-2-10")!;
    expect(readFileSync(copy, "utf8").trimEnd()).toBe(step.response.trimEnd());
  }, 35_000);

  test("names the exercise that restores the latest shared project when offering to go back (6.21b)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-go-back-hint-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "mvn"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "mvn"), 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      AIFIRST_STATE_DIR: state,
      AIFIRST_HOME_OVERRIDE: join(root, "home"),
      AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      NO_COLOR: "1",
    };
    for (let index = 1; index <= 15; index++) {
      const id = `java-6-${String(index).padStart(2, "0")}`;
      const applied = Bun.spawnSync([process.execPath, "run", ENTRY, "apply", id], { cwd: root, env });
      expect(applied.exitCode, applied.stderr.toString()).toBe(0);
    }
    const app = join(workspace, "chapter-6-testing", "src", "main", "java", "ThermostatApp.java");
    const latest = readFileSync(app, "utf8");

    // 1 = keep the latest project: java-6-03 runs in a temporary copy (the
    // book's chapter 10 walkthrough re-runs java-8-01 this way for Fig 10-5,
    // book run 7, java 10.11). Then Lesson complete: 2 = menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: { ...env, AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-03", "1", "2", "6"]) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("src/main/java/ThermostatApp.java(nowfromjava-6-13)");
    expect(flat).toContain("Gobacktothisstep(rerunjava-6-15toreturn)");
    expect(stdout).toContain("$ mvn test");
    expect(stdout).toContain("Lesson complete");
    expect(stdout).not.toContain("Stopped; nothing was run");
    expect(readFileSync(app, "utf8")).toBe(latest);
    const copy = join(state, "earlier-step", "java-6-03", "chapter-6-testing");
    expect(existsSync(join(copy, "src", "test", "java", "ThermostatTest.java"))).toBe(true);
    expect(existsSync(join(copy, "src", "main", "java", "TemperatureSensor.java"))).toBe(false);
  }, 60_000);

  test("asks before re-running java-11-01 over java-11-02's project, and keeping it changes nothing (book run 7, java 11.23)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-replay-go-back-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    // The project as java-11-02's lesson leaves it, recorded as its output.
    const store = new GeneratedFileStore(join(state, "generated-files"));
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    const files = authoredReplayState(content, second);
    for (const [path, text] of files) {
      const target = join(workspace, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text);
      store.record(target, "java-11-02");
    }

    // Typed by id from the main menu, as the reader did; 1 = keep, then the
    // stopped menu: 2 = learning menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        NO_COLOR: "1",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-11-01", "1", "2", "6"]),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toMatch(/java-11-01isanearlierstep:goingbackreplaces\d+newerfileswiththeversionsfromjava-11-01andremoves\d+fileslaterexercisesadded/);
    expect(flat).toContain("Keepthelatestprojectandjustreadthisstep(nothingruns)");
    expect(flat).toContain("Gobacktothisstepandrunit(rerunjava-11-02toreturn)");
    expect(flat).toContain("Keptthelatestproject;nothingwaschanged,runorrecorded");
    expect(stdout).toContain("Stopped; nothing was run");
    for (const [path, text] of files) expect(readFileSync(join(workspace, path), "utf8"), path).toBe(text);
  }, 60_000);

  test("the stopped menu of a finished exercise offers no run, since nothing ran (book run 7, java R.1)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-stopped-no-run-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const done = { status: "done", at: "2026-01-01T00:00:00.000Z", firstAt: "2026-01-01T00:00:00.000Z", via: "self" };
    writeFileSync(join(state, "progress.json"), JSON.stringify({ version: 1, exercises: { "java-11-01": done, "java-11-02": done } }));
    const store = new GeneratedFileStore(join(state, "generated-files"));
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    for (const [path, text] of authoredReplayState(content, second)) {
      const target = join(workspace, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text);
      store.record(target, "java-11-02");
    }

    // 1 = keep and read; the stopped menu: 2 = learning menu; 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        NO_COLOR: "1",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-11-01", "1", "2", "6"]),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("Stopped;nothingwasrun1)Continuewithjava-11-02:");
    expect(flat).toContain("2)Returntothelearningmenu");
    expect(flat).not.toContain("Runtheprogramagain");
  }, 60_000);

  test("after going back and forward again, the latest step is still the furthest one reached (book run 7, java R.3)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-furthest-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const done = { status: "done", at: "2026-01-01T00:00:00.000Z", firstAt: "2026-01-01T00:00:00.000Z", via: "self" };
    const finished = ["java-12-03", "java-12-04", "java-12-05", "java-12-06"];
    writeFileSync(join(state, "progress.json"), JSON.stringify({ version: 1, exercises: Object.fromEntries(finished.map((id) => [id, done])) }));
    // The reader went back and ran forward again only as far as java-12-04.
    const store = new GeneratedFileStore(join(state, "generated-files"));
    const reached = content.steps.find((candidate) => candidate.id === "java-12-04") as ReplayStep;
    for (const [path, text] of authoredReplayState(content, reached)) {
      const target = join(workspace, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text);
      store.record(target, "java-12-04");
    }

    // 1 = keep and read; the stopped menu: 3 = learning menu; 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        NO_COLOR: "1",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-12-03", "1", "3", "6"]),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("java-12-03isanearlierstep");
    expect(flat).toContain("Gobacktothisstepandrunit(rerunjava-12-06toreturn)");
    // Kept at java-12-04, the project is still behind java-12-06 (book run 7, java R.3).
    expect(flat).toContain("Stopped;nothingwasrun1)Returntothelateststep(rerunjava-12-06)2)Continuewithjava-12-04:");
    // The notice wraps under its own text, not at column 1 (book run 7, java R.2).
    const lines = stdout.split(/\r?\n/);
    const notice = lines.findIndex((line) => line.includes("java-12-03 is an earlier step:"));
    expect(lines[notice]!.length).toBeLessThanOrEqual(80);
    expect(lines[notice + 1]).toMatch(/^ {4}\S/);
    expect(lines.slice(notice, notice + 4).join(" ")).toContain("so the project is");
  }, 60_000);

  test("after going back, offers the latest step first and continues in book order (book run 7, java 6.4)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-after-go-back-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "mvn"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "mvn"), 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      AIFIRST_STATE_DIR: state,
      AIFIRST_HOME_OVERRIDE: join(root, "home"),
      AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      NO_COLOR: "1",
    };
    for (let index = 1; index <= 15; index++) {
      const id = `java-6-${String(index).padStart(2, "0")}`;
      const applied = Bun.spawnSync([process.execPath, "run", ENTRY, "apply", id], { cwd: root, env });
      expect(applied.exitCode, applied.stderr.toString()).toBe(0);
    }
    const app = join(workspace, "chapter-6-testing", "src", "main", "java", "ThermostatApp.java");
    const latest = readFileSync(app, "utf8");

    // 2 = go back to java-6-03; then 1 = return to the latest step (java-6-15
    // runs again); then that lesson's menu: 2 = learning menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: { ...env, AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-03", "2", "1", "2", "6"]) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    // Not "Continue to the next exercise", which went to java-7-01 with the ch6 project rolled back.
    expect(flat).toContain("Lessoncomplete1)Returntothelateststep(rerunjava-6-15)2)Continuewithjava-6-04:");
    expect(flat).toContain("java-6-15:");
    // Running java-6-15 again put the latest project back.
    expect(readFileSync(app, "utf8")).toBe(latest);
    expect(existsSync(join(workspace, "java-7"))).toBe(false);
  }, 90_000);

  test("keeps offering the latest step after continuing on from a go-back (book run 7, py R2.3, java R.3)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-behind-latest-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "mvn"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "mvn"), 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      AIFIRST_STATE_DIR: state,
      AIFIRST_HOME_OVERRIDE: join(root, "home"),
      AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      NO_COLOR: "1",
    };
    for (let index = 1; index <= 15; index++) {
      const id = `java-6-${String(index).padStart(2, "0")}`;
      const applied = Bun.spawnSync([process.execPath, "run", ENTRY, "apply", id], { cwd: root, env });
      expect(applied.exitCode, applied.stderr.toString()).toBe(0);
    }
    const done = { status: "done", at: "2026-01-01T00:00:00.000Z", firstAt: "2026-01-01T00:00:00.000Z", via: "self" };
    const finished = Array.from({ length: 15 }, (_, index) => [`java-6-${String(index + 1).padStart(2, "0")}`, done]);
    writeFileSync(join(state, "progress.json"), JSON.stringify({ version: 1, exercises: Object.fromEntries(finished) }));
    const app = join(workspace, "chapter-6-testing", "src", "main", "java", "ThermostatApp.java");
    const latest = readFileSync(app, "utf8");

    // 2 = go back to java-6-03; 2 = continue with java-6-04; then java-6-04's
    // menu: 1 = return to the latest step; then java-6-15's: 2 = learning menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: { ...env, AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-03", "2", "2", "1", "2", "6"]) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("Lessoncomplete1)Returntothelateststep(rerunjava-6-15)2)Continuewithjava-6-04:");
    // java-6-04 is not the step gone back to, and the project is still behind.
    expect(flat).toContain("Lessoncomplete1)Returntothelateststep(rerunjava-6-15)2)Continuewithjava-6-05:");
    expect(readFileSync(app, "utf8")).toBe(latest);
    // At the latest step again, it is no longer offered.
    const after = flat.slice(flat.lastIndexOf("Lessoncomplete"));
    expect(after).not.toContain("Returntothelateststep");
  }, 120_000);

  test("offers Keep / Use the book's version / Cancel for an edited prerequisite file (6.22)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-edited-prerequisite-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "mvn"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "mvn"), 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      AIFIRST_STATE_DIR: state,
      AIFIRST_HOME_OVERRIDE: join(root, "home"),
      AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      NO_COLOR: "1",
    };
    const applied = Bun.spawnSync([process.execPath, "run", ENTRY, "apply", "java-6-04"], { cwd: root, env });
    expect(applied.exitCode, applied.stderr.toString()).toBe(0);
    const test = join(workspace, "chapter-6-testing", "src", "test", "java", "RestaurantTest.java");
    writeFileSync(test, "// mine\n");

    // 3 = cancel, then 2 = menu, 6 = exit.
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: { ...env, AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-15", "3", "2", "6"]) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    const flat = stdout.replace(/\s+/g, "");
    expect(flat).toContain("RestaurantTest.javahasyourchanges");
    expect(flat).toContain("Keepmyversion");
    expect(flat).toContain("Usethebook'sversion(yoursissavedasRestaurantTest.java.mine)");
    expect(flat).not.toContain("--force");
    expect(readFileSync(test, "utf8")).toBe("// mine\n");
  }, 60_000);

  test("asks the learner to run the finished program before completion", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-finished-run-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["1", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("Your program is ready");
    expect(stdout).toContain("Run the program");
    expect(stdout).toContain("Running py-1-01");
  }, 35_000);

  test("prepares the Chapter 6 Maven prerequisite and compiles without a launch prompt", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-java-compile-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    const bin = join(root, "bin");
    const mavenLog = join(root, "maven.log");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const mvn = join(bin, "mvn");
    writeFileSync(mvn, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$AIFIRST_MAVEN_LOG\"\n");
    chmodSync(mvn, 0o755);
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_MAVEN_LOG: mavenLog,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-01", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("prepared prerequisite chapter-6-testing/pom.xml");
    expect(stdout).not.toContain("Your program is ready");
    expect(stdout).not.toContain("Run the program");
    expect(stdout).not.toContain("Build and verification finished");
    expect(readFileSync(mavenLog, "utf8").trim()).toBe("-B -ntp -Dstyle.color=never -q -DskipTests compile");
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["java-6-01"].status).toBe("done");
  }, 35_000);

  test("shows Maven test names and counts for a test exercise", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-java-tests-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    const bin = join(root, "bin");
    const mavenLog = join(root, "maven.log");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const mvn = join(bin, "mvn");
    // Quiet Maven prints nothing on success; the learner showed only " [0m [".
    writeFileSync(mvn, [
      "#!/bin/sh",
      "printf '%s\\n' \"$*\" >> \"$AIFIRST_MAVEN_LOG\"",
      "case \"$*\" in *-q*) printf '\\033[0m\\033[0m'; exit 0;; esac",
      "echo '[INFO] Downloading from central: https://repo.maven.apache.org/x.pom'",
      "echo '[INFO] Running ThermostatTest'",
      "echo '[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.04 s - in ThermostatTest'",
      "echo '[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0'",
      "echo '[INFO] BUILD SUCCESS'",
      "",
    ].join("\n"));
    chmodSync(mvn, 0o755);
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_MAVEN_LOG: mavenLog,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-03", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(readFileSync(mavenLog, "utf8")).toContain("-B -ntp -Dstyle.color=never test");
    expect(stdout).toContain("Test results");
    expect(stdout).toContain("Running ThermostatTest");
    // The command the book would type is named once, without AI First's output flags (java r3 1.2).
    expect(stdout).toContain("$ mvn test");
    expect(stdout).not.toContain("ran mvn");
    expect(stdout).toContain("Tests run: 1, Failures: 0");
    expect(stdout).not.toContain("Downloading from central");
    expect(stdout).not.toContain("[0m");
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["java-6-03"].status).toBe("done");
  }, 35_000);

  test("shows Maven failure details once and leaves compilation unrecorded", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-java-failure-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    const bin = join(root, "bin");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const mvn = join(bin, "mvn");
    writeFileSync(
      mvn,
      "#!/bin/sh\ni=1\nwhile [ \"$i\" -le 45 ]; do echo \"noise $i\" >&2; i=$((i + 1)); done\necho \"maven exploded\" >&2\nexit 7\n",
    );
    chmodSync(mvn, 0o755);
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-6-01", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("compile exited 7");
    expect(stdout).toContain("Command: mvn -q -DskipTests compile");
    // The output is printed once, not again in the result card and the replay message (java 6.18).
    expect(stdout.split("maven exploded").length - 1).toBe(1);
    // ...and once more is not repeated under a replay message (java 6.23); the lesson pauses.
    expect(stdout).not.toContain("replay stopped");
    expect(stdout.split("The output is shown above").length - 1).toBeLessThanOrEqual(1);
    expect(stdout).toContain("Lesson paused");
    expect(stdout).not.toContain("noise 1\n");
    const progressPath = join(state, "progress.json");
    const progress = existsSync(progressPath) ? JSON.parse(readFileSync(progressPath, "utf8")) : { exercises: {} };
    expect(progress.exercises["java-6-01"]).toBeUndefined();
  }, 35_000);

  test("shows command details when a reader-controlled program launch fails", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-program-failure-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    const bin = join(root, "bin");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const java = join(bin, "java");
    writeFileSync(java, "#!/bin/sh\necho \"launch exploded\" >&2\nexit 7\n");
    chmodSync(java, 0o755);
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-1-01", "run", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("Program failure");
    expect(stdout).toContain("run exited 7");
    expect(stdout).toContain("Command: java HelloWorld.java");
    expect(stdout).toContain("launch exploded");
  }, 35_000);

  test("finishes and records a lesson when the learner skips the final run", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-finish-without-run-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = resolveContent().content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["1", "finish", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("The final run was skipped");
    expect(stdout).not.toContain("  Output\r\n");
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["py-1-01"].status).toBe("done");
  }, 35_000);

  test("walks every prompt of a multi-step exercise in order", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-multi-step-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["java", "javac"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, tool), 0o755);
    }
    const { content } = resolveContent();
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    const example = content.examples.find((candidate) => candidate.id === "java-3-01")!;
    expect(example.steps.length).toBe(3);
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { java: workspace },
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["java-3-01", "run", "run", "continue", "continue", "finish", "exit"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    // Each prompt is introduced, in book order, before the next one builds on it.
    const headings = example.steps.map((step) => stdout.indexOf(`${step.id}: ${example.title}`));
    expect(headings.every((position) => position >= 0), stdout).toBe(true);
    expect([...headings].sort((a, b) => a - b)).toEqual(headings);
    expect(stdout).toContain("Step 1 of 3 is ready");
    // After a run the menu no longer says the step is ready (java 2.9).
    expect(stdout).toContain("Step 1 of 3 ran cleanly");
    // A clean intermediate step can run again, as its explanation invites (java 2.1, py 3.9).
    expect(stdout).toContain("Run this version again");
    expect(stdout.split("Running java-3-01.1").length - 1).toBe(2);
    expect(stdout).toContain("Step 2 of 3 is ready");
    for (const step of example.steps) {
      const file = step.response.match(/public class (\w+)/)![1];
      expect(existsSync(join(workspace, `${file}.java`)), file).toBe(true);
    }
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["java-3-01"].status).toBe("done");
  }, 60_000);

  test("keeps navigation available after every exercise is handled", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-native-complete-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const content = resolveContent().content;
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({
      version: 1,
      book: book.id,
      workspaces: { py: workspace },
    }));
    writeFileSync(join(state, "progress.json"), JSON.stringify({
      version: 1,
      exercises: Object.fromEntries(
        content.examples
          .filter((example) => example.bookId === book.id)
          .map((example) => [example.id, {
            status: "done",
            at: "2026-01-01T00:00:00.000Z",
            via: "self",
          }]),
      ),
    }));

    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["5"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, stderr).toBe(0);
    expect(stdout).toContain("You have completed every exercise in");
    expect(stdout).toContain("Browse chapters and run an exercise");
    expect(stdout).toContain("View progress");
  }, 35_000);
});

describe("native replay result classification", () => {
  test("allows harmless stderr when the captured exit code matches", () => {
    const operation = {
      type: "command" as const,
      command: ["python3", "smoke.py"],
      expectedExitCode: 0,
      expectedStderr: "",
    };
    const result = {
      files: [],
      ok: false,
      text: "ALSA warning\nexit code 0",
      command: {
        command: operation.command,
        exitCode: 0,
        stdout: "OK\n",
        stderr: "ALSA warning\n",
        matchesExpected: false,
      },
    };
    expect(replayOperationFailed(operation, result)).toBe(false);
  });

  test("still fails commands whose exit code differs from the capture", () => {
    const operation = { type: "command" as const, command: ["false"], expectedExitCode: 1 };
    const result = {
      files: [],
      ok: false,
      text: "exit code 0",
      command: {
        command: operation.command,
        exitCode: 0,
        stdout: "",
        stderr: "",
        matchesExpected: false,
      },
    };
    expect(replayOperationFailed(operation, result)).toBe(true);
  });

  test("introduces an exercise before its replay operations", () => {
    const content = resolveContent().content;
    const example = content.examples.find((candidate) => candidate.id === "py-9-02")!;
    const step = example.steps.at(-1)!;
    const introduction = exerciseIntroduction(example, step);
    expect(introduction).toContain("py-9-02: Add a Fox Enemy");
    expect(introduction).toContain(example.chapterTitle);
    expect(introduction).toContain(step.prompt);
    expect(introduction).not.toContain("(not in the book)");
  });

  test("labels a step the tool adds on its prompt screen, as Browse does (book run 7, java 6.2)", () => {
    const content = resolveContent().content;
    const example = content.examples.find((candidate) => candidate.id === "java-6-16")!;
    const introduction = exerciseIntroduction(example, example.steps.at(-1)!);
    expect(introduction).toContain(`java-6-16: ${example.title} (not in the book)`);
  });

  test("labels a step the tool adds in the Read view heading and on Continue (book run 7, java 6.2)", () => {
    const content = resolveContent().content;
    const added = content.examples.find((candidate) => candidate.id === "java-6-16")!;
    const before = content.examples.find((candidate) => candidate.id === "java-6-10")!;
    expect(nextInBook(content, before)?.id).toBe("java-6-16");
    expect(continueLabel(added)).toBe(`Continue with java-6-16: ${added.title} (not in the book)`);
    expect(continueLabel(before)).toBe(`Continue with java-6-10: ${before.title}`);
    const heading = (example: typeof added) => (exerciseDocument(example)[0] as { text: string }).text.split("\n")[0];
    expect(heading(added)).toBe(`**${added.title}** (not in the book)  ·  java-6-16`);
    expect(heading(before)).toBe(`**${before.title}**  ·  java-6-10`);
  });

  test("renders a condensed unified diff instead of the full edited file", () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const after = [...before];
    after[9] = "line 10 changed";
    const rendered = editDiff("example.py", before.join("\n"), after.join("\n"));
    expect(rendered).toContain("--- a/example.py");
    expect(rendered).toContain("+++ b/example.py");
    expect(rendered).toContain("-line 10");
    expect(rendered).toContain("+line 10 changed");
    expect(rendered).toContain("@@");
    expect(rendered).not.toContain(" line 1\n");
    expect(rendered).not.toContain(" line 20\n");
  });

  test("pauses a failed lesson with Try again, even when the exercise was already done", () => {
    // java 6.22: a failed re-run showed "Lesson complete" with only Continue.
    expect(postLessonState("done", true)).toEqual({ heading: "Lesson paused", retry: true, skipped: false });
    expect(postLessonState(undefined, true).retry).toBe(true);
    expect(postLessonState("done", false)).toEqual({ heading: "Lesson complete", retry: false, skipped: false });
    expect(postLessonState("skipped", false).heading).toBe("Lesson finished");
    expect(postLessonState(undefined, false).heading).toBe("Lesson paused");
    expect(postLessonState("done", false, true)).toEqual({ heading: "Stopped; nothing was run", retry: false, skipped: false });
    expect(postLessonState(undefined, false, true).retry).toBe(true);
  });
});

describe("which files a run shows and runs (book run 7, A3/A4/A7)", () => {
  const { content } = resolveContent();
  const exercise = (id: string) => {
    const step = content.steps.find((candidate) => candidate.id === id)!;
    return { step, example: content.examples.find((candidate) => candidate.id === step.exampleId)! };
  };

  // The run lines resolve paths for the platform (backslashes and a drive letter on
  // Windows); compare them POSIX-style.
  const slashes = (lines: string[]) => lines.map((line) => line.replaceAll("\\", "/").replace(/\b[A-Za-z]:(?=\/)/g, ""));

  test("names main.py when it runs beside the level editor, not level_editor.py (py 10.18)", () => {
    const { example, step } = exercise("py-10-01");
    const prepared = { path: "/ws/py/level_editor.py", cwd: "/ws/py", wrote: false };
    expect(slashes(preparedRunLines(example, step, prepared, content, "main.py"))).toEqual(["using /ws/py/main.py"]);
    expect(slashes(preparedRunLines(example, step, prepared, content))).toEqual(["using /ws/py/level_editor.py"]);
  });

  test("names the run helper that runs, labelled as not in the book (java 8.22a, 9.6a)", () => {
    const { example, step } = exercise("java-9-04");
    const lines = slashes(preparedRunLines(example, step, { path: "/ws/java/java-9/src/main/java/FarmersMarketApp.java", cwd: "/ws/java/java-9", wrote: true }, content));
    expect(lines).toEqual([
      "wrote /ws/java/java-9/src/main/java/FarmersMarketApp.java",
      "running /ws/java/java-9/src/main/java/FarmersMarketBookRun.java (not in the book, used to run FarmersMarketApp.java)",
    ]);
    const tests = exercise("py-7-05");
    expect(slashes(preparedRunLines(tests.example, tests.step, { path: "/ws/py/py-7-05/pet_talents.py", cwd: "/ws/py/py-7-05", wrote: false }, content)))
      .toEqual(["running /ws/py/py-7-05/run_tests.py (not in the book, used to run pet_talents.py)"]);
  });

  test("keeps the project folder in Also prepared paths (java 8.22c, 9.6b)", () => {
    const shown = preparedDisplay("/ws/java/java-8/src/main/java/Song.java", ["pom.xml", "src/main/java/PlaylistApp.java"], "/ws/java/java-8", "/ws/java");
    expect(shown).toBe("Prepared java-8/src/main/java/Song.java\nAlso prepared java-8/pom.xml, java-8/src/main/java/PlaylistApp.java");
  });

  test("offers a project replay that launched its program a run again (java 11.24)", () => {
    expect(rerunsBuiltProject(exercise("java-11-01").step as ReplayStep)).toBe(true);
    expect(rerunsBuiltProject(exercise("java-11-02").step as ReplayStep)).toBe(true);
    expect(rerunsBuiltProject(exercise("java-2-01").step as ReplayStep)).toBe(false);
  });
});
