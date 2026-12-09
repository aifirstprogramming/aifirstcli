/**
 * Interactive confirmation.
 *
 * Deliberately refuses to prompt when stdin isn't a TTY. A learner running this
 * from a script, a CI job, or a piped installer would otherwise hang forever on a
 * question nobody can see — better to fail with an instruction to pass `--yes`.
 */

import { createInterface } from "node:readline/promises";
import { CliError, bold, dim, out } from "./output";
import { currentTuiSession } from "./tui/session";

let promptInterrupted = false;

export function consumePromptInterrupt(): boolean {
  const interrupted = promptInterrupted;
  promptInterrupted = false;
  return interrupted;
}

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function pauseForEnter(message = "Press Enter to continue"): Promise<void> {
  const tui = currentTuiSession();
  if (tui) {
    await tui.waitForDocumentReturn();
    return;
  }
  if (!isInteractive()) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(`  ${dim(message)} `);
  } catch (error) {
    if ((error as Error).name !== "AbortError") throw error;
    promptInterrupted = true;
  } finally {
    rl.close();
  }
}

export async function confirm(question: string, hint: string): Promise<boolean> {
  const tui = currentTuiSession();
  if (tui) {
    const picked = await tui.choose(question, [
      { key: "yes", label: "Yes" },
      { key: "no", label: "No" },
    ]);
    if (!picked && tui.consumeInterrupt()) promptInterrupted = true;
    return picked?.kind === "choice" && picked.key === "yes";
  }
  if (!isInteractive()) {
    throw new CliError(
      "Cannot ask for confirmation: this isn't an interactive terminal",
      "confirmation_required",
      hint,
    );
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`  ${bold(question)} [Y/n] `)).trim().toLowerCase();
    return answer === "" || answer === "y" || answer === "yes";
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      promptInterrupted = true;
      return false;
    }
    throw error;
  } finally {
    rl.close();
  }
}

export interface Choice {
  /** Short value a learner can also type, e.g. "py". */
  key: string;
  label: string;
  description?: string;
  preview?: string;
  badge?: string;
}

export type ChoiceOrInput =
  | { kind: "choice"; key: string }
  | { kind: "input"; value: string };

function wrapped(value: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      if (line && line.length + word.length + 1 > width) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * Numbered single-choice picker. Accepts the number or the key.
 *
 * Returns undefined on an empty answer so callers can treat "just pressed enter"
 * as "ask me later" rather than forcing a guess.
 */
export async function choose(
  question: string,
  choices: Choice[],
  /** The choice the cursor starts on in the TUI, such as the book's default answer. */
  initialKey?: string,
  /** In the TUI, Right takes the highlighted choice and moves on, as for a planning question (py 9.18). */
  options: { rightSelects?: boolean } = {},
): Promise<string | undefined> {
  const tui = currentTuiSession();
  if (tui) {
    const picked = await tui.choose(question, choices, undefined, initialKey, options);
    if (!picked && tui.consumeInterrupt()) promptInterrupted = true;
    return picked?.kind === "choice" ? picked.key : undefined;
  }
  if (!isInteractive()) return undefined;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      out();
      out(`  ${bold(question)}`);
      const textWidth = Math.max(24, (process.stdout.columns ?? 80) - 9);
      for (const [i, c] of choices.entries()) {
        const label = `${c.badge ? `[${c.badge}] ` : ""}${c.label}`;
        const labelLines = wrapped(label, textWidth);
        out(`    ${bold(String(i + 1))}) ${labelLines[0] ?? ""}`);
        for (const line of labelLines.slice(1)) out(`       ${line}`);
        if (c.description) for (const line of wrapped(c.description, textWidth)) out(`       ${dim(line)}`);
        if (c.preview && c.preview !== c.description) {
          for (const line of wrapped(c.preview, textWidth)) out(`       ${dim(line)}`);
        }
      }
      out();
      const answer = (await rl.question("  > ")).trim().toLowerCase();
      if (answer === "") return undefined;

      const byNumber = /^\d+$/.test(answer) ? Number(answer) : Number.NaN;
      if (!Number.isNaN(byNumber) && byNumber >= 1 && byNumber <= choices.length) {
        return choices[byNumber - 1].key;
      }
      const byKey = choices.find((c) => c.key.toLowerCase() === answer);
      if (byKey) return byKey.key;

      out(dim(`  Enter 1-${choices.length}, or press enter to decide later.`));
    }
    return undefined;
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      promptInterrupted = true;
      return undefined;
    }
    throw error;
  } finally {
    rl.close();
  }
}

/** Numbered picker that also accepts free-form text for exercise lookup. */
export async function chooseOrInput(
  question: string,
  choices: Choice[],
  inputHint: string,
  /** The choice the cursor starts on, such as the chapter the reader just opened. */
  initialKey?: string,
): Promise<ChoiceOrInput | undefined> {
  const tui = currentTuiSession();
  if (tui) {
    const picked = await tui.choose(question, choices, inputHint, initialKey);
    if (!picked && tui.consumeInterrupt()) promptInterrupted = true;
    return picked;
  }
  if (!isInteractive()) return undefined;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    out();
    out(`  ${bold(question)}`);
    for (const [i, c] of choices.entries()) {
      out(`    ${bold(String(i + 1))}) ${c.label}`);
    }
    out();
    out(dim(`  ${inputHint}`));
    const raw = (await rl.question("  > ")).trim();
    if (raw === "") return undefined;

    if (/^\d+$/.test(raw)) {
      const byNumber = Number(raw);
      if (byNumber >= 1 && byNumber <= choices.length) {
        return { kind: "choice", key: choices[byNumber - 1].key };
      }
    }
    const byKey = choices.find((choice) => choice.key.toLowerCase() === raw.toLowerCase());
    if (byKey) return { kind: "choice", key: byKey.key };
    return { kind: "input", value: raw };
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      promptInterrupted = true;
      return undefined;
    }
    throw error;
  } finally {
    rl.close();
  }
}
