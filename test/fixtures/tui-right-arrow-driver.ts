import { currentTuiSession, withTuiSession } from "../../src/tui/session";

// Right takes the highlighted answer of a planning question (py 9.18); in any
// other menu it does nothing.
await withTuiSession(async () => {
  const session = currentTuiSession();
  if (!session) throw new Error("TUI session did not start");
  const choices = [
    { key: "1", label: "Top-down maze", description: "Book default" },
    { key: "2", label: "Platformer", description: "Another style" },
  ];
  const picked = await session.choose("Which gameplay style?", choices, undefined, "2", { rightSelects: true });
  session.appendText(`PICKED_KEY:${picked?.kind === "choice" ? picked.key : "none"}`);
  await Bun.sleep(100);
}, "AI First Right Arrow Test");
