import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandsFor, isDeliberateFailure, readableCommand } from "../src/commands/run";
import { resolveContent } from "../src/content";
import { failedOnlyAssertions, javaUtf8Command, mavenCommand, mavenTestSummary, mavenTestTotals, runsMavenTests } from "../src/maven";

describe("Maven output for learners", () => {
  test("runs tests in batch mode without colour, and not quietly", () => {
    expect(mavenCommand(["mvn", "-q", "test"], "test")).toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "test"]);
    expect(mavenCommand(["mvn", "-q", "-DskipTests", "compile"], "compile"))
      .toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "-q", "-DskipTests", "compile"]);
    expect(mavenCommand(["mvn", "-B", "-ntp", "-Dstyle.color=never", "test"], "test")).toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "test"]);
    expect(mavenCommand(["java", "-q"], "test")).toEqual(["java", "-q"]);
  });

  test("hides per-artifact download lines, and the flag from the command a reader sees (book run 7, java 10.13)", () => {
    expect(mavenCommand(["mvn", "javafx:run"], "run")).toContain("-ntp");
    expect(mavenCommand(["mvn", "--no-transfer-progress", "javafx:run"], "run")).not.toContain("-ntp");
    expect(readableCommand(mavenCommand(["mvn", "javafx:run"], "run"))).toBe("mvn javafx:run");
  });

  test("a project build that runs the tests is loud too, whatever its mode (K19)", () => {
    // PocketCFO's replay runs `mvn -q clean test` as a build.
    expect(mavenCommand(["mvn", "-q", "clean", "test"], "build")).toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "clean", "test"]);
    expect(mavenCommand(["mvn", "-q", "package"], "run")).toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "package"]);
    expect(mavenCommand(["mvn", "-q", "-DskipTests", "package"], "build"))
      .toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "-q", "-DskipTests", "package"]);
    expect(mavenCommand(["mvn", "-q", "javafx:run"], "build")).toEqual(["mvn", "-B", "-ntp", "-Dstyle.color=never", "-q", "javafx:run"]);
    expect(runsMavenTests(["mvn", "verify", "-Dmaven.test.skip=true"])).toBe(false);
    expect(runsMavenTests(["python3", "test"])).toBe(false);
  });

  test("reads the run's test totals", () => {
    expect(mavenTestTotals([
      "[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s - in BudgetServiceTest",
      "[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0",
      "[INFO] BUILD SUCCESS",
    ].join("\n"))).toBe("Tests run: 14, Failures: 0, Errors: 0, Skipped: 0");
    expect(mavenTestTotals("BUILD SUCCESS")).toBeUndefined();
  });

  test("keeps test classes, counts and failing test names, and drops the noise", () => {
    const output = [
      "\x1b[1;34mINFO\x1b[m Scanning for projects...",
      "[INFO] Downloading from central: https://repo.maven.apache.org/x.pom",
      "[INFO] -------------------------------------------------------",
      "[INFO]  T E S T S",
      "[INFO] Running ThermostatTest",
      "[ERROR] Tests run: 7, Failures: 2, Errors: 0, Skipped: 0, Time elapsed: 0.05 s <<< FAILURE! - in ThermostatTest",
      "[INFO] Results:",
      "[ERROR] Failures: ",
      "[ERROR]   ThermostatTest.returnsHeatingWhenTemperatureIsLow:12 expected: <Heating> but was: <Idle>",
      "[ERROR]   ThermostatTest.ecoModeAllowsCooler:30 expected: <Idle> but was: <Cooling>",
      "[INFO] ",
      "[ERROR] Tests run: 7, Failures: 2, Errors: 0, Skipped: 0",
      "[INFO] BUILD FAILURE",
      "[INFO] Total time:  3.2 s",
    ].join("\n");
    const summary = mavenTestSummary(output)!;
    expect(summary).toContain("Running ThermostatTest");
    expect(summary).toContain("Tests run: 7, Failures: 2");
    expect(summary).toContain("ThermostatTest.returnsHeatingWhenTemperatureIsLow");
    expect(summary).toContain("ThermostatTest.ecoModeAllowsCooler");
    expect(summary).toContain("BUILD FAILURE");
    expect(summary).not.toContain("Downloading");
    expect(summary).not.toContain("Total time");
    expect(summary).not.toContain("\x1b");
  });

  test("lists each compile error once, though Maven repeats them in its summary (java 6.23)", () => {
    const error = "[ERROR] /p/src/main/java/ThermostatApp.java:[4,33] constructor Thermostat cannot be applied";
    const summary = mavenTestSummary([
      "[INFO] --- compiler:3.11.0:compile ---",
      "[ERROR] COMPILATION ERROR : ",
      error,
      "[INFO] BUILD FAILURE",
      "[ERROR] Failed to execute goal ...: Compilation failure",
      error,
    ].join("\n"))!;
    expect(summary.split(error).length - 1).toBe(1);
    expect(summary).toContain("BUILD FAILURE");
  });

  test("has nothing to summarise in unrelated output", () => {
    expect(mavenTestSummary("hello\nworld")).toBeUndefined();
  });
});

describe("commands as a reader types them", () => {
  test("drops the flags added only for readable output", () => {
    expect(readableCommand(javaUtf8Command(["java", "HelloWorld.java"]))).toBe("java HelloWorld.java");
    expect(readableCommand(javaUtf8Command(["javac", "-d", "out", "A.java"]))).toBe("javac -d out A.java");
    expect(readableCommand(mavenCommand(["mvn", "-q", "test"], "test"))).toBe("mvn test");
  });
});

describe("JDK encoding", () => {
  test("pins javac and java to UTF-8", () => {
    expect(javaUtf8Command(["javac", "-d", "out", "A.java"])).toEqual(["javac", "-encoding", "UTF-8", "-d", "out", "A.java"]);
    expect(javaUtf8Command(["java", "A.java"])).toEqual([
      "java", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "A.java",
    ]);
    expect(javaUtf8Command(["javac", "-encoding", "latin1", "A.java"])).toEqual(["javac", "-encoding", "latin1", "A.java"]);
    expect(javaUtf8Command(["python3", "a.py"])).toEqual(["python3", "a.py"]);
  });

  test("every Java exercise command is pinned", () => {
    const { content } = resolveContent();
    for (const example of content.examples.filter((candidate) => candidate.language === "java")) {
      for (const step of example.steps) {
        for (const command of commandsFor(example, step, "Main.java")) {
          if (command[0] === "javac") expect(command, step.id).toContain("-encoding");
          if (command[0] === "java") expect(command, step.id).toContain("-Dfile.encoding=UTF-8");
        }
      }
    }
  });

  const hasJdk = Bun.which("java") !== null && Bun.which("javac") !== null;
  (hasJdk ? test : test.skip)("prints a degree sign under LANG=C", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aifirst-java-utf8-"));
    try {
      writeFileSync(join(dir, "Degrees.java"), "public class Degrees { public static void main(String[] a) { System.out.println(\"72°F\"); } }\n");
      const env = { ...process.env, LANG: "C", LC_ALL: "C" };
      for (const command of [javaUtf8Command(["javac", "-d", "out", "Degrees.java"]), javaUtf8Command(["java", "-cp", "out", "Degrees"])]) {
        const result = Bun.spawnSync(command, { cwd: dir, env });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        if (command[0] === "java") expect(result.stdout.toString("utf8")).toContain("72°F");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const assertionFailures = [
    "[INFO] Running ThermostatTest",
    "[ERROR] Tests run: 7, Failures: 4, Errors: 0, Skipped: 0, Time elapsed: 0.05 s <<< FAILURE! -- in ThermostatTest",
    "[ERROR] Tests run: 7, Failures: 4, Errors: 0, Skipped: 0",
    "[INFO] BUILD FAILURE",
  ].join("\n");
  const compileError = [
    "[ERROR] COMPILATION ERROR :",
    "[ERROR] /p/src/main/java/Thermostat.java:[12,9] cannot find symbol",
    "[INFO] BUILD FAILURE",
  ].join("\n");

  test("a test run counts as the book's deliberate failure only when tests ran and assertions failed", () => {
    expect(failedOnlyAssertions(assertionFailures)).toBe(true);
    expect(failedOnlyAssertions(compileError)).toBe(false);
    // A compile error alongside an earlier module's counts is still a compile error.
    expect(failedOnlyAssertions(`${assertionFailures}\n${compileError}`)).toBe(false);
    expect(failedOnlyAssertions("[INFO] Tests run: 7, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD FAILURE")).toBe(false);
    expect(failedOnlyAssertions("Exception in thread \"main\" java.lang.IllegalStateException")).toBe(false);
  });

  test("expectsException on a test step accepts failing assertions, not a compile error", () => {
    const testStep = { expectsException: true, execution: { mode: "test" as const } };
    const run = (stdout: string, exitCode = 1, timedOut = false) => ({ exitCode, timedOut, stdout, stderr: "" });
    expect(isDeliberateFailure(testStep, run(assertionFailures))).toBe(true);
    expect(isDeliberateFailure(testStep, run(compileError))).toBe(false);
    expect(isDeliberateFailure(testStep, run(assertionFailures, 1, true))).toBe(false);
    expect(isDeliberateFailure(testStep, run(assertionFailures, 0))).toBe(false);
    expect(isDeliberateFailure({ execution: { mode: "test" as const } }, run(assertionFailures))).toBe(false);
    // A program step still only needs to have printed before it threw.
    expect(isDeliberateFailure({ expectsException: true, execution: { mode: "run" as const } }, run("Brewing...\n"))).toBe(true);
    expect(isDeliberateFailure({ expectsException: true, execution: { mode: "run" as const } }, run(""))).toBe(false);
  });
});
