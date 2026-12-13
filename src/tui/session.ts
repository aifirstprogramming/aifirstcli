import {
  BoxRenderable,
  CliRenderEvents,
  CodeRenderable,
  DiffRenderable,
  InputRenderable,
  InputRenderableEvents,
  LineNumberRenderable,
  MarkdownRenderable,
  ScrollBoxRenderable,
  SelectRenderable,
  SelectRenderableEvents,
  SyntaxStyle,
  TextRenderable,
  createHostClipboard,
  createCliRenderer,
  pathToFiletype,
  type CliRenderer,
  type HostClipboardService,
  type KeyEvent,
  type PasteEvent,
  type Selection,
} from "@opentui/core";
import { setOutputSink } from "../output";
import type { ProcessInput } from "../process";
import { unifiedPatch } from "../textdiff";
import { markdownStreamBlocks, prewrapMarkdown, streamChunks, streamDelayMs } from "./streaming";
import { tuiHighlightClient } from "./highlighting";

export interface TuiChoice {
  key: string;
  label: string;
  description?: string;
  preview?: string;
  badge?: string;
}

export type TuiChoiceResult =
  | { kind: "choice"; key: string }
  | { kind: "input"; value: string };

export function tuiChoiceDetail(choice: TuiChoice | undefined): string {
  if (!choice) return "";
  return [
    choice.badge ? `${choice.badge}\n` : "Option details\n",
    choice.label,
    choice.description ? `\n${choice.description}` : "",
    choice.preview && choice.preview !== choice.description ? `\n\n${choice.preview}` : "",
  ].join("");
}

/**
 * A panel title that fits its border. A title wider than the panel is not drawn
 * at all, so a long question showed an empty title bar; it is cut to fit with
 * an ellipsis instead.
 */
/** How many rows a line takes when word-wrapped to `width` columns. */
export function wrappedRows(line: string, width: number): number {
  const columns = Math.max(10, width);
  let rows = 1;
  let used = 0;
  for (const word of line.split(/\s+/).filter(Boolean)) {
    let length = Array.from(word).length;
    if (used > 0 && used + 1 + length > columns) {
      rows++;
      used = 0;
    }
    while (length > columns) {
      rows++;
      length -= columns;
    }
    used += (used > 0 ? 1 : 0) + length;
  }
  return rows;
}

export function fitPanelTitle(title: string, width: number): string {
  const text = Array.from(stripAnsi(title).replace(/\s+/g, " ").trim());
  const room = Math.max(1, width - 6);
  return ` ${text.length > room ? `${text.slice(0, Math.max(1, room - 1)).join("").trimEnd()}…` : text.join("")} `;
}

/** Characters the Code panel's word wrap may break after (OpenTUI's native wrapper). */
const WRAP_BREAK_AFTER = /[\s.,():;\-[\]{}!?/\\]/;
/** Shown for a backslash the wrap would otherwise end a row on; copying maps it back. */
export const ESCAPE_BACKSLASH = "\u2216";

/** Where OpenTUI's word wrap ends each row of `line` at `width` columns: after the last break character that fits. */
function wrapEnds(line: string, width: number): number[] {
  const ends: number[] = [];
  let start = 0;
  while (line.length - start > width) {
    let end = start + width;
    for (let index = start + width - 1; index > start; index--) {
      if (WRAP_BREAK_AFTER.test(line[index]!)) {
        end = index + 1;
        break;
      }
    }
    ends.push(end);
    start = end;
  }
  return ends;
}

/**
 * The wrapper breaks after a backslash, so `…km/h\nLifespan` wrapped as
 * `…km/h\` / `nLifespan`: the `\n` escape split, and the row ended in what
 * looks like a line continuation (book run 7, py 2.1). A backslash a row would
 * end on, with more code after it, is shown as a look-alike that is no break
 * character, so the row breaks earlier and the escape stays whole.
 */
export function keepEscapesWhole(source: string, width: number): string {
  if (width < 4) return source;
  return source.split("\n").map((line) => {
    if (!line.includes("\\") || line.length <= width) return line;
    let shown = line;
    for (let pass = 0; pass < line.length; pass++) {
      const split = wrapEnds(shown, width).find((end) => shown[end - 1] === "\\" && /\S/.test(shown[end] ?? ""));
      if (split === undefined) break;
      shown = `${shown.slice(0, split - 1)}${ESCAPE_BACKSLASH}${shown.slice(split)}`;
    }
    return shown;
  }).join("\n");
}

/**
 * The Code panel: a bordered listing with line numbers in a gutter of their
 * own. A long line word-wraps inside the code column, so its continuation
 * rows keep the gutter and both borders (the giraffe's line 9, py 2.1; the
 * Glossary line, java 7.4). The numbers used to be part of the text, so a
 * wrapped row started at the left border, mid-word. Sized by the renderer
 * (height "auto") rather than a row count guessed here.
 */
export function codePanel(
  renderer: CliRenderer,
  options: {
    path?: string;
    language: string;
    source: string;
    previewLines?: number;
    /** Said beside the path: "from py-6-06", "not in the book, used to run it". */
    note?: string;
    palette: Record<string, string>;
    syntaxStyle: SyntaxStyle;
    onExpanded?: () => void;
  },
): { panel: BoxRenderable; expand?: () => void } {
  const { palette } = options;
  const previewLines = options.previewLines ?? 40;
  const lines = options.source.replace(/\n+$/, "").split("\n");
  const collapsed = lines.length > previewLines;
  const panel = new BoxRenderable(renderer, {
    width: "100%",
    height: "auto",
    flexShrink: 0,
    border: true,
    borderColor: palette.border,
    title: ` Code${options.path ? ` • ${options.path}` : ""}${options.note ? ` (${options.note})` : ""} `,
    titleColor: palette.accent,
    marginY: 1,
    flexDirection: "column",
  });
  let source = (collapsed ? lines.slice(0, previewLines) : lines).join("\n");
  let width = 0;
  const code = new CodeRenderable(renderer, {
    flexGrow: 1,
    flexShrink: 1,
    height: "auto",
    content: source,
    filetype: options.language,
    syntaxStyle: options.syntaxStyle,
    treeSitterClient: tuiHighlightClient,
    wrapMode: "word",
    fg: palette.text,
    selectionBg: palette.selection,
    selectionFg: palette.selectionText,
  });
  // The column's width is known once laid out, and changes with the window.
  const show = (next: string) => {
    source = next;
    const shown = keepEscapesWhole(source, width);
    if (code.content !== shown) code.content = shown;
  };
  // (TextBufferRenderable's resize emits line-info-change, not onSizeChange.)
  code.on("line-info-change", () => {
    if (code.width === width) return;
    width = code.width;
    show(source);
  });
  const numbered = new LineNumberRenderable(renderer, {
    target: code,
    width: "100%",
    height: "auto",
    flexShrink: 0,
    minWidth: 5,
    paddingRight: 2,
    fg: palette.muted,
  });
  // A fully collapsed panel (previewLines 0) shows only its title and footer.
  if (collapsed && previewLines === 0) numbered.visible = false;
  panel.add(numbered);
  if (!collapsed) return { panel };
  const remaining = lines.length - previewLines;
  const footer = new TextRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    content: previewLines === 0
      ? `${remaining} line${remaining === 1 ? "" : "s"} — click to show`
      : `… ${remaining} more lines — press e or click to expand`,
    fg: palette.accent,
    attributes: 1,
    onMouseDown: (event) => {
      event.preventDefault();
      event.stopPropagation();
      expand();
    },
  });
  const all = lines.join("\n");
  const expand = () => {
    if (source === all) return;
    show(all);
    numbered.visible = true;
    footer.content = `Showing all ${lines.length} lines`;
    footer.fg = palette.muted;
    options.onExpanded?.();
    renderer.requestRender();
  };
  panel.add(footer);
  return { panel, expand };
}

export interface TuiChoiceLayout {
  height: number;
  selectHeight: number;
  detailHeight: number;
}

function wrappedLineCount(value: string, width: number): number {
  return value.split("\n").reduce((count, line) =>
    count + Math.max(1, Math.ceil(Array.from(line).length / Math.max(1, width))), 0);
}

export function tuiChoiceLayout(
  rendererHeight: number,
  rendererWidth: number,
  choices: TuiChoice[],
  inputHint = false,
): TuiChoiceLayout {
  const hasDetails = choices.some((choice) => Boolean(choice.description || choice.preview));
  const availableHeight = Math.max(7, rendererHeight - 5);
  const cap = Math.min(availableHeight, Math.max(7, Math.min(14, Math.floor(rendererHeight * 0.45))));
  const inputHeight = inputHint ? 2 : 0;
  const selectLimit = hasDetails ? Math.max(2, cap - inputHeight - 5) : Math.max(2, cap - inputHeight - 2);
  const selectHeight = Math.min(Math.max(2, choices.length), 6, selectLimit);
  const detailLimit = Math.max(2, cap - inputHeight - selectHeight - 3);
  const detailHeight = hasDetails
    ? Math.min(6, detailLimit, Math.max(2, ...choices.map((choice) => wrappedLineCount(tuiChoiceDetail(choice), rendererWidth - 6))))
    : 0;
  const desired = 2 + inputHeight + selectHeight + (hasDetails ? detailHeight + 1 : 0);
  return { height: Math.min(desired, cap), selectHeight, detailHeight };
}

export interface TuiMarkdownOptions {
  charsPerSecond?: number;
  chunkChars?: number;
  noAnimation?: boolean;
  sleep?: (milliseconds: number) => Promise<unknown>;
}

export function osc52Sequence(value: string): string {
  return `\x1b]52;c;${Buffer.from(value).toString("base64")}\x07`;
}

export function needsDirectOsc52(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(?:tmux|screen)/.test(env.TERM ?? "") || env.TERM_PROGRAM === "tmux" || Boolean(env.TMUX);
}

// An OSC ends at its first BEL or ESC-backslash. Letting it run to a later
// terminator would erase visible text, such as an OSC 8 hyperlink's label.
const ANSI = /\x1b(?:\][\s\S]*?(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~])/g;

export function stripAnsi(value: string): string {
  return value.replace(ANSI, "");
}

function lineCount(value: string): number {
  return Math.max(1, value.split("\n").length);
}

export class LearnTuiSession {
  private renderer!: CliRenderer;
  private root!: BoxRenderable;
  private transcript!: ScrollBoxRenderable;
  private bottom!: BoxRenderable;
  private footer!: TextRenderable;
  private context!: TextRenderable;
  private syntaxStyle!: SyntaxStyle;
  private lastText: TextRenderable | undefined;
  private lastTextValue = "";
  private destroyed = false;
  private palette: Record<string, string> = {};
  private interrupted = false;
  private hostClipboard!: HostClipboardService;
  private footerHint = "";
  private clipboardNotice = 0;
  private postExitMessage = "";
  private interactionActive = false;
  private expandLatest: (() => void) | undefined;
  private transient: TextRenderable | undefined;

  static async create(title = "AI First"): Promise<LearnTuiSession> {
    const session = new LearnTuiSession();
    await session.initialize(title);
    return session;
  }

  private async initialize(title: string): Promise<void> {
    this.renderer = await createCliRenderer({
      exitOnCtrlC: false,
      clearOnShutdown: true,
      screenMode: "alternate-screen",
      useMouse: true,
      enableMouseMovement: true,
      targetFps: 30,
      maxFps: 60,
      backgroundColor: "transparent",
    });
    const mode = await this.renderer.waitForThemeMode(150).catch(() => null);
    const light = mode === "light";
    const colors = light
      ? {
          text: "#202123",
          muted: "#667085",
          accent: "#005f87",
          border: "#aab2bd",
          selected: "#dceefa",
          selectedText: "#003b57",
          panel: "#f3f4f6",
          plan: "#f5f5f5",
          footer: "#eef0f2",
          add: "#d9f2df",
          remove: "#f8dddd",
          selection: "#b8dff3",
          selectionText: "#102a3a",
        }
      : {
          text: "#e5e7eb",
          muted: "#9ca3af",
          accent: "#67d8ef",
          border: "#4b5563",
          selected: "#173b4b",
          selectedText: "#dff8ff",
          panel: "#151a21",
          plan: "#20252c",
          footer: "#11161c",
          add: "#173d25",
          remove: "#4a2023",
          selection: "#28566b",
          selectionText: "#f0fbff",
        };

    this.syntaxStyle = SyntaxStyle.fromStyles({
      default: { fg: colors.text },
      keyword: { fg: "#d977ff", bold: true },
      string: { fg: "#63d297" },
      comment: { fg: colors.muted, italic: true },
      number: { fg: "#57c7ff" },
      function: { fg: "#7db7ff" },
      "function.builtin": { fg: "#67d8ef" },
      type: { fg: "#f1c75b" },
      "type.builtin": { fg: "#f1c75b", bold: true },
      variable: { fg: colors.text },
      "variable.builtin": { fg: "#67d8ef" },
      property: { fg: "#7db7ff" },
      constant: { fg: "#57c7ff" },
      "constant.builtin": { fg: "#57c7ff", bold: true },
      operator: { fg: colors.muted },
      "punctuation.special": { fg: colors.accent },
      tag: { fg: colors.accent, bold: true },
      "tag.punctuation": { fg: colors.muted },
      "maven.coordinate": { fg: "#f1c75b" },
      "maven.property": { fg: "#d977ff", bold: true },
      "markup.heading": { fg: colors.accent, bold: true },
      "markup.bold": { bold: true },
      "markup.italic": { italic: true },
      "markup.link": { fg: colors.accent, underline: true },
      "markup.raw": { fg: "#f1c75b" },
    });

    this.root = new BoxRenderable(this.renderer, {
      id: "aifirst-root",
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: "transparent",
    });
    const header = new BoxRenderable(this.renderer, {
      width: "100%",
      height: 4,
      paddingX: 1,
      border: ["bottom"],
      borderColor: colors.border,
      backgroundColor: colors.panel,
      flexShrink: 0,
    });
    header.add(new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      content: title,
      fg: colors.accent,
      attributes: 1,
    }));
    this.context = new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      content: "",
      fg: colors.text,
    });
    header.add(this.context);
    header.add(new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      content: "↑/↓ navigate • enter select • drag to copy • esc back • ctrl+c exit",
      fg: colors.muted,
    }));

    this.transcript = new ScrollBoxRenderable(this.renderer, {
      id: "aifirst-transcript",
      width: "100%",
      flexGrow: 1,
      flexShrink: 1,
      scrollY: true,
      stickyScroll: true,
      stickyStart: "bottom",
      paddingX: 1,
      viewportCulling: true,
    });
    this.bottom = new BoxRenderable(this.renderer, {
      id: "aifirst-bottom",
      width: "100%",
      height: 1,
      flexShrink: 0,
      backgroundColor: colors.panel,
    });
    this.footer = new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      content: "",
      fg: colors.muted,
      bg: colors.footer,
    });
    this.root.add(header);
    this.root.add(this.transcript);
    this.root.add(this.bottom);
    this.root.add(this.footer);
    this.renderer.root.add(this.root);
    this.renderer.on(CliRenderEvents.RESIZE, () => this.renderer.requestRender());
    this.hostClipboard = createHostClipboard();
    this.renderer.on(CliRenderEvents.SELECTION, this.onSelection);
    this.renderer.keyInput.on("keypress", this.onGlobalKey);
    this.renderer.start();

    this.palette = colors;
  }

  appendText(line: string): void {
    const clean = stripAnsi(line);
    if (this.lastText && this.lastTextValue.length < 8_000) {
      this.lastTextValue += `${this.lastTextValue ? "\n" : ""}${clean}`;
      this.lastText.content = this.lastTextValue;
    } else {
      this.lastTextValue = clean;
      // Auto height counts wrapped rows: a fixed height of one row per line hid
      // the last lines under the next menu whenever a line wrapped.
      this.lastText = new TextRenderable(this.renderer, {
        width: "100%",
        height: "auto",
        flexShrink: 0,
        content: clean,
        fg: this.palette.text,
      });
      this.transcript.add(this.lastText);
    }
    this.renderer.requestRender();
  }

  /** A line in the muted colour, in a block of its own (the ANSI dim code is stripped here). */
  appendMuted(line: string): void {
    const clean = stripAnsi(line);
    this.lastText = undefined;
    this.lastTextValue = "";
    this.transcript.add(new TextRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      content: clean,
      fg: this.palette.muted,
    }));
    this.renderer.requestRender();
  }

  /**
   * A short status block that belongs to the current menu only, such as an
   * empty chapter's header in Browse. The next one replaces it, and
   * clearTransient removes it, so it does not stay above the exercise opened
   * next (book run 7, py 8.12).
   */
  showTransient(text: string): void {
    this.clearTransient();
    this.lastText = undefined;
    this.lastTextValue = "";
    this.transient = new TextRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      content: stripAnsi(text),
      fg: this.palette.text,
    });
    this.transcript.add(this.transient);
    this.renderer.requestRender();
  }

  clearTransient(): void {
    if (!this.transient) return;
    this.transcript.remove(this.transient);
    this.transient.destroyRecursively();
    this.transient = undefined;
    this.renderer.requestRender();
  }

  clearTranscript(): void {
    for (const child of this.transcript.getChildren()) child.destroyRecursively();
    this.lastText = undefined;
    this.lastTextValue = "";
    this.expandLatest = undefined;
    this.transcript.scrollTo(0);
    this.renderer.requestRender();
  }

  async waitForDocumentReturn(): Promise<void> {
    this.clearBottom();
    this.interactionActive = true;
    this.setFooter("↑/↓ or Page Up/Page Down scroll  •  Enter/Esc return to Home");
    this.renderer.requestRender();
    await new Promise<void>((resolve) => {
      const onKey = (key: KeyEvent) => {
        if (key.name === "up" || key.name === "k") {
          key.preventDefault();
          key.stopPropagation();
          this.transcript.scrollBy(-1);
          return;
        }
        if (key.name === "down" || key.name === "j") {
          key.preventDefault();
          key.stopPropagation();
          this.transcript.scrollBy(1);
          return;
        }
        if (key.name === "pageup") {
          key.preventDefault();
          key.stopPropagation();
          this.transcript.scrollBy(-Math.max(1, this.renderer.height - 8));
          return;
        }
        if (key.name === "pagedown") {
          key.preventDefault();
          key.stopPropagation();
          this.transcript.scrollBy(Math.max(1, this.renderer.height - 8));
          return;
        }
        if (key.name !== "escape" && key.name !== "return" && key.name !== "enter" && key.name !== "linefeed") return;
        key.preventDefault();
        key.stopPropagation();
        this.renderer.keyInput.off("keypress", onKey);
        this.interactionActive = false;
        this.clearBottom();
        resolve();
      };
      this.renderer.keyInput.on("keypress", onKey);
    });
  }

  async presentPrompt(prompt: string, options: TuiMarkdownOptions = {}): Promise<"run" | "back" | "exit"> {
    this.lastText = undefined;
    this.lastTextValue = "";
    this.clearBottom();
    this.interactionActive = true;
    let revealPrompt = () => {};
    const panel = new BoxRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      minHeight: 5,
      flexShrink: 0,
      padding: 1,
      marginY: 1,
      border: true,
      borderColor: this.palette.accent,
      backgroundColor: this.palette.panel,
      title: " Exercise Prompt • read only ",
      titleColor: this.palette.accent,
      onMouseDown: (event) => {
        event.preventDefault();
        event.stopPropagation();
        revealPrompt();
      },
    });
    const field = new TextRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      minHeight: 2,
      flexShrink: 0,
      content: "▌",
      fg: this.palette.text,
    });
    panel.add(field);
    this.transcript.add(panel);
    this.renderer.requestRender();

    let cancelled: "back" | "exit" | undefined;
    let skipped = false;
    let releaseSleep: (() => void) | undefined;
    revealPrompt = () => {
      if (cancelled || skipped) return;
      skipped = true;
      field.content = prompt;
      this.renderer.requestRender();
      releaseSleep?.();
    };
    const blockEditing = (key: KeyEvent) => {
      if (key.ctrl && key.name === "c") cancelled = "exit";
      else if (key.name === "escape") cancelled = "back";
      else revealPrompt();
      key.preventDefault();
      key.stopPropagation();
      if (cancelled) releaseSleep?.();
    };
    this.renderer.keyInput.on("keypress", blockEditing);
    this.setFooter("Press any key or click to show the full prompt");
    const sleep = options.sleep ?? Bun.sleep;
    const rate = options.noAnimation ? undefined : (options.charsPerSecond ?? 40);
    let rendered = "";
    try {
      for (const char of Array.from(prompt)) {
        if (cancelled || skipped) break;
        rendered += char;
        field.content = `${rendered}▌`;
        this.renderer.requestRender();
        if (rate) {
          await Promise.race([
            sleep(Math.max(1, Math.round(1000 / rate))),
            new Promise<void>((resolve) => { releaseSleep = resolve; }),
          ]);
          releaseSleep = undefined;
        }
      }
    } finally {
      this.renderer.keyInput.off("keypress", blockEditing);
      releaseSleep?.();
    }
    if (cancelled) {
      this.interactionActive = false;
      this.clearBottom();
      return cancelled;
    }
    field.content = prompt;

    this.bottom.height = 3;
    this.bottom.border = true;
    this.bottom.borderColor = this.palette.accent;
    this.bottom.paddingX = 1;
    const cta = new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      content: "▶  PRESS ENTER TO RUN THIS PROMPT  ◀",
      fg: this.palette.selectedText,
      bg: this.palette.selected,
      attributes: 1,
    });
    this.bottom.add(cta);
    this.setFooter("Enter run prompt  •  Esc back  •  Ctrl+C exit");
    let bright = true;
    const timer = setInterval(() => {
      bright = !bright;
      cta.content = bright ? "▶  PRESS ENTER TO RUN THIS PROMPT  ◀" : "   PRESS ENTER TO RUN THIS PROMPT   ";
      this.renderer.requestRender();
    }, 260);
    this.renderer.requestRender();
    return await new Promise<"run" | "back" | "exit">((resolve) => {
      const onKey = (key: KeyEvent) => {
        let result: "run" | "back" | "exit" | undefined;
        if (key.ctrl && key.name === "c") result = "exit";
        else if (key.name === "escape") result = "back";
        else if (key.name === "return" || key.name === "enter" || key.name === "linefeed") result = "run";
        if (!result) {
          key.preventDefault();
          key.stopPropagation();
          return;
        }
        key.preventDefault();
        key.stopPropagation();
        clearInterval(timer);
        this.renderer.keyInput.off("keypress", onKey);
        this.interactionActive = false;
        if (result === "run") this.followLatest();
        this.clearBottom();
        resolve(result);
      };
      this.renderer.keyInput.on("keypress", onKey);
    });
  }

  appendCode(path: string | undefined, language: string, source: string, previewLines = 40, note?: string): void {
    this.lastText = undefined;
    this.lastTextValue = "";
    const { panel, expand } = codePanel(this.renderer, {
      path,
      language,
      source,
      previewLines,
      note,
      palette: this.palette,
      syntaxStyle: this.syntaxStyle,
      onExpanded: () => {
        if (this.expandLatest === expand) this.expandLatest = undefined;
      },
    });
    // A collapsed panel (an earlier exercise's file, a run helper) opens
    // by click only, so e still opens the book code shown above it.
    if (expand && previewLines > 0) this.expandLatest = expand;
    this.transcript.add(panel);
    this.renderer.requestRender();
  }

  appendToolCard(title: string, detail: string, ok?: boolean): void {
    this.lastText = undefined;
    this.lastTextValue = "";
    // Tool output can carry colour codes (Maven's ESC[0m) that the panel would
    // show as fragments such as " [0m [".
    const lines = stripAnsi(detail).replace(/\r\n?/g, "\n").trim().split("\n");
    const shown = lines.slice(0, 12);
    // A long line wraps; sizing by line count cut off what followed it, such
    // as the "→ answer" under a long planning question (java r3 11.15).
    const rows = shown.reduce((total, line) => total + wrappedRows(line, this.renderer.width - 6), 0);
    const panel = new BoxRenderable(this.renderer, {
      width: "100%",
      height: rows + (lines.length > shown.length ? 3 : 2),
      flexShrink: 0,
      paddingX: 1,
      border: true,
      borderColor: ok === false ? "#ef4444" : ok === true ? "#22c55e" : this.palette.border,
      title: ` ${stripAnsi(title)} `,
      titleColor: ok === false ? "#ef4444" : ok === true ? "#22c55e" : this.palette.accent,
      marginY: 1,
    });
    panel.add(new TextRenderable(this.renderer, {
      width: "100%",
      height: rows + (lines.length > shown.length ? 1 : 0),
      content: `${shown.join("\n")}${lines.length > shown.length ? `\n… ${lines.length - shown.length} more lines` : ""}`,
      fg: this.palette.text,
      wrapMode: "word",
    }));
    this.transcript.add(panel);
    this.renderer.requestRender();
  }

  async appendMarkdown(markdown: string, options: TuiMarkdownOptions = {}): Promise<void> {
    this.lastText = undefined;
    this.lastTextValue = "";
    const isPlan = /^## Proposed plan\b/m.test(markdown);
    // Prose is wrapped at spaces here so the transcript never breaks inside a
    // code token; a plan keeps its own layout inside the plan panel.
    const source = isPlan ? markdown.replace(/^## Proposed plan\s*/m, "") : prewrapMarkdown(markdown, this.renderer.width - 6);
    const rate = options.noAnimation ? undefined : options.charsPerSecond;
    const animate = rate !== undefined && rate > 0;
    const panel = new BoxRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      padding: isPlan ? 1 : 0,
      marginY: 1,
      border: isPlan,
      borderColor: isPlan ? this.palette.accent : "transparent",
      backgroundColor: isPlan ? this.palette.plan : "transparent",
      flexDirection: "column",
      title: isPlan ? " Proposed Plan " : undefined,
      titleColor: isPlan ? this.palette.accent : undefined,
      bottomTitle: isPlan ? " Proposed Plan • review before approving " : undefined,
      bottomTitleAlignment: "right",
    });
    if (isPlan) {
      panel.add(new TextRenderable(this.renderer, {
        width: "100%",
        height: 1,
        flexShrink: 0,
        content: "PROPOSED PLAN",
        fg: this.palette.accent,
        attributes: 1,
      }));
    }
    const content = new MarkdownRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      content: animate ? "" : source,
      syntaxStyle: this.syntaxStyle,
      fg: this.palette.text,
      bg: isPlan ? this.palette.plan : "transparent",
      conceal: true,
      concealCode: true,
      streaming: animate,
      treeSitterClient: tuiHighlightClient,
      internalBlockMode: "top-level",
    });
    panel.add(content);
    this.transcript.add(panel);
    this.renderer.requestRender();
    if (!animate) return;

    const sleep = options.sleep ?? Bun.sleep;
    const chunkChars = options.chunkChars ?? Math.max(1, Math.round(rate / 30));
    let rendered = "";
    const update = () => {
      content.content = rendered;
      this.renderer.requestRender();
    };

    if (isPlan) {
      let revealed = false;
      let releaseWait: (() => void) | undefined;
      const reveal = () => {
        if (revealed) return;
        revealed = true;
        rendered = source;
        update();
        releaseWait?.();
      };
      panel.onMouseDown = (event) => {
        event.preventDefault();
        event.stopPropagation();
        reveal();
      };
      const onKey = (key: KeyEvent) => {
        key.preventDefault();
        key.stopPropagation();
        reveal();
      };
      this.interactionActive = true;
      this.setFooter("Press any key or click to show the full plan");
      this.renderer.keyInput.on("keypress", onKey);
      try {
        plan: for (const block of markdownStreamBlocks(source)) {
          if (block.immediate) {
            rendered += block.raw;
            update();
            continue;
          }
          for (const chunk of streamChunks(block.raw, chunkChars)) {
            if (revealed) break plan;
            rendered += chunk;
            update();
            await Promise.race([
              sleep(streamDelayMs(chunk, rate)),
              new Promise<void>((resolve) => { releaseWait = resolve; }),
            ]);
            releaseWait = undefined;
          }
          if (revealed) break;
        }
      } finally {
        this.renderer.keyInput.off("keypress", onKey);
        releaseWait?.();
        this.interactionActive = false;
        this.setFooter("");
        content.content = source;
        content.streaming = false;
        this.renderer.requestRender();
      }
      return;
    }

    try {
      for (const block of markdownStreamBlocks(source)) {
        if (block.immediate) {
          rendered += block.raw;
          update();
          continue;
        }

        let skipped = false;
        let releaseWait: (() => void) | undefined;
        const onKey = (key: KeyEvent) => {
          const reveal = key.sequence === " " || key.name === "space" || key.name === "return" || key.name === "enter" || key.name === "linefeed";
          if (!reveal) return;
          key.preventDefault();
          key.stopPropagation();
          skipped = true;
          releaseWait?.();
        };
        this.renderer.keyInput.on("keypress", onKey);
        try {
          const chunks = streamChunks(block.raw, chunkChars);
          for (let index = 0; index < chunks.length; index++) {
            const chunk = chunks[index]!;
            rendered += chunk;
            update();
            if (skipped) {
              rendered += chunks.slice(index + 1).join("");
              update();
              break;
            }
            await Promise.race([
              sleep(streamDelayMs(chunk, rate)),
              new Promise<void>((resolve) => { releaseWait = resolve; }),
            ]);
            releaseWait = undefined;
            if (skipped) {
              rendered += chunks.slice(index + 1).join("");
              update();
              break;
            }
          }
        } finally {
          this.renderer.keyInput.off("keypress", onKey);
          releaseWait?.();
        }
      }
    } finally {
      content.content = source;
      content.streaming = false;
      this.renderer.requestRender();
    }
  }

  appendDiff(path: string, oldText: string, newText: string): void {
    this.lastText = undefined;
    this.lastTextValue = "";
    const patch = unifiedPatch(path, oldText, newText);
    const height = Math.min(Math.max(8, lineCount(patch) + 2), Math.max(8, this.renderer.height - 8));
    const panel = new BoxRenderable(this.renderer, {
      width: "100%",
      height,
      flexShrink: 0,
      border: true,
      borderColor: this.palette.border,
      title: ` Edit • ${path} `,
      titleColor: this.palette.accent,
      marginY: 1,
    });
    panel.add(new DiffRenderable(this.renderer, {
      width: "100%",
      height: height - 2,
      diff: patch,
      view: "unified",
      filetype: path.split(/[\\/]/).at(-1)?.toLowerCase() === "pom.xml"
        ? "maven"
        : pathToFiletype(path) ?? path.split(".").at(-1),
      syntaxStyle: this.syntaxStyle,
      treeSitterClient: tuiHighlightClient,
      showLineNumbers: true,
      wrapMode: "word",
      addedBg: this.palette.add,
      removedBg: this.palette.remove,
      addedContentBg: this.palette.add,
      removedContentBg: this.palette.remove,
      addedSignColor: "#22c55e",
      removedSignColor: "#ef4444",
      selectionBg: this.palette.selection,
      selectionFg: this.palette.selectionText,
    }));
    this.transcript.add(panel);
    this.renderer.requestRender();
  }

  async choose(
    question: string,
    choices: TuiChoice[],
    inputHint?: string,
    initialKey?: string,
    options: { rightSelects?: boolean } = {},
  ): Promise<TuiChoiceResult | undefined> {
    this.clearBottom();
    const initialIndex = Math.max(0, initialKey === undefined ? 0 : choices.findIndex((choice) => choice.key === initialKey));
    this.interactionActive = true;
    const hasDetails = choices.some((choice) => Boolean(choice.description || choice.preview));
    const layout = tuiChoiceLayout(this.renderer.height, this.renderer.width, choices, Boolean(inputHint));
    const height = layout.height;
    this.bottom.height = height;
    this.bottom.border = true;
    this.bottom.borderColor = this.palette.border;
    this.bottom.title = fitPanelTitle(question, this.renderer.width);
    // The whole question stays readable when the title had to be cut.
    if (this.bottom.title !== fitPanelTitle(question, Number.POSITIVE_INFINITY)) this.appendText(stripAnsi(question));
    this.bottom.titleColor = this.palette.accent;
    this.bottom.paddingX = 1;
    this.bottom.flexDirection = "column";

    let query = "";
    const cleanInputHint = inputHint ? stripAnsi(inputHint) : "";
    const queryLine = new TextRenderable(this.renderer, {
      width: "100%",
      height: inputHint ? 2 : 1,
      flexShrink: 0,
      content: inputHint ? `${cleanInputHint}\n› ` : "",
      fg: this.palette.muted,
    });
    if (inputHint) this.bottom.add(queryLine);

    const detailText = (index: number): string => stripAnsi(tuiChoiceDetail(choices[index]));
    const detailScroll = hasDetails
      ? new ScrollBoxRenderable(this.renderer, {
          width: "100%",
          height: layout.detailHeight,
          flexShrink: 0,
          scrollY: true,
          viewportCulling: true,
          marginBottom: 1,
        })
      : undefined;
    const detail = hasDetails
      ? new TextRenderable(this.renderer, {
          width: "100%",
          height: "auto",
          flexShrink: 0,
          content: detailText(initialIndex),
          wrapMode: "word",
          fg: this.palette.text,
          selectionBg: this.palette.selection,
          selectionFg: this.palette.selectionText,
        })
      : undefined;
    if (detailScroll && detail) {
      detailScroll.add(detail);
      this.bottom.add(detailScroll);
    }

    const select = new SelectRenderable(this.renderer, {
      width: "100%",
      ...(hasDetails ? { height: layout.selectHeight, flexShrink: 0 } : { flexGrow: 1 }),
      options: choices.map((choice, index) => ({
        name: `${index + 1}. ${choice.badge ? `[${stripAnsi(choice.badge)}] ` : ""}${stripAnsi(choice.label)}`,
        description: "",
        value: choice.key,
      })),
      selectedIndex: initialIndex,
      showDescription: false,
      showSelectionIndicator: true,
      showScrollIndicator: true,
      wrapSelection: true,
      backgroundColor: "transparent",
      focusedBackgroundColor: "transparent",
      textColor: this.palette.text,
      focusedTextColor: this.palette.text,
      selectedBackgroundColor: this.palette.selected,
      selectedTextColor: this.palette.selectedText,
      descriptionColor: this.palette.muted,
      selectedDescriptionColor: this.palette.selectedText,
    });
    this.bottom.add(select);
    this.setFooter(inputHint
      ? "↑/↓ move  number then enter select  type to search/enter  esc back"
      : hasDetails
        ? `↑/↓ move  PgUp/PgDn scroll details  1-9 then enter select${options.rightSelects ? "  → next question" : ""}  esc back`
        : `↑/↓ or j/k move  1-9 then enter select${options.rightSelects ? "  → next question" : ""}  esc back`);
    select.focus();
    this.renderer.requestRender();

    return await new Promise<TuiChoiceResult | undefined>((resolve) => {
      let done = false;
      const finish = (value: TuiChoiceResult | undefined) => {
        if (done) return;
        done = true;
        this.renderer.keyInput.off("keypress", onKey);
        this.renderer.keyInput.off("paste", onPaste);
        select.off(SelectRenderableEvents.ITEM_SELECTED, onSelect);
        select.off(SelectRenderableEvents.SELECTION_CHANGED, onSelectionChanged);
        select.blur();
        this.interactionActive = false;
        if (value) this.followLatest();
        this.clearBottom();
        resolve(value);
      };
      const onSelect = (_index: number, option: { value?: string }) => {
        finish({ kind: "choice", key: option.value ?? choices[select.getSelectedIndex()]!.key });
      };
      const onSelectionChanged = (index: number) => {
        if (detail) detail.content = detailText(index);
        detailScroll?.scrollTo(0);
        this.renderer.requestRender();
      };
      const updateQuery = () => {
        queryLine.content = `${cleanInputHint}\n› ${query}`;
        this.renderer.requestRender();
      };
      const onPaste = (event: PasteEvent) => {
        if (!inputHint) return;
        const pasted = new TextDecoder().decode(event.bytes)
          .replaceAll("\0", "")
          .replace(/\s+/g, " ")
          .trim();
        if (!pasted) return;
        event.preventDefault();
        event.stopPropagation();
        query += `${query && !query.endsWith(" ") ? " " : ""}${pasted}`;
        updateQuery();
      };
      const onKey = (key: KeyEvent) => {
        if (key.defaultPrevented) return;
        if (detailScroll && key.name === "pageup") {
          key.preventDefault();
          key.stopPropagation();
          detailScroll.scrollBy(-0.75, "viewport");
          return;
        }
        if (detailScroll && key.name === "pagedown") {
          key.preventDefault();
          key.stopPropagation();
          detailScroll.scrollBy(0.75, "viewport");
          return;
        }
        if (key.ctrl && key.name === "c") {
          key.preventDefault();
          key.stopPropagation();
          this.interrupted = true;
          finish(undefined);
          return;
        }
        if (key.name === "escape") {
          key.preventDefault();
          key.stopPropagation();
          finish(undefined);
          return;
        }
        // The book says to reach the next set of planning questions with the
        // right arrow (Claude Code's tabs); here Right takes the highlighted
        // answer and the next question follows (py 9.18).
        if (options.rightSelects && (key.name === "right" || key.sequence === "\u001b[C" || key.sequence === "\u001bOC") && !query) {
          key.preventDefault();
          key.stopPropagation();
          finish({ kind: "choice", key: choices[select.getSelectedIndex()]!.key });
          return;
        }
        // A digit moves to that choice and Enter takes it, in every menu: a
        // digit that chose at once in plain menus, but not in menus with a
        // text field, let "2" then Enter act twice (java r3 1.9).
        if (!inputHint && /^[1-9]$/.test(key.sequence) && !query) {
          const index = Number(key.sequence) - 1;
          if (choices[index]) {
            key.preventDefault();
            key.stopPropagation();
            select.setSelectedIndex(index);
            this.renderer.requestRender();
          }
          return;
        }
        if (!inputHint) return;
        if (key.name === "backspace") {
          query = query.slice(0, -1);
        } else if ((key.name === "return" || key.name === "enter" || key.name === "linefeed") && query.trim()) {
          key.preventDefault();
          key.stopPropagation();
          const trimmed = query.trim();
          const menuIndex = /^\d+$/.test(trimmed) ? Number(trimmed) - 1 : -1;
          if (menuIndex >= 0 && choices[menuIndex]) finish({ kind: "choice", key: choices[menuIndex].key });
          else finish({ kind: "input", value: trimmed });
          return;
        } else if (!key.ctrl && !key.meta && key.sequence.length === 1 && key.sequence >= " ") {
          key.preventDefault();
          key.stopPropagation();
          query += key.sequence;
        } else {
          return;
        }
        // A typed number highlights its choice, as a digit does in plain menus.
        const typedIndex = /^\d+$/.test(query.trim()) ? Number(query.trim()) - 1 : -1;
        if (choices[typedIndex]) select.setSelectedIndex(typedIndex);
        updateQuery();
      };
      select.on(SelectRenderableEvents.ITEM_SELECTED, onSelect);
      select.on(SelectRenderableEvents.SELECTION_CHANGED, onSelectionChanged);
      this.renderer.keyInput.on("keypress", onKey);
      this.renderer.keyInput.on("paste", onPaste);
    });
  }

  async suspendDuring<T>(operation: () => Promise<T>): Promise<T> {
    this.renderer.suspend();
    try {
      return await operation();
    } finally {
      this.renderer.resume();
      this.renderer.requestRender();
    }
  }

  /**
   * Run a background command with a spinner. `detail` adds a second status line
   * telling the reader what the command needs from them, such as closing a
   * program window it opens before it can finish.
   */
  async withTaskRunning<T>(
    title: string,
    operation: (signal: AbortSignal) => Promise<T>,
    options: { detail?: string } = {},
  ): Promise<T> {
    this.clearBottom();
    this.interactionActive = true;
    const controller = new AbortController();
    this.bottom.height = 4;
    this.bottom.border = true;
    this.bottom.borderColor = this.palette.border;
    this.bottom.title = fitPanelTitle(title, this.renderer.width);
    this.bottom.titleColor = this.palette.accent;
    this.bottom.paddingX = 1;
    const frames = ["◐", "◓", "◑", "◒"];
    let frame = 0;
    const working = (spinner: string) =>
      options.detail ? `${spinner} Working...\n  ${options.detail}` : `${spinner} Working...`;
    const status = new TextRenderable(this.renderer, {
      width: "100%",
      height: options.detail ? 2 : 1,
      content: working(frames[0]),
      fg: this.palette.text,
    });
    this.bottom.add(status);
    // The detail line already explains the wait, so the footer stays short
    // enough to fit an 80-column terminal.
    this.setFooter(options.detail
      ? "Esc / Ctrl+C stops this command"
      : "The TUI will remain responsive  •  Esc / Ctrl+C stops this command");
    const onKey = (key: KeyEvent) => {
      const cancel = key.name === "escape" || (key.ctrl && key.name === "c");
      if (!cancel || controller.signal.aborted) return;
      key.preventDefault();
      key.stopPropagation();
      controller.abort();
      status.content = "◌ Stopping...";
      this.renderer.requestRender();
    };
    this.renderer.keyInput.on("keypress", onKey);
    const timer = setInterval(() => {
      if (controller.signal.aborted) return;
      frame = (frame + 1) % frames.length;
      status.content = working(frames[frame]);
      this.renderer.requestRender();
    }, 120);
    this.renderer.requestRender();
    try {
      return await operation(controller.signal);
    } finally {
      clearInterval(timer);
      this.renderer.keyInput.off("keypress", onKey);
      this.interactionActive = false;
      this.clearBottom();
    }
  }

  async withProgramRunning<T>(title: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.clearBottom();
    this.interactionActive = true;
    this.followLatest();
    this.bottom.height = 4;
    this.bottom.border = true;
    this.bottom.borderColor = this.palette.accent;
    this.bottom.title = fitPanelTitle(title, this.renderer.width);
    this.bottom.titleColor = this.palette.accent;
    this.bottom.paddingX = 1;
    this.bottom.flexDirection = "column";
    const frames = ["◐", "◓", "◑", "◒"];
    let frame = 0;
    const status = new TextRenderable(this.renderer, {
      width: "100%",
      height: 2,
      content: `${frames[0]} Program running in another window\n  Close that window or press Esc there to return to Learn.`,
      fg: this.palette.text,
    });
    this.bottom.add(status);
    this.setFooter("Close the program window, or press Esc / Ctrl+C here to stop it");
    const controller = new AbortController();
    const onKey = (key: KeyEvent) => {
      const cancel = key.name === "escape" || (key.ctrl && key.name === "c");
      if (!cancel || controller.signal.aborted) return;
      key.preventDefault();
      key.stopPropagation();
      controller.abort();
      status.content = "◌ Stopping the program…";
      this.setFooter("Waiting for the program process to exit");
      this.renderer.requestRender();
    };
    this.renderer.keyInput.on("keypress", onKey);
    const timer = setInterval(() => {
      if (controller.signal.aborted) return;
      frame = (frame + 1) % frames.length;
      status.content = `${frames[frame]} Program running in another window\n  Close that window or press Esc there to return to Learn.`;
      this.renderer.requestRender();
    }, 120);
    this.renderer.requestRender();
    try {
      return await operation(controller.signal);
    } finally {
      clearInterval(timer);
      this.renderer.keyInput.off("keypress", onKey);
      this.interactionActive = false;
      this.clearBottom();
    }
  }

  async withTerminalProgram<T>(
    title: string,
    interactive: boolean,
    operation: (context: {
      signal: AbortSignal;
      onStdout: (chunk: string) => void;
      onStderr: (chunk: string) => void;
      onInputReady: (input: ProcessInput) => void;
    }) => Promise<T>,
  ): Promise<T> {
    this.clearBottom();
    this.interactionActive = true;
    this.followLatest();

    const outputPanel = new BoxRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      border: true,
      borderColor: this.palette.border,
      title: " Program output ",
      titleColor: this.palette.accent,
      marginY: 1,
      paddingX: 1,
    });
    const output = new TextRenderable(this.renderer, {
      width: "100%",
      height: "auto",
      flexShrink: 0,
      content: "Waiting for output...",
      fg: this.palette.muted,
      wrapMode: "word",
    });
    outputPanel.add(output);
    this.transcript.add(outputPanel);

    this.bottom.height = interactive ? 5 : 4;
    this.bottom.border = true;
    this.bottom.borderColor = this.palette.accent;
    this.bottom.title = fitPanelTitle(title, this.renderer.width);
    this.bottom.titleColor = this.palette.accent;
    this.bottom.paddingX = 1;
    this.bottom.flexDirection = "column";
    const frames = ["◐", "◓", "◑", "◒"];
    let frame = 0;
    const status = new TextRenderable(this.renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      content: `${frames[0]} Program running`,
      fg: this.palette.text,
    });
    this.bottom.add(status);

    let inputSink: ProcessInput | undefined;
    const pendingInput: string[] = [];
    let displayed = "";
    // The program's last newline ends its last line; it is not an empty row (java r3 1.7).
    const visible = () => stripAnsi(displayed).replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n$/, "");
    const renderOutput = () => {
      const clean = visible();
      output.content = clean || "Waiting for output...";
      output.fg = clean ? this.palette.text : this.palette.muted;
      this.renderer.requestRender();
    };
    const appendOutput = (chunk: string) => {
      if (!chunk) return;
      displayed += chunk;
      renderOutput();
    };
    const attachInput = (sink: ProcessInput) => {
      inputSink = sink;
      for (const value of pendingInput.splice(0)) sink.write(value);
    };

    let input: InputRenderable | undefined;
    const submitInput = (value: string) => {
      input!.value = "";
      const line = `${value}\n`;
      displayed += line;
      renderOutput();
      if (inputSink) inputSink.write(line);
      else pendingInput.push(line);
    };
    if (interactive) {
      input = new InputRenderable(this.renderer, {
        width: "100%",
        value: "",
        placeholder: "Type a response and press Enter",
        textColor: this.palette.text,
        focusedTextColor: this.palette.selectedText,
        backgroundColor: this.palette.panel,
        focusedBackgroundColor: this.palette.selected,
      });
      input.on(InputRenderableEvents.ENTER, submitInput);
    }
    if (input) {
      this.bottom.add(input);
      input.focus();
      this.setFooter("Type a response and press Enter  •  Ctrl+D sends EOF  •  Esc / Ctrl+C stops");
    } else {
      this.setFooter("Program output will appear above  •  Esc / Ctrl+C stops");
    }

    const controller = new AbortController();
    const onKey = (key: KeyEvent) => {
      if (interactive && !key.defaultPrevented && (
        key.name === "return" || key.name === "enter" || key.name === "linefeed"
      )) {
        key.preventDefault();
        key.stopPropagation();
        input?.submit();
        return;
      }
      if (interactive && key.ctrl && key.name === "d") {
        key.preventDefault();
        key.stopPropagation();
        inputSink?.end();
        input?.blur();
        status.content = "◌ Input closed; waiting for the program to finish";
        this.renderer.requestRender();
        return;
      }
      const cancel = key.name === "escape" || (key.ctrl && key.name === "c");
      if (!cancel || controller.signal.aborted) return;
      key.preventDefault();
      key.stopPropagation();
      controller.abort();
      status.content = "◌ Stopping the program...";
      this.setFooter("Waiting for the program process to exit");
      this.renderer.requestRender();
    };
    this.renderer.keyInput.on("keypress", onKey);
    const timer = setInterval(() => {
      if (controller.signal.aborted) return;
      frame = (frame + 1) % frames.length;
      status.content = `${frames[frame]} Program running`;
      this.renderer.requestRender();
    }, 120);
    this.renderer.requestRender();
    try {
      return await operation({
        signal: controller.signal,
        onStdout: appendOutput,
        onStderr: appendOutput,
        onInputReady: attachInput,
      });
    } finally {
      clearInterval(timer);
      this.renderer.keyInput.off("keypress", onKey);
      input?.off(InputRenderableEvents.ENTER, submitInput);
      input?.blur();
      inputSink?.end();
      // A program the learner stopped did not complete: "Program stopped by
      // the learner" follows, and "completed" above it contradicted it (java 9.3).
      if (!visible() && !controller.signal.aborted) {
        displayed = "Program completed with no console output.";
        renderOutput();
      }
      // Stopped before it printed anything: the box would keep saying
      // "Waiting for output..." above "Program stopped by the learner"
      // (book run 7, java 7.3), so it goes. Judged by what the box shows:
      // a stopped Maven prints only an ANSI reset (ESC[0m) on its way out,
      // which kept the box (book run 7 recheck, java 7.3).
      if (!visible().trim() && controller.signal.aborted) {
        this.transcript.remove(outputPanel);
        outputPanel.destroyRecursively();
      }
      // Give the final output chunk one frame before the next learner screen is built.
      await Bun.sleep(40);
      this.interactionActive = false;
      this.clearBottom();
    }
  }

  consumeInterrupt(): boolean {
    const interrupted = this.interrupted;
    this.interrupted = false;
    return interrupted;
  }

  setContext(content: string): void {
    this.context.content = stripAnsi(content);
    this.renderer.requestRender();
  }

  setPostExitMessage(content: string): void {
    this.postExitMessage = stripAnsi(content);
  }

  getPostExitMessage(): string {
    return this.postExitMessage;
  }

  private onSelection = (selection: Selection): void => {
    void this.copySelection(selection);
  };

  private onGlobalKey = (key: KeyEvent): void => {
    if (!this.interactionActive && !this.renderer.getSelection() && key.sequence.toLowerCase() === "e" && this.expandLatest) {
      key.preventDefault();
      key.stopPropagation();
      this.expandLatest();
      return;
    }
    const selection = this.renderer.getSelection();
    if (!selection) return;
    const copy = key.name === "c" && ((key.ctrl && key.shift) || key.ctrl || key.super === true);
    if (!copy) return;
    key.preventDefault();
    key.stopPropagation();
    void this.copySelection(selection);
  };

  private async copySelection(selection: Selection): Promise<void> {
    // A Code panel shows some backslashes as a look-alike (see keepEscapesWhole); copied code gets them back.
    const value = selection.getSelectedText().replaceAll(ESCAPE_BACKSLASH, "\\");
    if (!value) return;
    await this.copyText(value);
  }

  async copyText(value: string): Promise<boolean> {
    let terminal: boolean;
    if (needsDirectOsc52()) {
      process.stdout.write(osc52Sequence(value));
      terminal = true;
    } else {
      terminal = this.renderer.copyToClipboardOSC52(value);
    }
    const host = await this.hostClipboard.writeText(value).catch(() => ({ status: "failed" as const }));
    const copied = terminal || host.status === "written";
    this.showClipboardNotice(copied ? `Copied ${value.length} characters` : "Selection ready; clipboard unavailable");
    return copied;
  }

  private setFooter(content: string): void {
    this.footerHint = content;
    this.footer.content = content;
  }

  private followLatest(): void {
    const scroll = () => {
      if (this.destroyed) return;
      this.transcript.scrollTo(this.transcript.scrollHeight);
      this.renderer.requestRender();
    };
    scroll();
    setTimeout(scroll, 0);
  }

  private showClipboardNotice(content: string): void {
    const notice = ++this.clipboardNotice;
    this.footer.content = content;
    this.renderer.requestRender();
    setTimeout(() => {
      if (notice !== this.clipboardNotice || this.destroyed) return;
      this.footer.content = this.footerHint;
      this.renderer.requestRender();
    }, 1_500);
  }

  private clearBottom(): void {
    for (const child of this.bottom.getChildren()) child.destroyRecursively();
    this.bottom.height = 1;
    this.bottom.border = false;
    // A panel's title outlived it, so the next question showed the last one's.
    this.bottom.title = undefined;
    this.bottom.paddingX = 0;
    this.setFooter("");
    this.renderer.requestRender();
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.renderer.off(CliRenderEvents.SELECTION, this.onSelection);
    this.renderer.keyInput.off("keypress", this.onGlobalKey);
    await this.hostClipboard.dispose();
    this.renderer.destroy();
    this.syntaxStyle.destroy();
  }
}

let activeSession: LearnTuiSession | undefined;

export class TuiStartupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TuiStartupError";
  }
}

export function currentTuiSession(): LearnTuiSession | undefined {
  return activeSession;
}

export async function withTuiSession<T>(operation: () => Promise<T>, title?: string): Promise<T> {
  if (activeSession) return operation();
  let session: LearnTuiSession;
  try {
    session = await LearnTuiSession.create(title);
  } catch (error) {
    throw new TuiStartupError((error as Error).message, { cause: error });
  }
  activeSession = session;
  setOutputSink((line, style) => (style === "muted" ? session.appendMuted(line) : session.appendText(line)));
  let result: T;
  try {
    result = await operation();
  } finally {
    setOutputSink(undefined);
    activeSession = undefined;
    await session.destroy();
  }
  const postExitMessage = session.getPostExitMessage();
  if (postExitMessage) process.stdout.write(`\n${postExitMessage}\n`);
  return result;
}
