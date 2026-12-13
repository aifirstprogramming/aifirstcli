import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveContent } from "../src/content";
import { editedNeededFiles, prepareExerciseFiles, runTargetLabel } from "../src/commands/run";
import { defaultExercisePath } from "../src/workspace";
import { finalResponse } from "../src/exercises";
import { GeneratedFileStore } from "../src/generatedFiles";
import type { ReplayStep, Step } from "../src/content/types";
import { authoredReplayState } from "../src/learn/replayState";

/**
 * `aifirst run` and the completion rule.
 *
 * The behaviour under test is the fix for a real failure: an assistant marked an
 * exercise done having neither written the file nor run it. Completion now means
 * the program ran, and these assert that from the outside.
 */

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const TTY_DRIVER = join(import.meta.dir, "fixtures", "native-tui-driver.py");
const AUTHORED_EXERCISES = resolveContent().content.examples.length;

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-run-"));
});

afterEach(() => {
  // Windows can hold the directory open briefly after a child process exits, so
  // retry rather than failing the suite on cleanup.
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

const done = async (): Promise<number> =>
  JSON.parse((await aifirst(["progress", "--all", "--format", "json"])).stdout).overall.done;

const shellTest = process.platform === "win32" ? it.skip : it;

function pythonWorkspaceFile(name: string): string {
  const path = join(sandbox, "home", "aifirst", "py", name);
  mkdirSync(join(sandbox, "home", "aifirst", "py"), { recursive: true });
  return path;
}

function writeVersionedBook(root: string, response: string): string {
  const books = join(root, "books");
  mkdirSync(books, { recursive: true });
  writeFileSync(join(books, "versioned.json"), JSON.stringify({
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
  }));
  return root;
}

describe("run", () => {
  shellTest("launches Maven JavaFX projects through the configured plugin", async () => {
    const bin = join(sandbox, "bin");
    const log = join(sandbox, "maven.log");
    mkdirSync(bin, { recursive: true });
    const mvn = join(bin, "mvn");
    writeFileSync(
      mvn,
      `#!/bin/sh\nprintf '%s\\n' "$*" > "$AIFIRST_MVN_LOG"\n`,
    );
    chmodSync(mvn, 0o755);

    const result = await aifirst(
      ["run", "java-11-01", "--yes", "--no-timeout", "--format", "json"],
      {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AIFIRST_MVN_LOG: log,
      },
    );

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).ran.commands).toEqual(["mvn -B -ntp -Dstyle.color=never javafx:run"]);
    expect(readFileSync(log, "utf8").trim()).toBe("-B -ntp -Dstyle.color=never javafx:run");
  });

  shellTest("compiles the Chapter 6 Thermostat class without trying to launch it", async () => {
    const bin = join(sandbox, "bin");
    mkdirSync(bin, { recursive: true });
    const mvn = join(bin, "mvn");
    writeFileSync(mvn, "#!/bin/sh\nexit 0\n");
    chmodSync(mvn, 0o755);
    const java = join(bin, "java");
    writeFileSync(java, "#!/bin/sh\nexit 0\n");
    chmodSync(java, 0o755);

    const result = await aifirst(["run", "java-6-01", "--yes", "--format", "json"], {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    });
    const output = JSON.parse(result.stdout);

    expect(result.code, result.stderr).toBe(0);
    expect(output.execution).toEqual({
      mode: "compile",
      ok: true,
      commands: ["mvn -B -ntp -Dstyle.color=never -q -DskipTests compile"],
    });
    expect(output.path).toEndWith("chapter-6-testing/src/main/java/Thermostat.java");
    expect(output.ran.stderr).not.toContain("Main method not found");
  });

  /** A PATH with stand-in mvn/java that succeed, for the Chapter 6 project tests. */
  function fakeJavaToolchain(): Record<string, string> {
    const bin = join(sandbox, "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["mvn", "java"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, tool), 0o755);
    }
    return { PATH: `${bin}:${process.env.PATH ?? ""}` };
  }

  const chapter6 = () => join(sandbox, "home", "aifirst", "java", "chapter-6-testing");

  /**
   * A copy of the Java book whose java-6-03 `clean` list names another
   * exercise's test file. No shipped exercise cleans a test file any more, so
   * the fixture keeps that path covered.
   */
  function javaBookCleaning(id: string, clean: string[]): string {
    const dir = join(sandbox, "content-fixture");
    mkdirSync(dir, { recursive: true });
    const book = JSON.parse(readFileSync(join(import.meta.dir, "..", "books", "ai-first-java-programming.json"), "utf8"));
    const example = book.sections
      .flatMap((section: { chapters: { examples: { id: string; scaffold?: { clean?: string[] } }[] }[] }) => section.chapters)
      .flatMap((chapter: { examples: { id: string; scaffold?: { clean?: string[] } }[] }) => chapter.examples)
      .find((candidate: { id: string }) => candidate.id === id);
    example.scaffold = { ...example.scaffold, clean };
    writeFileSync(join(dir, "ai-first-java-programming.json"), JSON.stringify(book));
    return dir;
  }

  shellTest("removes another exercise's unedited test when the clean list names it, and says so", async () => {
    const env = { ...fakeJavaToolchain(), AIFIRST_CONTENT_DIR: javaBookCleaning("java-6-03", ["src/test/java/TrafficLightTest.java"]) };
    expect((await aifirst(["run", "java-6-12", "--yes", "--format", "json"], env)).code).toBe(0);
    const laterTest = join(chapter6(), "src", "test", "java", "TrafficLightTest.java");
    expect(existsSync(laterTest)).toBe(true);

    // Going back to 6-03 after 6-12 is asked about first (java r3 6.21).
    expect((await aifirst(["run", "java-6-03", "--yes", "--format", "json"], env)).code).toBe(1);
    const result = await aifirst(["run", "java-6-03", "--yes", "--force", "--format", "json"], env);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(laterTest)).toBe(false);
    expect(JSON.parse(result.stdout).removed).toContain("src/test/java/TrafficLightTest.java");
    expect(existsSync(join(chapter6(), "src", "test", "java", "ThermostatTest.java"))).toBe(true);
  });

  shellTest("6-05 changes Thermostat and removes the stale ThermostatApp, so the project compiles", async () => {
    // The java 6.16 regression: 6-02's ThermostatApp (new Thermostat(72.0))
    // survived 6-05's (int, boolean) constructor and broke every later build.
    const env = fakeJavaToolchain();
    const main = join(chapter6(), "src", "main", "java");
    const { content } = resolveContent();
    const response = (id: string) => content.steps.find((step) => step.id === id)!.response.trimEnd();

    expect((await aifirst(["run", "java-6-01", "--yes", "--format", "json"], env)).code).toBe(0);
    expect((await aifirst(["run", "java-6-02", "--yes", "--format", "json"], env)).code).toBe(0);
    // 6-03 does not name ThermostatApp, so another exercise's file stays.
    expect((await aifirst(["run", "java-6-03", "--yes", "--format", "json"], env)).code).toBe(0);
    expect(existsSync(join(main, "ThermostatApp.java"))).toBe(true);

    const result = await aifirst(["run", "java-6-05", "--yes"], env);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("removed src/main/java/ThermostatApp.java (not part of java-6-05)");
    expect(existsSync(join(main, "ThermostatApp.java"))).toBe(false);
    expect(readFileSync(join(main, "Thermostat.java"), "utf8").trimEnd()).toBe(response("java-6-05"));
    // Nothing left in src/main/java still calls the old one-argument constructor.
    // (6-04's Restaurant.java, skipped here, is part of the project at 6-05.)
    const mainSources = readdirSync(main).filter((file) => file.endsWith(".java")).sort();
    expect(mainSources).toEqual(["Restaurant.java", "Thermostat.java"]);

    const javac = Bun.which("javac");
    if (javac) {
      const sources = mainSources.map((file) => join(main, file));
      const compiled = Bun.spawnSync([javac, "-d", join(sandbox, "classes"), ...sources]);
      expect(compiled.exitCode, compiled.stderr.toString()).toBe(0);
    }
  });

  /**
   * A stand-in mvn that "compiles" by checking the project's file contents:
   * with AIFIRST_TEST_MANIFEST set (sha256sum lines), the project must hold
   * exactly those files with exactly those bytes, or the build fails.
   */
  function manifestCheckingMaven(): Record<string, string> {
    const env = fakeJavaToolchain();
    writeFileSync(join(sandbox, "bin", "mvn"), [
      "#!/bin/sh",
      '[ -z "$AIFIRST_TEST_MANIFEST" ] && exit 0',
      'find . -type f -not -path "./target/*" | sed "s|^\\./||" | sort > "$AIFIRST_TEST_MANIFEST.actual"',
      'sed "s/^[0-9a-f]*  //" "$AIFIRST_TEST_MANIFEST" | sort | diff - "$AIFIRST_TEST_MANIFEST.actual" || exit 1',
      'sha256sum -c --quiet "$AIFIRST_TEST_MANIFEST" || exit 1',
      "",
    ].join("\n"));
    return env;
  }

  /** sha256sum lines for files (project-relative path -> text). */
  function manifest(name: string, files: Record<string, string>): string {
    const path = join(sandbox, `${name}.sha256`);
    const lines = Object.entries(files).map(([file, text]) =>
      `${new Bun.CryptoHasher("sha256").update(text.endsWith("\n") ? text : `${text}\n`).digest("hex")}  ${file}`);
    writeFileSync(path, lines.join("\n") + "\n");
    return path;
  }

  function projectFiles(root: string, prefix = ""): Record<string, string> {
    const files: Record<string, string> = {};
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) Object.assign(files, projectFiles(root, path));
      else files[path] = readFileSync(join(root, path), "utf8");
    }
    return files;
  }

  shellTest("going back to java-6-03 after 6-15 writes the project as it was at 6-03, and 6-15 restores it (6.21b)", async () => {
    const env = manifestCheckingMaven();
    const { content } = resolveContent();
    const step = (id: string) => content.steps.find((candidate) => candidate.id === id)!;
    for (let index = 1; index <= 15; index++) {
      const id = `java-6-${String(index).padStart(2, "0")}`;
      const ran = await aifirst(["run", id, "--yes", "--format", "json"], env);
      expect(ran.code, `${id}: ${ran.stdout}${ran.stderr}`).toBe(0);
    }
    const latest = projectFiles(chapter6());
    expect(Object.keys(latest)).toContain("src/main/java/TrafficLight.java");

    // The project at 6-03, from the book itself: 6-01's Thermostat, 6-02's
    // ThermostatApp (CB 6-2), 6-03's test and pom.xml, and nothing else.
    const pom = step("java-6-03").scaffold!.files.find((file) => file.path === "pom.xml")!.content!;
    const at603 = {
      "pom.xml": pom,
      "src/main/java/Thermostat.java": step("java-6-01").response,
      "src/main/java/ThermostatApp.java": step("java-6-02").response,
      "src/test/java/ThermostatTest.java": step("java-6-03").response,
    };
    const refused = await aifirst(["run", "java-6-03", "--yes", "--format", "json"], env);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout || refused.stderr).error.hint).toContain("then run java-6-15 again to return");

    const back = await aifirst(["run", "java-6-03", "--yes", "--force"], {
      ...env,
      AIFIRST_TEST_MANIFEST: manifest("at-6-03", at603),
    });
    expect(back.code, back.stdout + back.stderr).toBe(0);
    expect(projectFiles(chapter6())).toEqual(Object.fromEntries(
      Object.entries(at603).map(([file, text]) => [file, text.endsWith("\n") ? text : `${text}\n`]),
    ));
    expect(back.stdout).toContain("went back to java-6-03's version of src/main/java/ThermostatApp.java (it held java-6-13's newer version)");
    // The exercise that created the file, not its last writer (java 6.3).
    expect(back.stdout).toContain("removed src/main/java/TemperatureSensor.java (added by java-6-13, after java-6-03)");
    expect(back.stdout).toContain("the project is now as the book has it at java-6-03; run java-6-15 again to return to the latest project");

    const restored = await aifirst(["run", "java-6-15", "--yes"], {
      ...env,
      AIFIRST_TEST_MANIFEST: manifest("at-6-15", latest),
    });
    expect(restored.code, restored.stdout + restored.stderr).toBe(0);
    expect(restored.stdout).toContain("restored src/main/java/Thermostat.java to java-6-14's version, which java-6-15 builds on");
    expect(projectFiles(chapter6())).toEqual(latest);
  }, 60_000);

  shellTest("an edited file from an earlier exercise is kept, and going back says so", async () => {
    const env = fakeJavaToolchain();
    for (const id of ["java-6-01", "java-6-02", "java-6-03", "java-6-05"]) {
      expect((await aifirst(["run", id, "--yes", "--format", "json"], env)).code).toBe(0);
    }
    const test = join(chapter6(), "src", "test", "java", "RestaurantTest.java");
    writeFileSync(test, "// mine\n");
    const back = await aifirst(["run", "java-6-03", "--yes", "--force", "--format", "json"], env);
    expect(back.code, back.stderr).toBe(0);
    expect(readFileSync(test, "utf8")).toBe("// mine\n");
    expect(JSON.parse(back.stdout).kept).toContainEqual({ path: "src/test/java/RestaurantTest.java", reason: "obsolete" });
  });

  it("saves an edited prerequisite file aside when the reader picks the book's version", () => {
    const { content } = resolveContent();
    const step = content.steps.find((candidate) => candidate.id === "java-6-15")!;
    const example = content.examples.find((candidate) => candidate.id === step.exampleId)!;
    const store = new GeneratedFileStore(join(sandbox, "records"));
    const into = join(sandbox, "chapter-6-testing", "src", "main", "java", "Restaurant.java");
    prepareExerciseFiles(content, example, step, { into, generatedFiles: store });
    const test = join(sandbox, "chapter-6-testing", "src", "test", "java", "RestaurantTest.java");
    const book = readFileSync(test, "utf8");
    writeFileSync(test, "// mine\n");

    expect(editedNeededFiles(content, example, step, { into, generatedFiles: store })).toEqual([test]);
    const kept = prepareExerciseFiles(content, example, step, { into, generatedFiles: store, editedFiles: { [test]: "keep" } });
    expect(kept.keptFiles).toEqual([{ path: "src/test/java/RestaurantTest.java", reason: "chosen" }]);
    expect(readFileSync(test, "utf8")).toBe("// mine\n");

    const replaced = prepareExerciseFiles(content, example, step, { into, generatedFiles: store, editedFiles: { [test]: "replace" } });
    expect(replaced.savedFiles).toEqual([{ path: "src/test/java/RestaurantTest.java", backup: `${test}.mine` }]);
    expect(readFileSync(`${test}.mine`, "utf8")).toBe("// mine\n");
    expect(readFileSync(test, "utf8")).toBe(book);
  });

  /** A PATH whose mvn prints `output` and exits 1, as a failing Maven build does. */
  function failingMaven(output: string): Record<string, string> {
    const env = fakeJavaToolchain();
    const bin = join(sandbox, "bin");
    writeFileSync(join(bin, "maven-output.txt"), output);
    writeFileSync(join(bin, "mvn"), `#!/bin/sh\ncat "${join(bin, "maven-output.txt")}"\nexit 1\n`);
    return env;
  }

  shellTest("a failed compile is attributed to the compile, not the run after it", async () => {
    const env = failingMaven("[ERROR] COMPILATION ERROR :\n[INFO] BUILD FAILURE\n");
    const result = await aifirst(["run", "java-6-02", "--yes", "--format", "json"], env);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).ran.failedCommand).toBe("mvn -B -ntp -Dstyle.color=never -q -DskipTests compile");
  });

  shellTest("java-6-13's tests failing as the book shows is accepted and said to be expected", async () => {
    const env = failingMaven([
      "[INFO] Running ThermostatTest",
      "[ERROR] Tests run: 7, Failures: 4, Errors: 0, Skipped: 0",
      "[INFO] BUILD FAILURE",
      "",
    ].join("\n"));
    const result = await aifirst(["run", "java-6-13", "--yes"], env);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("Tests run: 7, Failures: 4");
    expect(result.stdout).toContain("tests failed as the book intends");
    expect(result.stdout).not.toContain("not recorded");
  });

  shellTest("a compile error in java-6-13 is not taken for the book's failing tests", async () => {
    const env = failingMaven([
      "[ERROR] COMPILATION ERROR :",
      "[ERROR] /p/src/main/java/Thermostat.java:[12,9] cannot find symbol",
      "[INFO] BUILD FAILURE",
      "",
    ].join("\n"));
    const result = await aifirst(["run", "java-6-13", "--yes", "--format", "json"], env);
    expect(result.code).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.ran.ok).toBe(false);
    expect(output.recorded).toBe(false);
  });

  shellTest("java-2-12 rewrites java-2-10's WelcomeNameInput.java in place and runs it", async () => {
    // java-2-12 asks the reader to change 2-10's program, not start a new one
    // (`rewrites`), so both share one file at the top of the workspace.
    const bin = join(sandbox, "bin");
    mkdirSync(bin, { recursive: true });
    // Stand-in java: name the file it ran and print that file.
    writeFileSync(join(bin, "java"), '#!/bin/sh\nfor last; do :; done\necho "ran $last"\ncat "$last"\n');
    chmodSync(join(bin, "java"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
    const javaRoot = join(sandbox, "home", "aifirst", "java");
    const { content } = resolveContent();
    const response = (id: string) => content.steps.find((step) => step.id === id)!.response.trimEnd();

    expect((await aifirst(["run", "java-2-10", "--yes", "--format", "json"], env)).code).toBe(0);
    const result = await aifirst(["run", "java-2-12", "--yes", "--format", "json"], env);
    expect(result.code, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.path).toBe(join(javaRoot, "WelcomeNameInput.java"));
    expect(output.replaced).toBe("java-2-10");
    expect(output.ran.stdout).toContain("ran WelcomeNameInput.java");
    expect(output.ran.stdout).toContain("import java.util.Scanner;");
    expect(readdirSync(javaRoot).filter((name) => name.endsWith(".java"))).toEqual(["WelcomeNameInput.java"]);
    expect(existsSync(join(javaRoot, "java-2-12"))).toBe(false);
    expect(readFileSync(join(javaRoot, "WelcomeNameInput.java"), "utf8").trimEnd()).toBe(response("java-2-12"));
  });

  shellTest("a later exercise replaces an unedited earlier book file with its newer version", async () => {
    // The java 6.17 regression: 6-09's String-returning Thermostat lost to 6-07's.
    const env = fakeJavaToolchain();
    const thermostat = join(chapter6(), "src", "main", "java", "Thermostat.java");
    expect((await aifirst(["run", "java-6-08", "--yes", "--format", "json"], env)).code).toBe(0);
    expect(readFileSync(thermostat, "utf8")).toContain("public void printStatusToDisplay()");

    const json = await aifirst(["run", "java-6-09", "--yes", "--format", "json"], env);
    expect(json.code, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout).updated).toContain("src/main/java/Thermostat.java");
    expect(readFileSync(thermostat, "utf8")).toContain("public String printStatusToDisplay()");

    // Going back to 6-08 now needs --force (java r3 6.21); then the text run names the update.
    expect((await aifirst(["run", "java-6-08", "--yes", "--format", "json"], env)).code).toBe(1);
    expect((await aifirst(["run", "java-6-08", "--yes", "--force", "--format", "json"], env)).code).toBe(0);
    const text = await aifirst(["run", "java-6-09", "--yes"], env);
    expect(text.stdout).toContain("updated src/main/java/Thermostat.java to the book's version for java-6-09");
  });

  shellTest("keeps a reader-edited file the exercise needs in a new version, and says how to get it", async () => {
    // java 5.10: the prerequisite was skipped silently.
    const env = fakeJavaToolchain();
    const thermostat = join(chapter6(), "src", "main", "java", "Thermostat.java");
    expect((await aifirst(["run", "java-6-08", "--yes", "--format", "json"], env)).code).toBe(0);
    writeFileSync(thermostat, "// learner change\n" + readFileSync(thermostat, "utf8"));

    const result = await aifirst(["run", "java-6-09", "--yes"], env);
    expect(result.stdout).toContain("kept your edits to src/main/java/Thermostat.java");
    expect(result.stdout).toContain("aifirst run java-6-09 --force");
    expect(readFileSync(thermostat, "utf8")).toStartWith("// learner change");

    // --force takes the book's version.
    expect((await aifirst(["run", "java-6-09", "--yes", "--force", "--format", "json"], env)).code).toBe(0);
    expect(readFileSync(thermostat, "utf8")).toContain("public String printStatusToDisplay()");
  });

  shellTest("never deletes a learner-modified file the clean list names, and says it was kept", async () => {
    const env = fakeJavaToolchain();
    expect((await aifirst(["run", "java-6-02", "--yes", "--format", "json"], env)).code).toBe(0);
    const app = join(chapter6(), "src", "main", "java", "ThermostatApp.java");
    writeFileSync(app, "// learner change\n" + readFileSync(app, "utf8"));

    const result = await aifirst(["run", "java-6-05", "--yes"], env);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("kept your edits to src/main/java/ThermostatApp.java");
    expect(readFileSync(app, "utf8")).toStartWith("// learner change");
  });

  it("reports missing dependencies before writing or recording anything", async () => {
    const dir = join(sandbox, "dependency-pack", "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "ai-first-python-programming.json"),
      JSON.stringify({
        title: "Dependency Python",
        tag: "py",
        language: "python",
        sections: [{
          title: "S",
          chapters: [{
            title: "Chapter 1: C",
            examples: [{
              id: "py-1-01",
              title: "Missing Dependency",
              prompt: "p",
              response: "print('should not run')",
              dependencies: [{
                kind: "python-package",
                package: "DefinitelyMissing",
                module: "aifirst_module_that_does_not_exist",
              }],
            }],
          }],
        }],
      }),
    );

    const r = await aifirst(["run", "py-1-01", "--format", "json"], {
      AIFIRST_CONTENT_DIR: join(sandbox, "dependency-pack"),
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    const error = JSON.parse(r.stderr).error;
    expect(error.code).toBe("missing_dependencies");
    expect(error.details.missing[0].package).toBe("DefinitelyMissing");
    expect(error.details.installCommand).toContain("--yes");
    expect(existsSync(join(sandbox, "missing_dependency.py"))).toBe(false);
    expect(await done()).toBe(0);
  });

  it("writes the file, runs it, and records it", async () => {
    const r = await aifirst(["run", "py-1-01", "--format", "json"]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.wrote).toBe(true);
    expect(out.ran.ok).toBe(true);
    // Trimmed: the interpreter's line endings are the platform's business
    // (Python emits CRLF on Windows) and we report its output as captured.
    expect(out.ran.stdout.trim()).toBe("Hello, World!");
    expect(out.recorded).toBe(true);
    expect(readFileSync(out.path, "utf8")).toBe('print("Hello, World!")\n');
    expect(await done()).toBe(1);
  });

 it(
    "names a Java file after its public class and runs it",
    async () => {
      const r = await aifirst(["run", "java-1-01", "--format", "json"]);
      // Java may not be installed; handle both cases
      if (r.code === 0) {
        const out = JSON.parse(r.stdout);
        expect(out.path.endsWith("HelloWorld.java")).toBe(true);
        expect(out.ran.ok).toBe(true);
        expect(out.ran.stdout).toContain("Hello, World!");
      } else {
        // Java not installed. The file was written.
        const err = JSON.parse(r.stderr);
        expect(err.error.message).toContain("java");
      }
    },
    // `java Foo.java` compiles in memory on every run; a cold Windows runner
    // takes well over the default 5s.
    60_000,
  );

  it("feeds the authored sample to an exercise that reads input", async () => {
    const r = await aifirst(["run", "py-3-10", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.stdin).toBe("\n\n\nstop\n");
    expect(out.ran.ok).toBe(true);
    expect(out.ran.stdout).toContain("Stopped.");
    expect(out.recorded).toBe(true);
  });

  shellTest("lets a terminal reader answer an interactive exercise", async () => {
    const scenario = join(sandbox, "interactive-run.json");
    writeFileSync(scenario, JSON.stringify({
      columns: 100,
      rows: 30,
      timeoutSeconds: 15,
      actions: [
        { wait: "What is your name?", text: "Ada", enter: true },
        { wait: "Hello, Ada!" },
        { wait: "recorded py-2-08 as done" },
      ],
    }));
    const proc = Bun.spawn([
      "python3",
      TTY_DRIVER,
      scenario,
      process.execPath,
      "run",
      ENTRY,
      "run",
      "py-2-08",
    ], {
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

    expect(proc.exitCode, `${stderr}\n${stdout}`).toBe(0);
    expect(stdout).toContain("Hello, Ada!");
    expect(stdout).not.toContain("Hello, Sushi!");
  });

  it("runs the final step of a progressive exercise", async () => {
    const r = await aifirst(["run", "py-3-01", "--format", "json"]);
    expect(JSON.parse(r.stdout).stepId).toBe("py-3-01.3");
  });

  it("can run one named step", async () => {
    const r = await aifirst(["run", "py-3-01.1", "--format", "json"]);
    expect(JSON.parse(r.stdout).stepId).toBe("py-3-01.1");
  });

  it("does not record an exercise whose program fails", async () => {
    // The headline rule. Every real exercise runs clean by design, so proving this
    // needs a pack with a deliberately failing exercise.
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

    const r = await aifirst(["run", "py-1-01", "--format", "json"], {
      AIFIRST_CONTENT_DIR: join(sandbox, "broken"),
    });
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.wrote).toBe(true); // the file is still written, so they can debug it
    expect(out.ran.ok).toBe(false);
    expect(out.ran.exitCode).toBe(3);
    expect(out.recorded).toBe(false);
    expect(await done()).toBe(0);
  });

  it("refuses to replace a file whose contents differ", async () => {
    const path = pythonWorkspaceFile("HelloWorld.py");
    writeFileSync(path, "# my own attempt\n");
    const r = await aifirst(["run", "py-1-01"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("already exists with different contents");
    expect(readFileSync(path, "utf8")).toBe("# my own attempt\n");
    expect(await done()).toBe(0);
  });

  it("proceeds when the existing file already matches", async () => {
    writeFileSync(pythonWorkspaceFile("HelloWorld.py"), 'print("Hello, World!")\n');
    const r = await aifirst(["run", "py-1-01", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.wrote).toBe(false);
    expect(out.ran.ok).toBe(true);
    expect(out.recorded).toBe(true);
  });

  it("refreshes unchanged generated code after a content correction", async () => {
    const oldPack = writeVersionedBook(join(sandbox, "old-pack"), 'print("old")');
    const newPack = writeVersionedBook(join(sandbox, "new-pack"), 'print("new")');
    const latestPack = writeVersionedBook(join(sandbox, "latest-pack"), 'print("latest")');

    const first = await aifirst(["run", "py-1-01", "--format", "json"], { AIFIRST_CONTENT_DIR: oldPack });
    expect(first.code).toBe(0);
    const path = JSON.parse(first.stdout).path as string;

    const corrected = await aifirst(["run", "py-1-01", "--format", "json"], { AIFIRST_CONTENT_DIR: newPack });
    expect(corrected.code).toBe(0);
    expect(JSON.parse(corrected.stdout).wrote).toBe(true);
    expect(readFileSync(path, "utf8")).toBe('print("new")\n');

    writeFileSync(path, "# learner change\n");
    const protectedRun = await aifirst(["run", "py-1-01"], { AIFIRST_CONTENT_DIR: latestPack });
    expect(protectedRun.code).toBe(1);
    expect(readFileSync(path, "utf8")).toBe("# learner change\n");
  });

  it("keeps the original completion date when re-run", async () => {
    await aifirst(["run", "py-1-01"]);
    const first = JSON.parse((await aifirst(["progress", "--all", "--format", "json"])).stdout);
    const r = await aifirst(["run", "py-1-01", "--format", "json"]);
    // Already recorded, so nothing new is written to the ledger.
    expect(JSON.parse(r.stdout).recorded).toBe(false);
    expect(JSON.parse((await aifirst(["progress", "--all", "--format", "json"])).stdout).overall.done).toBe(
      first.overall.done,
    );
  });

  it("explains itself when the runtime is missing", async () => {
    const r = await aifirst(["run", "py-1-01"], { PATH: "/nonexistent" });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not installed/);
    expect(await done()).toBe(0);
  });

  it("needs an exercise id", async () => {
    const r = await aifirst(["run"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("needs an exercise id");
  });
});

describe("book scoping", () => {
  it("next asks which book before guessing", async () => {
    const r = await aifirst(["next", "--format", "json"]);
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.needsBookChoice).toBe(true);
    expect(out.next).toBeNull();
    expect(out.books.map((b: { tag: string }) => b.tag).sort()).toEqual(["java", "py"]);
  });

  it("scopes next and progress to the chosen book", async () => {
    await aifirst(["book", "py"]);
    // next auto-runs in bare-mode; use show to read without running
    const s = JSON.parse((await aifirst(["show", "py-1-01", "--format", "json"])).stdout);
    expect(s.language).toBe("python");
    expect(JSON.parse((await aifirst(["progress", "--format", "json"])).stdout).overall.total).toBe(74);
  });

  it("never hands a Python reader a Java exercise", async () => {
    // The original bug: ids sort java-* first, so `next` offered Java.
    await aifirst(["book", "py"]);
    for (let i = 0; i < 5; i++) {
      const n = JSON.parse((await aifirst(["next", "--format", "json"])).stdout);
      if (!n.next) break;
      expect(n.next.id.startsWith("py-")).toBe(true);
      await aifirst(["done", n.next.id]);
    }
  });

  it("switches books on request", async () => {
    await aifirst(["book", "py"]);
    await aifirst(["book", "java"]);
    // next auto-runs; use show to read without running
    const s = JSON.parse((await aifirst(["show", "java-1-01", "--format", "json"])).stdout);
    expect(s.language).toBe("java");
  });

  // Clearing a book is one subprocess per exercise -- 86 of them for Java now that
  // chapters 4-9 are imported. That is well past bun's 5s default on a Windows
  // runner, and the test is measuring behaviour at the end of a book, not speed.
  it("congratulates at the end of a book instead of crossing into another", async () => {
    await aifirst(["book", "java"]);
    // Clear the whole Java book.
    const ids = JSON.parse((await aifirst(["list", "java", "--format", "json"])).stdout)
      .books[0].chapters.flatMap((c: { exercises: { id: string }[] }) => c.exercises.map((e) => e.id));
    for (const id of ids) await aifirst(["done", id]);

    const r = await aifirst(["next", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.complete).toBe(true);
    expect(out.next).toBeNull();
    expect(out.book.tag).toBe("java");
    // It offers the other book rather than silently serving it.
    expect(out.otherBooks.map((b: { tag: string }) => b.tag)).toContain("py");
    expect(r.code).toBe(0);
  }, 180_000);

  it("book with no argument reports the current choice", async () => {
    expect(JSON.parse((await aifirst(["book", "--format", "json"])).stdout).needsBookChoice).toBe(true);
    await aifirst(["book", "py"]);
    const out = JSON.parse((await aifirst(["book", "--format", "json"])).stdout);
    expect(out.active).toBe("ai-first-python-programming");
    expect(out.needsBookChoice).toBe(false);
  });

  it("all unscopes", async () => {
    await aifirst(["book", "all"]);
    expect(JSON.parse((await aifirst(["progress", "--format", "json"])).stdout).overall.total).toBe(AUTHORED_EXERCISES);
  });

  it("keeps the book choice when progress is reset", async () => {
    // Config is a separate file precisely so wiping progress doesn't send the
    // learner back to a setup question.
    await aifirst(["book", "py"]);
    await aifirst(["run", "py-1-01"]);
    await aifirst(["reset", "--all"]);
    expect(JSON.parse((await aifirst(["book", "--format", "json"])).stdout).active).toBe(
      "ai-first-python-programming",
    );
  });

  it("rejects an unknown book", async () => {
    const r = await aifirst(["book", "cobol"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("No book matches");
  });
});

describe("the run target label", () => {
  const step = (execution: Record<string, unknown>) => ({ execution } as unknown as Step);

  it("names a driver entrypoint that is not the response file", () => {
    expect(runTargetLabel(step({ mode: "run", entrypoint: "run_shelter.py" }), [["python3", "run_shelter.py"]], "/w/robot_pets.py"))
      .toBe("run_shelter.py");
  });

  it("names a build command that does not mention the response file", () => {
    expect(runTargetLabel(step({ mode: "test", commands: [["mvn", "-q", "test"]] }), [["mvn", "-q", "test"]], "/w/Restaurant.java"))
      .toBe("mvn -q test");
  });

  it("says nothing extra when the response file is what runs", () => {
    expect(runTargetLabel(step({ mode: "run" }), [["python3", "hello.py"]], "/w/hello.py")).toBeUndefined();
    expect(runTargetLabel(step({ mode: "run", entrypoint: "hello.py" }), [["python3", "hello.py"]], "/w/hello.py")).toBeUndefined();
  });
});

describe("project exercises write their response only inside the project (book run 7, java 10.13, B8/K1; py 8.15)", () => {
  // Each step's response is one of its project's files; a prepare from a
  // fresh workspace wrote a second copy at the workspace root (Transaction.java
  // without its package, sample-transactions.csv, save_the_duckling.py, ...).
  const cases: [string, string, string][] = [
    ["py-9-01", "save_the_duckling.py", "main.py"],
    ["py-10-01", "design_a_level_editor.py", "level_editor.py"],
    ["java-11-01", "Transaction.java", "src/main/java/com/example/finance/Transaction.java"],
    ["java-12-01", "pom.xml", "pom.xml"],
    ["java-12-02", "sample-transactions.csv", "sample-data/sample-transactions.csv"],
    ["java-12-03", "BudgetService.java", "src/main/java/com/example/finance/BudgetService.java"],
    ["java-12-04", "Category.java", "src/main/java/com/example/finance/Category.java"],
    ["java-12-05", "CategoryTrendService.java", "src/main/java/com/example/finance/CategoryTrendService.java"],
    ["java-12-06", "ReallocationService.java", "src/main/java/com/example/finance/ReallocationService.java"],
  ];
  for (const [id, stray, own] of cases) {
    it(`${id} writes ${own}, and no ${stray} at the workspace root`, () => {
      const previous = { home: process.env.AIFIRST_HOME_OVERRIDE, state: process.env.AIFIRST_STATE_DIR };
      process.env.AIFIRST_HOME_OVERRIDE = join(sandbox, "home");
      process.env.AIFIRST_STATE_DIR = join(sandbox, "state");
      try {
        const { content } = resolveContent();
        const example = content.examples.find((candidate) => candidate.id === id)!;
        const step = finalResponse(example);
        const workspace = join(sandbox, "home", "aifirst", example.bookTag);
        const into = defaultExercisePath(content, example, step);
        expect(into).toBe(join(workspace, own));
        const prepared = prepareExerciseFiles(content, example, step, { into, generatedFiles: new GeneratedFileStore(join(sandbox, "state", "generated")) });
        expect(prepared.cwd).toBe(workspace);
        expect(prepared.wrote).toBe(true);
        expect(prepared.scaffoldFiles).not.toContain(own);
        if (stray !== own) expect(existsSync(join(workspace, stray))).toBe(false);
        expect(existsSync(join(workspace, own))).toBe(true);
      } finally {
        if (previous.home === undefined) delete process.env.AIFIRST_HOME_OVERRIDE;
        else process.env.AIFIRST_HOME_OVERRIDE = previous.home;
        if (previous.state === undefined) delete process.env.AIFIRST_STATE_DIR;
        else process.env.AIFIRST_STATE_DIR = previous.state;
      }
    });
  }
});

describe("the earlier-step guard of `aifirst run` (book run 7, py R.1)", () => {
  shellTest("counts and lists each newer file once", async () => {
    const content = resolveContent().content;
    const workspace = join(sandbox, "home", "aifirst", "py");
    const store = new GeneratedFileStore(join(sandbox, "state", "generated-files"));
    const last = content.steps.find((candidate) => candidate.id === "py-10-03") as ReplayStep;
    for (const [path, text] of authoredReplayState(content, last)) {
      const target = join(workspace, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text);
      store.record(target, "py-10-03");
    }
    const modules = join(sandbox, "modules");
    for (const name of ["pygame", "PIL"]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(join(modules, name, "__init__.py"), "");
    }

    const result = await aifirst(["run", "py-9-01"], { PYTHONPATH: modules });
    const text = `${result.stdout}${result.stderr}`.replace(/\s+/g, " ");
    expect(result.code, text).not.toBe(0);
    const count = Number(/py-9-01 is an earlier step: going back replaces (\d+) newer files?/.exec(text)?.[1]);
    const listed = /Newer files: (.*?)\. Keep the latest project/.exec(text)?.[1]?.split(", ").map((entry) => entry.split(" (")[0]) ?? [];
    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(listed).size).toBe(listed.length);
    expect(count).toBe(listed.length);
  });
});

describe("`aifirst run` of a windowed program (book run 7, py 8.14)", () => {
  shellTest("says a window is opening before it runs, as `next --run` does", async () => {
    const modules = join(sandbox, "modules");
    for (const name of ["pygame", "PIL"]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(join(modules, name, "__init__.py"), "");
    }
    // The stand-in pygame cannot open a window, so the program fails at once.
    const result = await aifirst(["run", "py-9-01"], { PYTHONPATH: modules });
    const hint = result.stdout.indexOf("Opening the program window… close it to finish.");
    expect(hint, `${result.stdout}${result.stderr}`).toBeGreaterThan(-1);
    expect(hint).toBeLessThan(result.stdout.indexOf("Output"));
  });
});
