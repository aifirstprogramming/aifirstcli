import type { Renderable } from "@opentui/core";
import { runAsyncProcess } from "../../src/process";
import { currentTuiSession, withTuiSession } from "../../src/tui/session";

/** Text of every renderable under `node`, depth first. */
function texts(node: Renderable): string[] {
  const own = (node as unknown as { plainText?: unknown }).plainText;
  return [
    ...(typeof own === "string" ? [own] : []),
    ...node.getChildren().flatMap((child) => texts(child as Renderable)),
  ];
}

await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  // A program that prints nothing until the learner stops it (java-7-04 during mvn compile).
  const result = await session.withTerminalProgram("Silent program", false, (context) =>
    runAsyncProcess(["sh", "-c", "echo started > started.txt; sleep 30"], {
      cwd: process.cwd(),
      stdin: "ignore",
      signal: context.signal,
      onStdout: context.onStdout,
      onStderr: context.onStderr,
    }));
  const transcript = (session as unknown as { transcript: Renderable }).transcript;
  const waiting = texts(transcript).some((text) => text.includes("Waiting for output"));
  session.appendText(`PROGRAM_STOPPED:${result.aborted} WAITING_LEFT:${waiting}`);
  await Bun.sleep(100);
}, "AI First Program Stop Test");
