import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const suite = process.platform === "win32" ? describe.skip : describe;
const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const DRIVER = join(import.meta.dir, "fixtures", "native-tui-driver.py");
let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

suite("OpenTUI learning interface", () => {
  test("opens Home in the TUI and restores the terminal on Ctrl-C", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-home-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 20,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY], {
      cwd: root,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    expect(stdout).toContain("\x1b[?1049h");
    expect(stdout).toContain("AI First Home");
    expect(stdout).toContain("\x1b[?1049l");
  }, 40_000);

  test("opens progress and command reference as dismissible Home screens", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-home-pages-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 25,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", down: 1, enter: true },
        { wait: "Enter/Esc return to Home", settleSeconds: 0.5, enter: true },
        { wait: "What would you like to do?", down: 3, enter: true },
        { wait: "Enter/Esc return to Home", settleSeconds: 0.5, escape: true },
        { wait: "What would you like to do?", ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY], {
      cwd: root,
      env: {
        ...process.env,
        PATH: "/usr/bin:/bin",
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    expect(stdout).toContain("Chapter 9: Building a Game with Pygame");
    expect(stdout).toContain("target specific tools");
    expect(stdout).not.toContain("Browse books and exercises");
    expect(stdout).not.toContain("Connect an AI assistant (optional)");
  }, 40_000);

  test("uses highlighted pickers, accepts direct exercise input, and finishes without running", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-learn-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 30,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", paste: "2.1", enter: true },
        { wait: "Your program is ready", down: 1, enter: true },
        // Continue, Run the program, menu, Review, Exit.
        { wait: "Lesson complete", down: 4, enter: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY, "learn", "--no-animation"], {
      cwd: root,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    expect(stdout).toContain("\x1b[?1049h");
    expect(stdout).toContain("Your program is ready");
    expect(stdout).toContain("Finish without running");
    expect(stdout).toContain("\x1b[?1049l");
    expect(stdout).toContain("AI First workspace:");
    const progressPath = join(state, "progress.json");
    expect(existsSync(progressPath)).toBe(true);
    const progress = JSON.parse(readFileSync(progressPath, "utf8"));
    expect(progress.exercises["py-2-01"].status).toBe("done");
  }, 70_000);

  test("lets the reader answer an input exercise inside the TUI", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-reader-input-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 30,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", paste: "py-2-08", enter: true },
        { wait: "Your program is ready", enter: true },
        { wait: "What is your name?", text: "Ada", enter: true },
        { wait: "Hello, Ada!" },
        { wait: "Lesson complete", ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY, "learn", "--no-animation"], {
      cwd: root,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    expect(stdout).toContain("Hello, Ada!");
    expect(stdout).not.toContain("Hello, Sushi!");
    const progress = JSON.parse(readFileSync(join(state, "progress.json"), "utf8"));
    expect(progress.exercises["py-2-08"].status).toBe("done");
  }, 70_000);

  test("keeps the PocketCFO book default in a compact scrollable detail panel", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-book-default-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    mkdirSync(bin);
    const mvn = join(bin, "mvn");
    writeFileSync(mvn, "#!/bin/sh\nexit 0\n");
    chmodSync(mvn, 0o755);
    writeFileSync(scenario, JSON.stringify({
      // Short enough that the planning panel leaves only a few detail rows, so
      // the end of the book default is out of view until the reader scrolls.
      columns: 60,
      rows: 24,
      timeoutSeconds: 35,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", paste: "java-11-01", enter: true },
        { wait: "BOOK DEFAULT", settleSeconds: 0.5, absentBeforeInput: "nice.", pageDown: 10 },
        { wait: "nice.", escape: true },
        { wait: "Lesson paused", ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY, "learn", "--no-animation"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:/usr/bin:/bin`,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    expect(stdout).toContain("BOOK DEFAULT");
    expect(stdout).toContain("nice.");
  }, 70_000);

  test("Esc from a prompt opened through Browse returns to that chapter's exercise list", async () => {
    // java 3.7: it went back to the main menu.
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-browse-back-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 30,
      autoRunPrompts: false,
      actions: [
        { wait: "Which book are you reading?", enter: true },
        { wait: "What would you like to do?", down: 1, enter: true },
        { wait: "oose a chapter", settleSeconds: 0.5, paste: "3.2", enter: true },
        { wait: "PRESS ENTER TO RUN THIS PROMPT", settleSeconds: 0.5, escape: true },
        // The list comes back on the exercise just left (java r3 3.9): Enter reopens it.
        { wait: "Back to chapters", settleSeconds: 0.5, enter: true },
        { wait: "PRESS ENTER TO RUN THIS PROMPT", settleSeconds: 0.5, escape: true },
        { wait: "Back to chapters", settleSeconds: 0.5, ctrlC: true },
        { wait: "Exit learning", settleSeconds: 0.5, ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY, "learn", "--no-animation"], {
      cwd: root,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    const compact = stdout.replace(/\x1b\[[0-9;?<>=]*[A-Za-z]/g, "").replace(/\s+/g, "");
    const prompt = compact.indexOf("PRESSENTERTORUNTHISPROMPT");
    expect(prompt).toBeGreaterThan(0);
    expect(compact.indexOf("Backtochapters", prompt)).toBeGreaterThan(prompt);
    const back = compact.indexOf("Backtochapters", prompt);
    // java-3-03 is the second exercise of chapter 3 in book order.
    expect(compact.indexOf("java-3-03:", back)).toBeGreaterThan(back);
    expect(compact.indexOf("java-3-01:", back)).toBe(-1);
  }, 45_000);

  test("Read shows an earlier exercise's file and a run helper as labelled, collapsed panels (book run 7, py 6.1)", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-tui-read-companions-"));
    const state = join(root, "state");
    const home = join(root, "home");
    const scenario = join(root, "scenario.json");
    mkdirSync(state);
    mkdirSync(home);
    writeFileSync(scenario, JSON.stringify({
      columns: 120,
      rows: 60,
      timeoutSeconds: 30,
      actions: [
        { wait: "Which book are you reading?", down: 1, enter: true },
        { wait: "What would you like to do?", down: 2, enter: true },
        { wait: "oose an exercise to read", settleSeconds: 0.5, paste: "py-6-07", enter: true },
        { wait: "used to run it", settleSeconds: 0.5, ctrlC: true },
      ],
    }));

    const proc = Bun.spawn(["python3", DRIVER, scenario, process.execPath, "run", ENTRY, "learn", "--no-animation"], {
      cwd: root,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        NO_COLOR: "",
        AIFIRST_TUI: "1",
        AIFIRST_STATE_DIR: state,
        AIFIRST_HOME_OVERRIDE: home,
        AIFIRST_LEARN_CHARS_PER_SECOND: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;

    expect(proc.exitCode, `${stderr}\n${stdout.slice(-12_000)}`).toBe(0);
    const compact = stdout.replace(/\x1b\[[0-9;?<>=]*[A-Za-z]/g, "").replace(/\s+/g, "");
    expect(compact).toContain("Code•robot_pets.py(frompy-6-06)");
    expect(compact).toContain("Code•run_shelter.py(notinthebook,usedtorunit)");
    expect(compact).toMatch(/\d+lines—clicktoshow/);
  }, 45_000);
});
