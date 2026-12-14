import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executePreparedExercise } from "../src/commands/run";
import { resolveContent } from "../src/content";
import type { ReplayStep } from "../src/content/types";
import { replayCommandJson } from "../src/commands/replay";
import { editedFilesNote, exampleIdHint, indentedLines, mavenTestRunDisplay, readableAifirstCommand, summarizeReplayExecute } from "../src/learn/native";
import { errorLines, glyph } from "../src/output";

const suite = process.platform === "win32" ? describe.skip : describe;
const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const DRIVER = join(import.meta.dir, "fixtures", "native-learn-driver.py");
const { content } = resolveContent();
let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

describe("learner polish", () => {
  test("shows the book's CLI calls without their machine flags", () => {
    expect(readableAifirstCommand("aifirst run java-6-01 --force --format json")).toBe("aifirst run java-6-01");
    expect(readableAifirstCommand("aifirst replay execute java-12-03 --format json")).toBe("aifirst replay execute java-12-03");
    expect(readableAifirstCommand("python3 hello.py --format json")).toBe("python3 hello.py --format json");
  });

  test("leads a replayed Maven test run with its result, within the card (book run 7, java recheck 4 O.2)", () => {
    const operation = {
      type: "command" as const,
      command: ["mvn", "-q", "clean", "test"],
      expectedExitCode: 0,
      display: { toolName: "Bash", command: "mvn clean test" },
    };
    const classes = Array.from({ length: 13 }, (_, index) => [
      `[INFO] Running com.example.finance.Service${index}Test`,
      `[INFO] Tests run: 7, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s -- in com.example.finance.Service${index}Test`,
    ]).flat();
    const stdout = [
      "[INFO] Scanning for projects...",
      ...Array.from({ length: 12 }, (_, index) => `[INFO] --- plugin ${index} ---`),
      ...classes,
      "[INFO] Results:",
      "[INFO] Tests run: 89, Failures: 0, Errors: 0, Skipped: 0",
      "[INFO] BUILD SUCCESS",
    ].join("\n");
    const passed = mavenTestRunDisplay(operation, false, stdout, "", 0)!.split("\n");
    expect(passed[0]).toBe(`${glyph.done} Tests passed (89 tests)`);
    expect(passed[1]).toBe("$ mvn clean test");
    expect(passed).toContain("Tests run: 89, Failures: 0, Errors: 0, Skipped: 0");
    expect(passed.at(-1)).toBe("BUILD SUCCESS");
    // The TUI card shows 12 lines with no way to expand; all of this fits.
    expect(passed.length).toBeLessThanOrEqual(12);
    expect(passed.join("\n")).not.toContain("plugin 0");

    // No counts to read: still a pass line.
    expect(mavenTestRunDisplay(operation, false, "[INFO] BUILD SUCCESS", "", 0)!.split("\n")[0]).toBe(`${glyph.done} Tests passed`);

    const failing = [
      "[INFO] Running com.example.finance.BudgetTest",
      "[ERROR] Tests run: 4, Failures: 1, Errors: 0, Skipped: 0",
      "[ERROR] Failures: ",
      "[ERROR]   BudgetTest.totals:42 expected: <10> but was: <9>",
      "[ERROR] Tests run: 89, Failures: 1, Errors: 0, Skipped: 0",
      "[INFO] BUILD FAILURE",
    ].join("\n");
    const failed = mavenTestRunDisplay(operation, true, failing, "", 1)!.split("\n");
    expect(failed[0]).toBe("Tests failed: the test run exited 1 (Tests run: 89, Failures: 1, Errors: 0, Skipped: 0)");
    expect(failed.join("\n")).toContain("BudgetTest.totals:42 expected: <10> but was: <9>");
    expect(failed.length).toBeLessThanOrEqual(12);

    // A run the book expects to fail, and anything that is not a Maven test run, keep their output.
    expect(mavenTestRunDisplay({ ...operation, expectedExitCode: 1 }, false, failing, "", 1)).toBeUndefined();
    expect(mavenTestRunDisplay({ type: "command", command: ["mvn", "-q", "compile"] }, false, "", "", 0)).toBeUndefined();
    expect(mavenTestRunDisplay({ type: "command", command: ["python3", "-m", "pytest"] }, false, "", "", 0)).toBeUndefined();
  });

  test("says the reader's edited files apart from the counted newer files (book run 7, py R4.2)", () => {
    expect(editedFilesNote([])).toBeUndefined();
    expect(editedFilesNote(["constants.py"])).toBe("Also, you changed constants.py: you'll be asked before it's replaced.");
    expect(editedFilesNote(["a.py", "b.py", "c.py"])).toBe("Also, you changed a.py, b.py and c.py: you'll be asked before each is replaced.");
  });

  test("summarises a replay execution instead of showing its JSON", () => {
    const ok = summarizeReplayExecute(JSON.stringify({
      ok: true,
      files: ["pom.xml", "src/A.java", "src/B.java", "src/C.java", "src/D.java"],
      commands: [{ index: 1, executable: "mvn", exitCode: 0, matchesExpected: true }],
    }), 0)!;
    expect(ok).toContain("Prepared 5 files: pom.xml, src/A.java, src/B.java, src/C.java, and 1 more");
    expect(ok).toContain("Ran 1 verification command");
    expect(ok.trim().split("\n").at(-1)).toBe("exit code 0");
    expect(ok).not.toContain("{");
  });

  test("shows the test totals of a Maven build in a replay execution (K19)", () => {
    const summary = summarizeReplayExecute(JSON.stringify({
      ok: true,
      files: ["pom.xml"],
      commands: [
        {
          index: 1,
          executable: "mvn",
          exitCode: 0,
          matchesExpected: true,
          command: ["mvn", "-B", "-Dstyle.color=never", "clean", "test"],
          stdout: "[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS\n",
          stderr: "",
        },
        { index: 2, executable: "mvn", exitCode: 0, matchesExpected: true, command: ["mvn", "javafx:run"], stdout: "", stderr: "" },
      ],
    }), 0)!;
    expect(summary).toContain("mvn clean test: Tests run: 14, Failures: 0, Errors: 0, Skipped: 0");
    expect(summary.trim().split("\n").at(-1)).toBe("exit code 0");
  });

  test("keeps a matched Maven build's test totals through replay execute's JSON (K19 / B.1)", () => {
    // A command that matched its captured result drops its output from the
    // JSON, so the totals travel on their own.
    const commands = [
      {
        command: ["mvn", "-B", "-Dstyle.color=never", "clean", "test"],
        exitCode: 0,
        matchesExpected: true,
        stdout: "[INFO] Running AppTest\n[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s\n" +
          "[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS\n",
        stderr: "",
      },
      { command: ["mvn", "javafx:run"], exitCode: 0, matchesExpected: true, stdout: "started\n", stderr: "" },
    ].map((command, index) => replayCommandJson(command, index));
    expect(commands[0]).not.toHaveProperty("stdout");
    expect(commands[0]!.testTotals).toBe("Tests run: 14, Failures: 0, Errors: 0, Skipped: 0");
    expect(commands[1]).not.toHaveProperty("testTotals");

    const summary = summarizeReplayExecute(JSON.stringify({ ok: true, files: ["pom.xml"], commands }), 0)!;
    expect(summary).toContain("Ran 2 verification commands; each matched the book's session.");
    expect(summary).toContain("mvn clean test: Tests run: 14, Failures: 0, Errors: 0, Skipped: 0");
  });

  test("leads a failed replay execution with the failing command and its stderr", () => {
    const failed = summarizeReplayExecute(JSON.stringify({
      ok: false,
      files: Array.from({ length: 30 }, (_, index) => `src/File${index}.java`),
      commands: [
        { index: 1, executable: "mvn", exitCode: 0, matchesExpected: true },
        { index: 2, executable: "grep", exitCode: 2, matchesExpected: false, command: ["grep", "-E", "a/|b", "x"], stdout: "", stderr: "grep: x: No such file" },
      ],
    }), 1)!;
    const lines = failed.split("\n");
    expect(lines[0]).toBe("Command 2 did not give its captured result: grep -E a/|b x");
    expect(failed).toContain("It exited 2.");
    expect(failed).toContain("grep: x: No such file");
    expect(failed.indexOf("grep: x")).toBeLessThan(failed.indexOf("Prepared 30 files"));
    expect(lines.at(-1)).toBe("exit code 1");
  });

  test("shows Maven's compile errors, not colour fragments, when a replay build fails (book run 7, java 11.23)", () => {
    const failed = summarizeReplayExecute(JSON.stringify({
      ok: false,
      files: ["pom.xml"],
      commands: [{
        index: 1,
        executable: "mvn",
        exitCode: 1,
        matchesExpected: false,
        command: ["mvn", "-B", "-Dstyle.color=never", "clean", "test"],
        stdout: "[INFO] Building finance 1.0\n[INFO] -------------------------------------------------------------\n" +
          "[ERROR] COMPILATION ERROR : \n" +
          "[ERROR] /w/src/main/java/com/example/finance/CategoryService.java:[25,27] cannot find symbol\n" +
          "[INFO] BUILD FAILURE\n",
        stderr: "\u001b[0m\u001b[0m [0m [\n",
      }],
    }), 1)!;
    expect(failed).toContain("CategoryService.java:[25,27] cannot find symbol");
    expect(failed).toContain("BUILD FAILURE");
    expect(failed).not.toContain("[0m");
  });

  test("keeps a wrapped chapter goal indented (java r3 10.6)", () => {
    const goal = "Install an AI coding tool, connect it to the AI First skills, and continue your AI First workflow.";
    const lines = indentedLines(goal, "  ", 50);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line).toStartWith("  ");
      expect(line.length).toBeLessThanOrEqual(50);
    }
    expect(lines.map((line) => line.trim()).join(" ")).toBe(goal);
  });

  test("wraps a CLI error hint at word boundaries under its own text (book run 7, py RECHECK2 R.1)", () => {
    const hint = "Newer files: main.py (from py-10-03), assets_gen.py, constants.py, entities.py, level.py (from py-10-03). " +
      "Keep the latest project and run this step in a temporary copy, or pass --force to go back to it.";
    const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
    const lines = errorLines("py-9-01 is an earlier step: going back replaces 5 newer files", hint, 60).map(plain);
    expect(lines[0]).toStartWith("error py-9-01");
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(60);
    const hintStart = lines.findIndex((line) => line.startsWith(`  ${glyph.arrow} `));
    expect(hintStart).toBeGreaterThan(0);
    for (const line of lines.slice(hintStart + 1)) expect(line).toMatch(/^ {4}\S/);
    expect(lines.slice(hintStart).map((line) => line.trim()).join(" ")).toBe(`${glyph.arrow} ${hint}`);
    // Piped (no width): one line each, as before.
    expect(errorLines("message", hint).map(plain)).toEqual(["error message", `  ${glyph.arrow} ${hint}`]);
  });

  test("suggests an exercise id from the reader's own book", () => {
    const java = content.books.find((book) => book.tag === "java")!;
    const python = content.books.find((book) => book.tag === "py")!;
    expect(exampleIdHint(content, { kind: "book", book: java })).toStartWith("java-");
    expect(exampleIdHint(content, { kind: "book", book: python })).toStartWith("py-");
  });
});

suite("closing a windowed program from Learn", () => {
  test("counts as the reader finishing with it, not a failure", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-gui-stop-"));
    const file = join(root, "app.py");
    writeFileSync(file, "import time\nprint('window open', flush=True)\ntime.sleep(30)\n");
    const base = content.steps.find((step) => step.language === "python" && step.execution.launch?.surface === "external")! as ReplayStep;
    const example = content.examples.find((candidate) => candidate.id === base.exampleId)!;
    const step = {
      ...base,
      response: "",
      scaffold: undefined,
      interactive: false,
      stdin: undefined,
      dependencies: undefined,
      index: 1,
      total: 2,
      execution: { mode: "run", entrypoint: "app.py", launch: { surface: "external" } },
    } as unknown as ReplayStep;
    const controller = new AbortController();
    const run = executePreparedExercise(
      { ...example, id: "gui-stop-test" },
      step,
      { path: file, cwd: root, wrote: false, scaffoldFiles: [], updatedFiles: [], removedFiles: [], keptFiles: [] },
      {
        noTimeout: true,
        signal: controller.signal,
        onStdout: (chunk) => {
          if (chunk.includes("window open")) controller.abort();
        },
      },
    );
    const result = await run;
    expect(result.aborted).toBe(true);
    expect(result.ok).toBe(true);
  }, 20_000);
});

suite("list screens", () => {
  test("go back to the learning menu on Esc or an empty answer", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-list-back-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const book = content.books.find((candidate) => candidate.tag === "java")!;
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, book: book.id, workspaces: { java: workspace } }));
    const proc = Bun.spawn(["python3", DRIVER, process.execPath, "run", ENTRY, "learn", "--plain"], {
      cwd: root,
      env: {
        ...process.env,
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: join(root, "home"),
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
        AIFIRST_LEARN_TEST_ANSWERS: JSON.stringify(["no such exercise.", "2", "", "6"]),
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    expect(proc.exitCode, stderr).toBe(0);
    // The doubled period is gone, and the hint uses a Java id.
    expect(stdout).toContain("No exercise matches no such exercise.");
    expect(stdout).not.toContain("exercise..");
    expect(stdout).toMatch(/Try an ID such as java-\d+-\d+/);
    // Browse → empty answer → back at the learning menu, which then exits.
    expect(stdout.split("What would you like to do?").length - 1).toBe(3);
  }, 35_000);
});
