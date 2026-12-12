import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Whole chapters evolve a single file. Python 7 builds one test file across five
 * exercises, and java-6-01/05/07/09 all declare `public class Thermostat`, so javac
 * requires the same filename each time.
 *
 * In 0.3.0 that produced a false completion: the file-exists refusal told the reader
 * to pass `--force`, and `--force` skipped the refusal without writing anything, so
 * the *previous* exercise's file ran and the current one was recorded as done. A
 * learner banked a green tick for code that never ran.
 *
 * Each such exercise now gets its own directory, so the collision cannot arise at
 * all. These tests keep the guarantees that came out of the bug: work the tool did
 * not write is never replaced, --force writes, and `recorded` always means this
 * exercise's code is what ran.
 */

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-rerun-"));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

interface Run {
  stdout: string;
  stderr: string;
  code: number;
}

async function aifirst(args: string[]): Promise<Run> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    cwd: sandbox,
    env: {
      ...process.env,
      AIFIRST_STATE_DIR: join(sandbox, "state"),
      AIFIRST_HOME_OVERRIDE: join(sandbox, "home"),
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
  return { stdout, stderr, code: proc.exitCode ?? 0 };
}

/**
 * These two used to share assert.py. They now get a directory each, so the
 * collision is designed out rather than handled -- but the guarantees that came
 * out of the bug still hold, and these tests are what say so.
 */
const FIRST = "py-7-01";
const SECOND = "py-7-02";
const pythonWorkspace = () => join(sandbox, "home", "aifirst", "py");

describe("two exercises that would share a filename", () => {
  it("keeps both, in their own directories", async () => {
    await aifirst(["run", FIRST]);
    const r = await aifirst(["run", SECOND, "--format", "json"]);
    const out = JSON.parse(r.stdout);

    expect(out.wrote).toBe(true);
    // Nothing was replaced: the paths differ, so neither destroys the other.
    expect(out.replaced).toBeUndefined();
    expect(out.recorded).toBe(true);

    // Both versions survive, and each holds its own exercise's code.
    for (const id of [FIRST, SECOND]) {
      const shown = JSON.parse((await aifirst(["show", id, "--format", "json"])).stdout);
      const onDisk = readFileSync(join(pythonWorkspace(), id, "assert.py"), "utf8");
      expect(onDisk.trimEnd()).toBe(shown.steps[0].response.trimEnd());
    }
  });

  it("records each exercise on its own merits, not the previous one's file", async () => {
    await aifirst(["run", FIRST]);
    await aifirst(["run", SECOND]);
    const progress = JSON.parse((await aifirst(["progress", "--format", "json"])).stdout);
    expect(progress.overall.done).toBe(2);
  });
});

describe("a file the learner wrote themselves", () => {
  it("is never replaced silently", async () => {
    writeFileSync(join(sandbox, "mine.py"), "# my own attempt\nprint(1)\n");
    const r = await aifirst(["run", FIRST, "--into", "mine.py"]);
    expect(r.code).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain("your own work");
    // It says how to get the book's version, and that the reader's copy is kept.
    expect(`${r.stdout}${r.stderr}`.replace(/\s+/g, " ")).toContain("--force (your copy is saved as mine.py.mine)");
    // Untouched.
    expect(readFileSync(join(sandbox, "mine.py"), "utf8")).toContain("my own attempt");
  });

  it("is not recorded as done when the run was refused", async () => {
    writeFileSync(join(sandbox, "mine.py"), "# my own attempt\nprint(1)\n");
    await aifirst(["run", FIRST, "--into", "mine.py"]);
    const progress = JSON.parse((await aifirst(["progress", "--format", "json"])).stdout);
    expect(progress.overall.done).toBe(0);
  });

  it("is replaced when --force is passed, and --force actually writes", async () => {
    writeFileSync(join(sandbox, "mine.py"), "# my own attempt\nprint(1)\n");
    const r = await aifirst(["run", FIRST, "--into", "mine.py", "--force", "--format", "json"]);
    const out = JSON.parse(r.stdout);

    expect(out.wrote).toBe(true);
    expect(out.ran.ok).toBe(true);
    // The regression: 0.3.0 skipped the refusal without writing, so the learner's
    // file was what ran.
    expect(readFileSync(join(sandbox, "mine.py"), "utf8")).not.toContain("my own attempt");
    // ...and the learner's version is saved beside it, never lost (java r3 1.8).
    // The CLI resolves --into against its working directory, which macOS
    // reports resolved (/private/var/...); the sandbox is the /var/... spelling.
    expect(realpathSync(out.backup)).toBe(realpathSync(join(sandbox, "mine.py.mine")));
    expect(readFileSync(join(sandbox, "mine.py.mine"), "utf8")).toContain("my own attempt");
  });
});

describe("what `recorded` means", () => {
  it("only ever means this exercise's code ran", async () => {
    // Every recorded exercise must leave its own canonical code on disk.
    for (const id of [FIRST, SECOND]) {
      const r = await aifirst(["run", id, "--format", "json"]);
      const out = JSON.parse(r.stdout);
      if (!out.recorded) continue;
      const canonical = JSON.parse((await aifirst(["show", id, "--format", "json"])).stdout).steps[0].response;
      expect(readFileSync(out.path, "utf8").trimEnd()).toBe(canonical.trimEnd());
    }
  });

  it("re-running an already-written exercise is a no-op that still verifies", async () => {
    await aifirst(["run", FIRST]);
    const r = await aifirst(["run", FIRST, "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.wrote).toBe(false);
    expect(out.ran.ok).toBe(true);
    expect(existsSync(join(pythonWorkspace(), FIRST, "assert.py"))).toBe(true);
  });
});

describe("an earlier step of a project a later exercise has moved on", () => {
  const welcome = () => join(sandbox, "home", "aifirst", "java", "WelcomeNameInput.java");
  const response = async (id: string) =>
    JSON.parse((await aifirst(["show", id, "--format", "json"])).stdout).steps.at(-1).response.trimEnd();

  it("is not rolled back without --force (java r3 6.21)", async () => {
    expect((await aifirst(["apply", "java-2-10"])).code).toBe(0);
    expect((await aifirst(["apply", "java-2-12"])).code).toBe(0);
    const r = await aifirst(["apply", "java-2-10"]);
    expect(r.code).toBe(1);
    const text = `${r.stdout}${r.stderr}`.replace(/\s+/g, " ");
    expect(text).toContain("java-2-10 is an earlier step: going back replaces 1 newer file");
    expect(text).toContain("WelcomeNameInput.java (from java-2-12)");
    expect(readFileSync(welcome(), "utf8").trimEnd()).toBe(await response("java-2-12"));
  });

  it("goes back with --force and says which newer file it replaced", async () => {
    await aifirst(["apply", "java-2-10"]);
    await aifirst(["apply", "java-2-12"]);
    const r = await aifirst(["apply", "java-2-10", "--force"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("went back to java-2-10's version of WelcomeNameInput.java (it held java-2-12's newer version)");
    expect(readFileSync(welcome(), "utf8").trimEnd()).toBe(await response("java-2-10"));
  });

  it("moving forward is never questioned", async () => {
    await aifirst(["apply", "java-2-12"]);
    await aifirst(["apply", "java-2-10", "--force"]);
    expect((await aifirst(["apply", "java-2-12"])).code).toBe(0);
  });
});
