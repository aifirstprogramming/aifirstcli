import { currentTuiSession, withTuiSession } from "../../src/tui/session";

// A digit then Enter chooses once, in a plain menu and in one with a text field (java r3 1.9).
await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  const choices = [
    { key: "a", label: "Alpha" },
    { key: "b", label: "Bravo" },
    { key: "c", label: "Charlie" },
  ];
  const first = await session.choose("First menu", choices);
  const second = await session.choose("Second menu", choices, "Choose, or type words.");
  const third = await session.choose("Third menu", choices);
  const key = (picked: Awaited<ReturnType<typeof session.choose>>) => picked?.kind === "choice" ? picked.key : "none";
  session.appendText(`PICKED:${key(first)}-${key(second)}-${key(third)}`);
  await Bun.sleep(100);
}, "AI First Digit Choice Test");
