import type { ScrollBoxRenderable } from "@opentui/core";
import { currentTuiSession, withTuiSession } from "../../src/tui/session";

// A status line printed just before a menu redraws (an empty chapter's "No
// exercises in this chapter.", a search miss) must not sit under the panel.
await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  for (let index = 1; index <= 80; index++) session.appendText(`History line ${index}`);
  const choices = Array.from({ length: 12 }, (_, index) => ({ key: String(index + 1), label: `Chapter ${index + 1}` }));
  await session.choose("Choose a chapter", choices, "Choose a chapter, or type an exercise ID.");
  session.appendText("");
  session.appendText("Chapter 8: Empty");
  session.appendText("A goal that is long enough to wrap across the panel width when the terminal is narrow, ending in terminal.");
  session.appendText("No exercises in this chapter.");
  const transcript = (session as unknown as { transcript: ScrollBoxRenderable }).transcript;
  const pending = session.choose("Choose a chapter again", choices, "Choose a chapter, or type an exercise ID.");
  await Bun.sleep(300);
  const maximum = Math.max(0, transcript.scrollHeight - transcript.viewport.height);
  // 80 history lines plus 4 status lines, one of which wraps onto a second row.
  const rows = transcript.scrollHeight >= 85 && transcript.scrollTop >= maximum - 1;
  session.appendText(`STATUS_ROWS_VISIBLE:${rows}`);
  await pending;
}, "AI First Status Test");
