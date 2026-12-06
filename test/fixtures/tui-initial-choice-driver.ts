import { currentTuiSession, withTuiSession } from "../../src/tui/session";

// A list reopened after the reader picked an entry (an empty chapter) starts
// on that entry, not on the first one.
await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  const choices = Array.from({ length: 12 }, (_, index) => ({ key: String(index + 1), label: `Chapter ${index + 1}` }));
  const picked = await session.choose("Choose a chapter", choices, "Choose a chapter, or type an exercise ID.", "8");
  session.appendText(`PICKED_KEY:${picked?.kind === "choice" ? picked.key : "none"}`);
  await Bun.sleep(100);
}, "AI First Initial Choice Test");
