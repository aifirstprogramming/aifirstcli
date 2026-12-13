import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderExample, renderStep } from "../src/bookmode/render";
import { respond } from "../src/bookmode/responder";
import { resolveContent } from "../src/content";
import { terminalBlocks } from "../src/learn/terminalRenderer";
import { markdownCodeSpan } from "../src/markdownText";
import { explanationMarkdown } from "../src/learn/native";
import { concealBackslashEscapes, tuiHighlightClient } from "../src/tui/highlighting";
import { transcriptMarkdown } from "../src/tui/streaming";
import { MarkdownRenderable, RGBA, SyntaxStyle, type SimpleHighlight } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

/**
 * The explanation a reader sees comes from the content pack, not from whatever model
 * happens to be driving the CLI.
 *
 * That is what makes the terminal and the VS Code extension agree: the extension has
 * no model and cannot write one, so anything generated at request time would simply
 * not exist there.
 */

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-expl-"));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

async function aifirst(args: string[]): Promise<{ stdout: string; code: number }> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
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
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  return { stdout, code: proc.exitCode ?? 0 };
}

describe("stored explanations", () => {
  it("prints the book's walkthrough for an exercise", async () => {
    const r = await aifirst(["show", "java-4-01"]);
    expect(r.stdout).toContain("Explanation");
    expect(r.stdout).toContain("public static void showWelcomeMessage() {");
  });

  it("hands the explanation to an agent over JSON", async () => {
    const r = await aifirst(["show", "java-4-01", "--format", "json"]);
    const step = JSON.parse(r.stdout).steps[0];
    expect(step.explanation.summary.length).toBeGreaterThan(20);
    expect(step.explanation.lines.length).toBeGreaterThan(0);

    // Every quoted line must exist in the code, or the walkthrough is describing
    // something the reader cannot find on the page.
    const source = new Set(step.response.split("\n").map((l: string) => l.trim()));
    for (const line of step.explanation.lines) {
      expect(source.has(line.code.trim())).toBe(true);
    }
  });

  it("never shows the reader an internal command marker", async () => {
    const r = await aifirst(["show", "java-6-03"]);
    expect(r.stdout).not.toContain("__junit__");
  });
});

/** Prose that Markdown would otherwise eat: brackets, dunders, emphasis, HTML, tables, strike. */
const PROSE = ["car[0] is the first car", "the __init__ method", "a <= b", "x | y", "a ~ b", "a*b and a_b_c", "pizzas[i]"];
const EXPLANATION = {
  summary: `${PROSE.join(". ")}. Call \`code[1]\` next.`,
  lines: [{ code: "x = car[0]", text: "Index [0] is first, see __init__." }],
};

const RAW = RGBA.fromHex("#f1c75b");
const sameColor = (a: RGBA, b: RGBA) => [a.r - b.r, a.g - b.g, a.b - b.b].every((d) => Math.abs(d) < 0.01);

/** Render Markdown the way the TUI transcript does and return the visible text plus the code-styled text. */
async function renderTui(markdown: string, until = "car[0] is"): Promise<{ text: string; code: string }> {
  const { renderer, renderOnce, captureCharFrame, captureSpans } = await createTestRenderer({ width: 200, height: 30 });
  const syntaxStyle = SyntaxStyle.fromStyles({ default: { fg: "#ffffff" }, "markup.raw": { fg: "#f1c75b" } });
  try {
    renderer.root.add(new MarkdownRenderable(renderer, {
      width: "100%",
      height: "auto",
      content: markdown,
      syntaxStyle,
      conceal: true,
      concealCode: true,
      treeSitterClient: tuiHighlightClient,
      internalBlockMode: "top-level",
    }));
    let text = "";
    for (let pass = 0; pass < 50; pass++) {
      await renderOnce();
      text = captureCharFrame();
      if (text.includes(until) && !text.includes("\\")) break;
      await Bun.sleep(20);
    }
    const code = captureSpans().lines
      .map((line) => line.spans.filter((span) => sameColor(span.fg, RAW)).map((span) => span.text).join(""))
      .join("\n");
    return { text, code };
  } finally {
    renderer.destroy();
    syntaxStyle.destroy();
  }
}

function renderPlain(markdown: string): string {
  return terminalBlocks(markdown, { noAnimation: true, color: false, columns: 200 })
    .flatMap((block) => block.fragments.map((fragment) => fragment.text))
    .join("");
}

describe("explanation text as the learner sees it", () => {
  it("renders prose literally in the TUI, with code spans still styled as code", async () => {
    const { text, code } = await renderTui(explanationMarkdown(EXPLANATION));
    for (const prose of PROSE) expect(text).toContain(prose);
    expect(text).toContain("Index [0] is first, see __init__.");
    expect(text).not.toContain("\\");
    expect(text).not.toContain("`");
    expect(code).toContain("code[1]");
    expect(code).toContain("x = car[0]");
    expect(code).not.toContain("car[0] is");
  });

  it("renders prose literally in plain mode, with code spans still styled as code", () => {
    const plain = renderPlain(explanationMarkdown(EXPLANATION));
    for (const prose of PROSE) expect(plain).toContain(prose);
    expect(plain).not.toContain("\\");
    expect(plain).not.toContain("`");
    const colored = terminalBlocks(explanationMarkdown(EXPLANATION), { noAnimation: true, color: true, columns: 200 })
      .flatMap((block) => block.fragments.map((fragment) => fragment.text))
      .join("");
    expect(colored).toContain("\x1b[33mcode[1]");
  });

  it("keeps underscores inside generated file names and identifiers in the TUI (book run 7, py R2.2)", async () => {
    // The py-10-03 build-path note is plain text; the TUI's Markdown read
    // "_2.json, levels/level_" as emphasis and showed "level2.json".
    const note = "main.py differs from the book's py-10-02 version and level_editor.py, levels/level_1.json, "
      + "levels/level_2.json, levels/level_3.json are missing, so this exercise will use its self-contained build path.";
    const prose = "Name it snake_case_names or my_var_name, then call `do_this_now()` and see a_b_c.";
    const { text } = await renderTui(transcriptMarkdown(`${note}\n\n${prose}`, 194), "a_b");
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain("levels/level_1.json, levels/level_2.json, levels/level_3.json are missing");
    expect(flat).toContain("Name it snake_case_names or my_var_name, then call do_this_now() and see a_b_c.");
    expect(flat).not.toContain("\\");
    // Code is left as written, and CommonMark readers see the same text.
    expect(transcriptMarkdown("```python\nmy_var = 1\n```", 194)).toBe("```python\nmy_var = 1\n```");
    expect(renderPlain(transcriptMarkdown(note, 194)).replace(/\s+/g, " ")).toContain("levels/level_2.json, levels/level_3.json");
  });

  it("renders the book-mode step literally in both renderers", async () => {
    const { content } = resolveContent();
    const example = content.examples.find((candidate) => candidate.id === "py-1-01")!;
    const markdown = renderStep(example, { ...example.steps[0], explanation: EXPLANATION });
    const { text } = await renderTui(markdown);
    for (const rendered of [text, renderPlain(markdown)]) {
      for (const prose of PROSE) expect(rendered).toContain(prose);
      expect(rendered).toContain("x = car[0] — Index [0] is first, see __init__.");
    }
  });

  it("names the files a project replay writes, not a title-derived file", () => {
    const { content } = resolveContent();
    const example = content.examples.find((candidate) => candidate.id === "py-10-03")!;
    const markdown = renderStep(example, example.steps.at(-1)!);
    expect(markdown).not.toContain("animate_a_beatability_pathfinder.py");
    expect(markdown).toContain("Running this exercise writes `pathfinder.py`, `level_editor.py`.");
  });

  it("names every file a replay writes or edits, and never a file it does not write (py 9.17, 10.15, java ch12)", () => {
    const { content } = resolveContent();
    const page = (id: string) => renderExample(content.examples.find((candidate) => candidate.id === id)!);
    const written = (id: string) => page(id).split("\n").find((line) => line.startsWith("Running this exercise writes"))!;
    expect(written("py-9-02")).not.toContain("add_a_fox_enemy.py");
    for (const file of ["constants.py", "entities.py", "level.py", "main.py", "assets_gen.py"]) {
      expect(written("py-9-02")).toContain(`\`${file}\``);
      expect(written("py-9-03")).toContain(`\`${file === "assets_gen.py" ? "level.py" : file}\``);
    }
    // py-10-02's code is level_editor.py itself (book run 7, py 8.15).
    expect(written("py-10-02")).toBe("Running this exercise writes it to `level_editor.py`.");
    for (const file of ["level.py", "assets_gen.py", "main.py"]) expect(written("py-10-01")).toContain(`\`${file}\``);
    expect(written("java-12-01")).toContain("`pom.xml`");
    expect(written("java-12-01")).toContain("TransactionRepository.java`");
  });

  it("shows the prompt, and the companion files of a multi-file exercise (py 1.2, java 8.13)", () => {
    const { content } = resolveContent();
    const example = content.examples.find((candidate) => candidate.id === "java-8-01")!;
    const markdown = renderExample(example);
    expect(markdown).toContain("## Prompt");
    expect(markdown).toContain(example.steps[0].prompt.slice(0, 40));
    expect(markdown).toContain("## Code - `java-8/src/main/java/PlaylistApp.java`");
    expect(markdown).toContain("public class PlaylistApp");
    expect(markdown.indexOf("## Prompt")).toBeLessThan(markdown.indexOf("## Code"));
    expect(markdown).toContain("Running this exercise writes `java-8/src/main/java/Song.java`, `java-8/pom.xml`, `java-8/src/main/java/PlaylistApp.java`.");
  });

  it("shows every book file a step writes, and labels earlier code and run helpers (book run 7, A3)", () => {
    const { content } = resolveContent();
    const page = (id: string) => renderExample(content.examples.find((candidate) => candidate.id === id)!);
    // A test printed after its class (java 6.1) is shown in full.
    expect(page("java-6-04")).toContain("## Code - `chapter-6-testing/src/test/java/RestaurantTest.java`\n\n```java\n");
    for (const file of ["BackyardTemperatureSensor", "Thermostat", "ThermostatApp"]) {
      expect(page("java-6-13")).toContain(`## Code - \`chapter-6-testing/src/main/java/${file}.java\``);
    }
    // An earlier exercise's file is named with where it comes from (java 5.1, py 6.1, py 7.1).
    expect(page("java-5-06")).toContain("## Code - `java-5-06/Room.java` (from java-5-04)");
    expect(page("py-6-07")).toContain("## Code - `robot_pets.py` (from py-6-06)");
    expect(page("py-7-04")).toContain("## Code - `py-7-04/pet_talents.py` (from py-7-03)");
    // A run helper is labelled, and its code is not presented as the book's (py 7.1, java 8.22, 9.6).
    const tests = page("py-7-13");
    expect(tests).toContain("## Code - `py-7-13/run_tests.py` (not in the book, used to run it)");
    expect(tests).not.toContain("_class_span");
    const market = page("java-9-04");
    expect(market).toContain("## Code - `java-9/src/main/java/FarmersMarketBookRun.java` (not in the book, used to run it)");
    expect(market).toContain("## Code - `java-9/src/main/java/MarketData.java` (not in the book, used to run it)");
    expect(page("java-8-11")).toContain("## Code - `java-8/src/main/java/EnergyPlaylistDemo.java` (not in the book, used to run it)");
    // A file the prompt asks for is the book's, though it is what runs (java 8.13).
    expect(page("java-8-01")).not.toContain("PlaylistApp.java` (not in the book");
  });

  it("shows every module of a Python project replay, its own file first (py 9.21, 10.19)", () => {
    const { content } = resolveContent();
    const page = (id: string) => renderExample(content.examples.find((candidate) => candidate.id === id)!);
    const duckling = page("py-9-02");
    expect(duckling).toContain("## Code - `main.py`");
    expect(duckling).toContain("class Fox(pygame.sprite.Sprite):");
    for (const file of ["entities.py", "level.py", "constants.py", "assets_gen.py"]) expect(duckling).toContain(`## Code - \`${file}\``);
    expect(page("py-9-03")).toContain("## Code - `assets_gen.py` (from py-9-02)");
    const editor = page("py-10-01");
    expect(editor).toContain("## Code - `level_editor.py`");
    expect(editor).toContain("def save_level_def");
    const written = editor.split("\n").find((line) => line.startsWith("Running this exercise writes"))!;
    expect(written.startsWith("Running this exercise writes `level_editor.py`, ")).toBe(true);
    expect(written).not.toContain("more");
  });

  it("shows every step of a multi-step exercise in Read (java 3.5)", () => {
    const { content } = resolveContent();
    const example = content.examples.find((candidate) => candidate.id === "java-3-05")!;
    const markdown = renderExample(example);
    for (const step of example.steps) {
      expect(markdown).toContain(`## Step ${step.index} of ${step.total}`);
      expect(markdown).toContain(step.response.split("\n")[0]);
    }
    const reply = respond({ messages: [{ role: "user", content: "aifirst show java-3-05" }] }, content, { exercises: {} } as never);
    expect(reply.text).toContain("## Step 1 of 4");
    expect(reply.text).toContain("## Step 4 of 4");
  });

  it("reads accurately in a read-only view: no doubled colon, blank lines kept, nothing claimed to run", async () => {
    const { content } = resolveContent();
    const example = content.examples.find((candidate) => candidate.id === "py-1-01")!;
    const step = {
      ...example.steps[0],
      response: "import random\n\nif random.random() > 0.5:\n    print('heads')\n\nprint('done')",
      explanation: { summary: "Flips a coin.", lines: [{ code: "if random.random() > 0.5:", text: "Half the time." }] },
    };
    const markdown = renderStep(example, step);
    expect(markdown).not.toContain("and running it");
    expect(markdown).toContain("Running this exercise writes it to");
    expect(renderStep(example, step, { running: true })).toContain("and running it.");
    const { text } = await renderTui(markdown);
    for (const rendered of [text, renderPlain(markdown)]) {
      expect(rendered).not.toContain("::");
      expect(rendered).toContain("if random.random() > 0.5: — Half the time.");
      const lines = rendered.split("\n").map((line) => line.replace(/^[\s│]+|[\s│]+$/g, ""));
      const at = lines.indexOf("import random");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe("");
      expect(lines[at + 2]).toBe("if random.random() > 0.5:");
    }
  });

  it("never wraps plain-mode prose inside a short quoted literal or a {…} placeholder (book run 7, py 2.2, java 4.1)", () => {
    const markdown = "Use trim() so a value like \" 25 \" still works, and {lifespan_years} years prints the age today.";
    for (let columns = 30; columns <= 80; columns++) {
      const text = terminalBlocks(markdown, { noAnimation: true, color: false, columns })
        .flatMap((block) => block.fragments.map((fragment) => fragment.text))
        .join("");
      expect(text).toContain('" 25 "');
    }
  });

  it("quotes a code line that contains backticks", () => {
    expect(markdownCodeSpan("say `hi`")).toBe("`` say `hi` ``");
    expect(renderPlain(`- ${markdownCodeSpan("say `hi`")}`)).toContain("say `hi`");
  });

  it("keeps hard line breaks and escapes inside code spans untouched in the TUI", () => {
    const content = "a \\[b\\] `c\\[d`\\\nnext";
    const highlights: SimpleHighlight[] = [[2, 4, "string.escape"], [5, 7, "string.escape"], [13, 15, "string.escape"]];
    const conceals = concealBackslashEscapes(content, highlights).filter((h) => h[2] === "conceal");
    expect(conceals.map((h) => [h[0], h[1]])).toEqual([[2, 3], [5, 6]]);
  });
});
