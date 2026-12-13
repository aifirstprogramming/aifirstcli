/**
 * `aifirst next` and `aifirst next --run` in bare-mode learning UX.
 *
 * `next` only shows the next exercise: its prompt, the book's code and where
 * running it would write. It writes nothing, runs nothing and records nothing
 * (book run py 8.10, java 10.10). `next --run` is the full cycle: it writes
 * the canonical code, runs it, explains it, records success, and advances.
 *
 * Rules:
 *  - `show` stays read-only (unchanged).
 *  - `run` stays explicit write/run/record (unchanged).
 *  - `next` shows only; `next --run` writes, runs, records, and advances.
 *  - JSON output preserves truthful failure semantics.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-next-bare-"));
});

afterEach(() => {
  try {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* a leftover temp dir is not a test failure */
  }
});

interface Run {
  stdout: string;
  stderr: string;
  code: number;
}

async function aifirst(args: string[], extraEnv: Record<string, string> = {}): Promise<Run> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    cwd: sandbox,
    env: {
      ...process.env,
      AIFIRST_STATE_DIR: join(sandbox, "state"),
      AIFIRST_HOME_OVERRIDE: join(sandbox, "home"),
      NO_COLOR: "1",
      ...extraEnv,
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

function pythonWorkspaceFile(name: string): string {
  const directory = join(sandbox, "home", "aifirst", "py");
  mkdirSync(directory, { recursive: true });
  return join(directory, name);
}

describe("next: show only", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("shows the prompt, the code and where it would write, without writing", async () => {
    const r = await aifirst(["next"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("py-1-01");
    expect(r.stdout).toContain("Prompt");
    expect(r.stdout).toContain('print("Hello, World!")');
    expect(r.stdout).toContain("HelloWorld.py");
    expect(r.stdout).toContain("Nothing has been written, run or recorded yet.");
    expect(r.stdout).toContain("aifirst run py-1-01");
    expect(r.stdout).toContain("aifirst next --run");
    expect(r.stdout).not.toContain("Output");
    expect(existsSync(join(sandbox, "home", "aifirst", "py", "HelloWorld.py"))).toBe(false);
  });

  it("records nothing and offers the same exercise again", async () => {
    await aifirst(["next"]);
    const again = JSON.parse((await aifirst(["next", "--format", "json"])).stdout);
    expect(again.exerciseId).toBe("py-1-01");
    const progress = JSON.parse((await aifirst(["progress", "--all", "--format", "json"])).stdout);
    expect(progress.overall.done).toBe(0);
  });

  it("returns the exercise, its code and the files it would write in JSON", async () => {
    const out = JSON.parse((await aifirst(["next", "--format", "json"])).stdout);
    expect(out.next.id).toBe("py-1-01");
    expect(out.next.steps[0].response).toBe('print("Hello, World!")');
    expect(out.prompt).toContain("Hello World");
    expect(out.response).toBe('print("Hello, World!")');
    expect(out.wrote).toBe(false);
    expect(out.ran).toBeNull();
    expect(out.recorded).toBe(false);
    expect(out.run).toBe("aifirst run py-1-01");
    expect(out.path.endsWith("HelloWorld.py")).toBe(true);
    expect(out.files).toEqual([out.path]);
    expect(existsSync(out.path)).toBe(false);
  });

  it("names the companion files a multi-file exercise writes", async () => {
    await aifirst(["book", "java"]);
    await aifirst(["at", "java-8-01"]);
    const out = JSON.parse((await aifirst(["next", "--format", "json"])).stdout);
    expect(out.exerciseId).toBe("java-8-01");
    expect(out.files.map((file: string) => file.split(/[\\/]/).at(-1))).toEqual(["Song.java", "pom.xml", "PlaylistApp.java"]);
    expect(out.companions[0].response).toContain("public class PlaylistApp");
    const text = await aifirst(["next"]);
    expect(text.stdout).toContain("public class PlaylistApp");
  });
});

describe("next bare-mode: text output", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("shows the exercise title, code, and explanation in one go", async () => {
    const r = await aifirst(["next", "--run", "--format", "text"]);
    expect(r.code).toBe(0);
    const out = r.stdout;
    expect(out).toContain("Hello, World!");
    expect(out).toContain("py-1-01");
    // codeBlock uses line-numbered output, not triple backticks
    expect(out).toContain("Code");
  });

  it("writes the file automatically", async () => {
    await aifirst(["next", "--run"]);
    const path = pythonWorkspaceFile("HelloWorld.py");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe('print("Hello, World!")\n');
  });

  it("records the exercise as done after a successful run", async () => {
    await aifirst(["next", "--run"]);
    const progress = JSON.parse((await aifirst(["progress", "--all", "--format", "json"])).stdout);
    expect(progress.overall.done).toBe(1);
  });

  it("advances to the next exercise on the next call", async () => {
    await aifirst(["next", "--run"]);
    // First exercise done, now ask for next again
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const next = JSON.parse(r.stdout);
    expect(next.next.id).not.toBe("py-1-01");
  });
});

describe("next bare-mode: JSON output", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("reports success with the correct shape", async () => {
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.completed).toBe(true);
    expect(out.exerciseId).toBe("py-1-01");
    expect(out.wrote).toBe(true);
    expect(out.ran.ok).toBe(true);
    expect(out.recorded).toBe(true);
  });

  it("includes the path where the file was written", async () => {
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.path).toBeDefined();
    expect(typeof out.path).toBe("string");
  });

  it("reports the next exercise id after completion", async () => {
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.next).toBeDefined();
    expect(out.next.id).not.toBe("py-1-01");
  });
});

describe("next bare-mode: book choice", () => {
  it("asks for a book choice when none is set (JSON)", async () => {
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.needsBookChoice).toBe(true);
    expect(out.next).toBeNull();
  });

  it("asks for a book choice when none is set (text)", async () => {
    const r = await aifirst(["next", "--run"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Which book are you reading?");
  });
});

describe("next bare-mode: failure semantics", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("does not record when the run fails", async () => {
    const dir = join(sandbox, "broken", "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Broken Python",
        tag: "py",
        language: "python",
        sections: [
          {
            title: "S",
            chapters: [
              {
                title: "Chapter 1: C",
                examples: [
                  { id: "py-1-01", title: "Boom", prompt: "p", response: "import sys\nsys.exit(3)" },
                ],
              },
            ],
          },
        ],
      }),
    );

    const r = await aifirst(["next", "--run", "--format", "json"], {
      AIFIRST_CONTENT_DIR: join(sandbox, "broken"),
    });
    const out = JSON.parse(r.stdout);
    expect(out.completed).toBe(false);
    expect(out.ran.ok).toBe(false);
    expect(out.recorded).toBe(false);
  });

  it("does not advance when the run fails", async () => {
    const dir = join(sandbox, "broken2", "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Broken Python",
        tag: "py",
        language: "python",
        sections: [
          {
            title: "S",
            chapters: [
              {
                title: "Chapter 1: C",
                examples: [
                  { id: "py-1-01", title: "Boom", prompt: "p", response: "import sys\nsys.exit(3)" },
                ],
              },
            ],
          },
        ],
      }),
    );

    await aifirst(["next", "--run"], { AIFIRST_CONTENT_DIR: join(sandbox, "broken2") });
    // Next call should still return py-1-01
    const r = await aifirst(["next", "--run", "--format", "json"], {
      AIFIRST_CONTENT_DIR: join(sandbox, "broken2"),
    });
    const out = JSON.parse(r.stdout);
    expect(out.next.id).toBe("py-1-01");
  });

  it("writes the file even when the run fails", async () => {
    const dir = join(sandbox, "broken3", "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Broken Python",
        tag: "py",
        language: "python",
        sections: [
          {
            title: "S",
            chapters: [
              {
                title: "Chapter 1: C",
                examples: [
                  { id: "py-1-01", title: "Boom", prompt: "p", response: "import sys\nsys.exit(3)" },
                ],
              },
            ],
          },
        ],
      }),
    );

    // Select the book first, then run next
    await aifirst(["book", "py"], { AIFIRST_CONTENT_DIR: join(sandbox, "broken3") });
    await aifirst(["next", "--run"], { AIFIRST_CONTENT_DIR: join(sandbox, "broken3") });
    // The exercise title is "Boom" so the filename is boom.py
    const path = pythonWorkspaceFile("boom.py");
    expect(existsSync(path)).toBe(true);
  });
});

describe("next bare-mode: already-written file", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("uses the existing file if it already matches", async () => {
    writeFileSync(pythonWorkspaceFile("HelloWorld.py"), 'print("Hello, World!")\n');
    const r = await aifirst(["next", "--run", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.wrote).toBe(false);
    expect(out.ran.ok).toBe(true);
    expect(out.recorded).toBe(true);
  });

  it("refuses to replace a different existing file", async () => {
    writeFileSync(pythonWorkspaceFile("HelloWorld.py"), "# my own attempt\n");
    const r = await aifirst(["next", "--run"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("already exists with different contents");
  });
});

describe("next bare-mode: scaffold entrypoints", () => {
  it("writes the scaffold before running its declared entrypoint", async () => {
    const dir = join(sandbox, "scaffold-pack", "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Scaffold Python",
        tag: "py",
        language: "python",
        sections: [{
          title: "S",
          chapters: [{
            title: "Chapter 1: C",
            examples: [{
              id: "py-1-01",
              title: "Scaffold Entry",
              prompt: "p",
              response: "print('canonical')",
              scaffold: {
                entrypoint: "runner.py",
                files: [{ path: "runner.py", content: "print('scaffold ran')" }],
              },
            }],
          }],
        }],
      }),
    );
    const env = { AIFIRST_CONTENT_DIR: join(sandbox, "scaffold-pack") };
    await aifirst(["book", "py"], env);

    const result = await aifirst(["next", "--run", "--format", "json"], env);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).ran.stdout.replace(/\r\n/g, "\n")).toBe("scaffold ran\n");
    expect(readFileSync(pythonWorkspaceFile("runner.py"), "utf8")).toBe("print('scaffold ran')\n");
  });

  it("refreshes unchanged generated output after the content changes", async () => {
    const pack = join(sandbox, "next-versioned");
    const books = join(pack, "books");
    mkdirSync(books, { recursive: true });
    const writePack = (response: string) => writeFileSync(
      join(books, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Versioned Python",
        tag: "py",
        language: "python",
        sections: [{
          title: "S",
          chapters: [{
            title: "Chapter 1: C",
            examples: [{ id: "py-1-01", title: "Versioned", prompt: "p", response }],
          }],
        }],
      }),
    );
    const env = { AIFIRST_CONTENT_DIR: pack };
    writePack('print("old")');
    await aifirst(["book", "py"], env);
    expect((await aifirst(["next", "--run", "--format", "json"], env)).code).toBe(0);

    await aifirst(["reset", "py-1-01"], env);
    writePack('print("new")');
    const corrected = await aifirst(["next", "--run", "--format", "json"], env);
    expect(corrected.code).toBe(0);
    expect(JSON.parse(corrected.stdout).wrote).toBe(true);
    const target = pythonWorkspaceFile("versioned.py");
    expect(readFileSync(target, "utf8")).toBe('print("new")\n');

    writeFileSync(target, "# learner change\n");
    await aifirst(["reset", "py-1-01"], env);
    writePack('print("latest")');
    const protectedNext = await aifirst(["next", "--run"], env);
    expect(protectedNext.code).toBe(1);
    expect(readFileSync(target, "utf8")).toBe("# learner change\n");
  });
});

describe("next and next --run for a project exercise (book run 7, py 8.14, 8.15, java 10.13)", () => {
  const shellIt = process.platform === "win32" ? it.skip : it;

  it("names py-9-01's own file main.py, not a title-derived copy, and every file it writes", async () => {
    await aifirst(["book", "py"]);
    await aifirst(["at", "py-9-01"]);
    const out = JSON.parse((await aifirst(["next", "--format", "json"])).stdout);
    expect(out.exerciseId).toBe("py-9-01");
    expect(out.path.endsWith(join("py", "main.py"))).toBe(true);
    expect(out.files.some((file: string) => file.endsWith("save_the_duckling.py"))).toBe(false);
    expect(out.files.filter((file: string) => /assets[\\/].+\.png$/.test(file)).length).toBe(9);
    const text = (await aifirst(["next"])).stdout;
    expect(text).toContain("Code (main.py)");
    expect(text).toContain("assets/ (9 files)");
    expect(text).not.toContain("save_the_duckling.py");
  });

  shellIt("writes java-11-01's Transaction.java only into the project, and says what it wrote and that a window opens before running", async () => {
    const bin = join(sandbox, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "mvn"), "#!/bin/sh\necho \"mvn $*\"\n");
    chmodSync(join(bin, "mvn"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
    await aifirst(["book", "java"]);
    await aifirst(["at", "java-11-01"]);

    const r = await aifirst(["next", "--run", "--yes", "--no-timeout"], env);
    expect(r.code, r.stderr).toBe(0);
    const java = join(sandbox, "home", "aifirst", "java");
    expect(existsSync(join(java, "Transaction.java"))).toBe(false);
    const own = join(java, "src", "main", "java", "com", "example", "finance", "Transaction.java");
    expect(readFileSync(own, "utf8")).toStartWith("package com.example.finance;");

    const wrote = r.stdout.indexOf("Wrote ");
    const window = r.stdout.indexOf("Opening the program window… close it to finish.");
    const code = r.stdout.indexOf("Code (src/main/java/com/example/finance/Transaction.java)");
    expect(wrote).toBeGreaterThan(-1);
    expect(window).toBeGreaterThan(wrote);
    expect(code).toBeGreaterThan(window);
    expect(r.stdout).toContain("pom.xml");
    expect(r.stdout).toContain("src/main/java/com/example/finance/ (");
    expect(r.stdout).toContain("mvn -B -ntp -Dstyle.color=never javafx:run");
    expect(r.stdout).not.toContain("run with:");
    expect(r.stdout).toContain("recorded java-11-01 as done");
  });
});

describe("output piped into a reader that stops early (book run 7, py 8.16, java 10.14)", () => {
  const shellIt = process.platform === "win32" ? it.skip : it;

  for (const command of ["progress", "next", "help"]) {
    shellIt(`aifirst ${command} | head -1 exits quietly`, async () => {
      await aifirst(["book", "py"]);
      const proc = Bun.spawn(["sh", "-c", `"$BUN" run "$ENTRY" ${command} | head -1`], {
        cwd: sandbox,
        env: {
          ...process.env,
          BUN: process.execPath,
          ENTRY,
          AIFIRST_STATE_DIR: join(sandbox, "state"),
          AIFIRST_HOME_OVERRIDE: join(sandbox, "home"),
          NO_COLOR: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stderr = await new Response(proc.stderr).text();
      await proc.exited;
      expect(stderr).not.toContain("EPIPE");
      expect(stderr).toBe("");
    });
  }
});
