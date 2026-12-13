import type { Renderable } from "@opentui/core";
import { join } from "node:path";
import { executePreparedExercise, prepareExerciseFiles } from "../../src/commands/run";
import { resolveContent } from "../../src/content";
import { currentTuiSession, withTuiSession } from "../../src/tui/session";

/** Text of every renderable under `node`, depth first. */
function texts(node: Renderable): string[] {
  const own = (node as unknown as { plainText?: unknown }).plainText;
  return [
    ...(typeof own === "string" ? [own] : []),
    ...node.getChildren().flatMap((child) => texts(child as Renderable)),
  ];
}

// The reader's path for "Run the program" on java-7-04 (runPreparedStep →
// executeRun): the exercise prepared in the workspace, then its commands run
// inside the TUI's program panel. The `mvn` on PATH is the test's stand-in.
const { content } = resolveContent();
const example = content.examples.find((candidate) => candidate.id === "java-7-04")!;
const step = example.steps.at(-1)!;
const prepared = prepareExerciseFiles(content, example, step, { into: join(process.cwd(), "workspace", "java-7", "src", "main", "java", "Library.java") });

await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  const result = await session.withTerminalProgram("Running java-7-04", false, (context) =>
    executePreparedExercise(example, step, prepared, {
      noTimeout: true,
      record: false,
      signal: context.signal,
      onStdout: context.onStdout,
      onStderr: context.onStderr,
    }));
  const transcript = (session as unknown as { transcript: Renderable }).transcript;
  const waiting = texts(transcript).some((text) => text.includes("Waiting for output"));
  session.appendText(`PROGRAM_STOPPED:${result.aborted} WAITING_LEFT:${waiting}`);
  await Bun.sleep(100);
}, "AI First Maven Stop Test");
