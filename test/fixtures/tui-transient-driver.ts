import type { Renderable } from "@opentui/core";
import { currentTuiSession, withTuiSession } from "../../src/tui/session";

/** Text of every renderable under `node`, depth first. */
function texts(node: Renderable): string[] {
  const own = (node as unknown as { plainText?: unknown }).plainText;
  return [...(typeof own === "string" ? [own] : []), ...node.getChildren().flatMap((child) => texts(child as Renderable))];
}

await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  const transcript = (session as unknown as { transcript: Renderable }).transcript;
  const shown = (marker: string) => texts(transcript).some((text) => text.includes(marker));
  session.appendText("KEPT_LINE");
  session.showTransient("Chapter 8: Coding with Claude\nNo exercises in this chapter.");
  session.showTransient("Chapter 10: Another empty chapter\nNo exercises in this chapter.");
  const replaced = !shown("Chapter 8:") && shown("Chapter 10:");
  session.clearTransient();
  session.appendText(`TRANSIENT replaced:${replaced} cleared:${!shown("No exercises")} kept:${shown("KEPT_LINE")}`);
  await session.choose("Finished?", [{ key: "done", label: "Done" }]);
}, "AI First Transient Test");
