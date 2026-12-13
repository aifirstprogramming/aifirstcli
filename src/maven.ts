/**
 * Maven and JDK command handling shared by `aifirst run`, the learner and
 * replays.
 */

import { basename } from "node:path";
import type { ExecutionMode } from "./content/types";

export function isMaven(command: readonly string[]): boolean {
  const executable = basename(command[0] ?? "");
  return executable === "mvn" || executable === "mvnw" || executable === "mvn.cmd" || executable === "mvnw.cmd";
}

/**
 * Make a Maven command's output readable to a learner.
 *
 * `-B` (batch mode) stops the download progress bars and `-Dstyle.color=never`
 * stops the ANSI colour codes that showed up as ` [0m [` fragments. `-ntp`
 * (no transfer progress) drops the "Downloading/Downloaded" line for every
 * artifact, about 380 of them on a first JavaFX run, while errors still print
 * (book run 7, java 10.13). In test mode
 * `-q` is dropped: quiet Maven prints nothing when tests pass, so the learner saw
 * no test names and no "Tests run:" counts, which are the point of the chapter.
 */
export function mavenCommand(command: string[], mode: ExecutionMode): string[] {
  if (!isMaven(command)) return command;
  // A build that runs the tests (PocketCFO's `mvn -q clean test`) is a test run too (K19).
  const loud = mode === "test" || runsMavenTests(command);
  const rest = command.slice(1).filter((argument) => !loud || (argument !== "-q" && argument !== "--quiet"));
  const flags = [
    ...(rest.includes("-B") || rest.includes("--batch-mode") ? [] : ["-B"]),
    ...(rest.includes("-ntp") || rest.includes("--no-transfer-progress") ? [] : ["-ntp"]),
    ...(rest.some((argument) => argument.startsWith("-Dstyle.color=")) ? [] : ["-Dstyle.color=never"]),
  ];
  return [command[0]!, ...flags, ...rest];
}

const TEST_PHASES = new Set(["test", "integration-test", "package", "verify", "install", "deploy"]);

/** Whether a Maven command runs the tests: a lifecycle phase at or after `test`, and tests not skipped. */
export function runsMavenTests(command: readonly string[]): boolean {
  if (!isMaven(command)) return false;
  const args = command.slice(1);
  const skipped = args.some((argument) =>
    /^-D(?:skipTests|maven\.test\.skip)(?:=true)?$/.test(argument)
  );
  return !skipped && args.some((argument) => TEST_PHASES.has(argument));
}

/** The last "Tests run:" line of Maven output: the totals for the whole run. */
export function mavenTestTotals(output: string): string | undefined {
  return output.replace(ANSI_ESCAPE, "").split(/\r?\n/)
    .map((line) => line.replace(/^\[(?:INFO|ERROR|WARNING)\]\s?/, "").trim())
    .filter((line) => /^Tests run:\s*\d+/.test(line))
    .at(-1)?.replace(/,\s*Time elapsed:.*$/, "");
}

const ANSI_ESCAPE = /\x1b(?:\][\s\S]*?(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~])/g;

/** The text without terminal escape sequences (colour codes, OSC titles). */
export function stripAnsiEscapes(output: string): string {
  return output.replace(ANSI_ESCAPE, "");
}

/**
 * The part of a Maven test run a learner needs: which test classes ran, the
 * "Tests run:" counts, the names of failing tests, compile errors, and the build
 * result. Returns undefined when the output has none of these.
 */
export function mavenTestSummary(output: string): string | undefined {
  const lines = output.replace(ANSI_ESCAPE, "").replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  let inFailures = false;
  for (const raw of lines) {
    const line = raw.replace(/^\[INFO\]\s?/, "").trimEnd();
    const body = line.replace(/^\[(?:ERROR|WARNING)\]\s?/, "");
    if (/^(?:Failures|Errors):\s*$/.test(body) || /COMPILATION ERROR/.test(body)) {
      inFailures = true;
      kept.push(line);
      continue;
    }
    if (inFailures && /^\[ERROR\]\s{2,}\S/.test(line)) {
      if (!kept.includes(line)) kept.push(line);
      continue;
    }
    inFailures = false;
    if (
      /^Running\s+\S+/.test(body) ||
      /Tests run:\s*\d+/.test(body) ||
      /^\[ERROR\]\s+\S.*\.java:\[\d+/.test(line) ||
      /BUILD (?:SUCCESS|FAILURE)/.test(body)
    ) {
      // Maven repeats each compile error in its closing summary (java 6.23).
      if (/\.java:\[\d+/.test(line) && kept.includes(line)) continue;
      kept.push(line);
    }
  }
  return kept.length > 0 ? kept.join("\n") : undefined;
}

/**
 * A test run that compiled and ran, and failed only because assertions failed.
 *
 * Chapter 6 runs the sensor tests on purpose to show four of seven failing
 * (Fig 6-14) before the book reaches for mocking. Such a step is marked
 * `expectsException`, and a compile error must still not count as that
 * failure. Mirrors aifirstcontent's verify (scripts/lib/verify.ts).
 */
export function failedOnlyAssertions(output: string): boolean {
  const text = output.replace(ANSI_ESCAPE, "");
  if (/COMPILATION ERROR|BUILD ERROR|\.java:\[?\d+[,\]].*error|error: cannot find symbol/i.test(text)) return false;
  return /Tests run: \d+, Failures: [1-9]\d*/.test(text);
}

/**
 * Pin the JDK tools to UTF-8, whatever the locale.
 *
 * Under a POSIX/C locale `javac` rejected the books' UTF-8 sources ("unmappable
 * character") and `java` printed `°` and emoji as `??` (book run K17). The
 * stdout/stderr properties matter on JDK 19+, where they no longer follow
 * file.encoding; older JDKs ignore them.
 */
export function javaUtf8Command(command: string[]): string[] {
  const executable = basename(command[0] ?? "").replace(/\.exe$/i, "");
  const rest = command.slice(1);
  if (executable === "javac") {
    return rest.includes("-encoding") ? command : [command[0]!, "-encoding", "UTF-8", ...rest];
  }
  if (executable === "java") {
    const flags = [
      ["-Dfile.encoding=", "-Dfile.encoding=UTF-8"],
      ["-Dstdout.encoding=", "-Dstdout.encoding=UTF-8"],
      ["-Dstderr.encoding=", "-Dstderr.encoding=UTF-8"],
    ].filter(([prefix]) => !rest.some((argument) => argument.startsWith(prefix!))).map(([, flag]) => flag!);
    return [command[0]!, ...flags, ...rest];
  }
  return command;
}
