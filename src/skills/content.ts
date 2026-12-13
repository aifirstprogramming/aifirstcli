/**
 * The authored skill text, rendered into each agent's native layout.
 *
 * Kept as template literals in TypeScript rather than loose .md files so it is
 * unconditionally bundled into the compiled binary — `aifirst init` must work on
 * a machine with no network and no files beside the executable.
 *
 * This text is the entire determinism mechanism. An agent that paraphrases the
 * response, reformats it, or writes its own version defeats the point of the
 * book, so the instruction to reproduce output verbatim is stated first, stated
 * plainly, and repeated in the gotchas.
 */

import { INSTALL_HOST, VERSION } from "../version";

export const SKILL_NAME = "aifirst";

const DESCRIPTION =
  "Serves the exact code examples printed in the AI First book series (Python and Java) via the `aifirst` CLI, " +
  "and records a learner's progress. Use when the user asks for a book example or exercise, pastes a prompt from " +
  "an AI First book, asks what exercise comes next, asks about their progress through the book, or asks to mark an " +
  "exercise complete. Skip for general Python or Java questions unrelated to the books.";

/**
 * Where the skill's CLI comes from.
 *
 * - `local`: written by `aifirst init` on this machine, so it can call the CLI by
 *   an exact command (Claude's launcher script) and give the installer URLs.
 * - `package`: a text-only plugin package for a marketplace or directory. It can
 *   carry no launcher, so it calls `aifirst` on PATH and falls back to the npm
 *   package pinned at exactly `version`. `replayHook` says whether the package
 *   also ships the replay prompt hook; directory packages may not.
 */
export type SkillRuntime =
  | { kind: "local"; cliCommand?: string }
  | { kind: "package"; version: string; replayHook: boolean };

function asRuntime(runtime: string | SkillRuntime): SkillRuntime {
  return typeof runtime === "string" ? { kind: "local", cliCommand: runtime } : runtime;
}

/** The pinned npm form a package falls back to. */
export function npxCommand(version: string): string {
  return `npx -y aifirst@${version}`;
}

function runningSection(version: string): string {
  return `## Running the CLI

This skill drives the \`aifirst\` command-line tool. Once per session, before the
first command, check that the installed CLI is new enough:

\`\`\`bash
aifirst compat ${version}
\`\`\`

If that succeeds, run every command below exactly as written. If \`aifirst\` is
not found, or the check fails, run the same commands through npm instead by
replacing \`aifirst\` with \`${npxCommand(version)}\`, for example
\`${npxCommand(version)} next --format json\`. If neither works, see the last
gotcha below.

`;
}

const LOCAL_INSTALL_GOTCHA = `- If \`aifirst\` is missing, use the installer for the environment where Claude
  Code is running rather than reconstructing examples from memory:
  - Native Windows, including Claude Code using Git Bash: ask the learner to run
    \`irm ${INSTALL_HOST}/install.ps1 | iex\` in PowerShell. Do not run
    \`install.sh\` from Git Bash.
  - macOS, Linux, or WSL: \`curl -fsSL ${INSTALL_HOST}/install.sh | bash\`.
  After installation, fully restart Claude Code and its terminal or editor host
  so ordinary shell commands also inherit the updated PATH.
`;

/**
 * Directory reviewers hold a packaged skill that carries URLs, environment
 * variables or install commands for things the package does not declare, so the
 * package form says it in words and leaves the commands to the README.
 */
const PACKAGE_INSTALL_GOTCHA = `- If neither \`aifirst\` nor \`npx\` works, do not reconstruct examples from
  memory. Tell the learner that this plugin needs the AI First CLI, and that the
  plugin's README gives the one-line installer for their system, with npm as the
  alternative when Node.js is installed. After installing, they should fully
  restart their agent and its terminal or editor host so it finds the new
  command.
`;

/** Body shared by every target, without frontmatter. */
function body(runtimeArg: string | SkillRuntime = "aifirst"): string {
  const runtime = asRuntime(runtimeArg);
  const cliCommand = runtime.kind === "local" ? (runtime.cliCommand ?? "aifirst") : "aifirst";
  const pkg = runtime.kind === "package" ? runtime : undefined;
  const replay = !pkg || pkg.replayHook;
  return `# AI First book companion

The AI First books print a prompt and the exact code that prompt produces. Readers
work through them by typing the prompt into an AI assistant and comparing what they
get against the page.

Your job is to hand back **the book's canonical answer**, not your own attempt at
the exercise.

## Two rules

**1. Do not write the code yourself.** Fetch it from the \`aifirst\` CLI and
reproduce it **verbatim** — same characters, same spacing, same names, same order.

**2. Do not mark anything done yourself.** \`aifirst run\` writes the file, runs the
program, and records the exercise only if it actually ran. That is what "done"
means here. Never call \`aifirst done\` on your own initiative.

${pkg ? runningSection(pkg.version) : ""}## Exercise workspace

All AI First files belong in the same per-book workspace used by the built-in
learner: \`~/aifirst/py\` or \`~/aifirst/java\` by default. Before any Write,
Edit, Read, Bash, or captured replay operation, resolve the authoritative path:

\`\`\`bash
${cliCommand} workspace <exercise-id-or-book-tag> --format json
\`\`\`

Use the returned \`path\` as the root for every relative replay path and as the
working directory for replay commands. Ordinary \`${cliCommand} run\`, \`apply\`,
\`next --run\`, and default \`diff\` already use this workspace. An explicit
learner-supplied \`--into\` still wins.

## The main flow

\`\`\`bash
${cliCommand} run py-2-06 --format json
\`\`\`

One command: it writes the book's code to a sensibly named file, executes it, and
records the exercise on success. Present the code first, then the exercise's stored
\`Explanation:\`, then the program's real output. Report completion only after the
output, and only when \`recorded\` is true or it was already recorded.

If JSON reports \`missing_dependencies\`, show the learner the missing package or
system-tool names and ask whether to install them. Only after they agree, repeat the same
\`${cliCommand} run\` command with \`--yes\`. Never add \`--yes\` preemptively: package
installation must remain the learner's choice. A declined or failed install
leaves the exercise files unchanged.

To show code without running it, use \`${cliCommand} show <id> --format json\`. It returns
a \`steps\` array; each step has a \`prompt\` and a \`response\`, and \`response\` is
the code from the book. Emit it exactly as given.

## Which book?

Readers own one book of a growing series. Before the first exercise, run
\`${cliCommand} next --format json\`. If it returns \`"needsBookChoice": true\`, **ask the
learner which book they are reading** and record it:

\`\`\`bash
${cliCommand} book py      # or: ${cliCommand} book java
\`\`\`

Never guess, and never hand them an exercise from a book they may not own.

## Commands

| Command | Use |
| --- | --- |
| \`${cliCommand} next --format json\` | Their next unfinished exercise, within their book: prompt and code only. Writes, runs and records nothing. |
| \`${cliCommand} next --run --format json\` | Write, run and record that next exercise, once the learner is ready. |
| \`${cliCommand} run <id> --format json\` | Write it, run it, record it. The main one. |
| \`${cliCommand} dependencies <id> --format json\` | List required packages and whether they are available. |
| \`${cliCommand} show <id> --format json\` | Canonical prompt(s) and response(s); records nothing. |
| \`${cliCommand} search "<prompt>" --format json\` | Find the exercise matching prompt text. |
| \`${cliCommand} list [py\|java] --format json\` | Browse books, chapters, exercises. |
| \`${cliCommand} apply <id> --into <file>\` | Write the code without running it. |
| \`${cliCommand} diff <id> [file] --format json\` | Does their file match the book? |
| \`${cliCommand} at [<id>]\` | Show or move where they are in the book. |
| \`${cliCommand} progress --format json\` | Their ledger so far. |
| \`${cliCommand} book <tag>\` | Set or switch which book they are reading. |
| \`${cliCommand} workspace [<id>\|<tag>] --format json\` | Resolve the shared per-book file workspace. |

Exercise ids look like \`py-2-06\` or \`java-3-05\`; \`py-2-06.2\` addresses step 2 of
a multi-step exercise.

## Workflows

${replay ? `**A captured Claude Code replay**

The prompt hook may attach an AI First replay before you answer. When it says the
prompt is an exact replay, use its captured commentary verbatim and do not invent
an alternative response or run a second \`aifirst run\`. The hook has already
applied the recorded files and commands in normal skill mode unless it reports an
interactive planning workflow. In learn mode, the local responder applies them
only after any required planning and approval.

When the hook reports a possible fuzzy match, ask the learner whether they meant
that replay. Never execute a fuzzy match without confirmation.

When the hook reports an interactive planning workflow:

1. Enter Claude Code native plan mode before implementation. If native plan mode
   is unavailable, emulate it and do not use Write, Edit or Bash until the learner
   approves the plan.
2. Follow \`questionSteps\` exactly. Ask each \`group\` in one AskUserQuestion
   call, but ask every ungrouped \`question\` separately and only after its
   \`when\` conditions are satisfied. Preserve source option labels,
   descriptions, previews, and ordering verbatim. If \`bookDefault\` is present,
   add a separate fixed **Use book default** choice whose description and preview
   show its exact text; never rewrite that value.
3. If every answer matches \`canonicalAnswers\`, present \`canonicalPlan\` verbatim.
   All replay paths are relative to the directory returned by \`${cliCommand}
   workspace\`; never mention or recreate a captured absolute path. After
   approval, execute \`canonicalReplay\` there in order and verify every result.
4. If any answer differs, explain the difference, create a tailored plan, obtain
   approval, and implement and test that adaptive variant. Do not apply canonical
   operations as though they represented the learner's choices.
5. Record a verified adaptive variant with
   \`${cliCommand} done <id> --via agent --agent claude --variant-json '<json>' --format json\`,
   using only the stable question and option ids supplied by the hook. Never put
   free-form learner text in the progress log.

` : ""}**They ask to work in a particular chapter** ("let's do chapter 7")
\`${cliCommand} at <first id in that chapter>\`, then \`${cliCommand} next\`. The bookmark
stays there, so asking what is next later continues in that chapter rather than
jumping back.

**They ask what is next** ("where was I", "what should I do now", "show me the next example")
\`${cliCommand} next --format json\`. It only shows the exercise: nothing is written,
run or recorded. Show the prompt and let them try it themselves before revealing
the book's answer (the \`response\`). Only when they are ready to run it, run
\`${cliCommand} run <stepId> --format json\` (the \`run\` field names the command), or
\`${cliCommand} next --run --format json\`, then present the code, the
\`Explanation:\` and the real output.

**They name an exercise** ("show me py-2-06", "let's do chapter 2 exercise 6")
\`${cliCommand} run <id> --format json\`, then present the output and the exercise's
stored \`explanation\`. If
they only want to look at it, use \`show\`.

**They paste a prompt from the book**
\`${cliCommand} search "<their text>" --format json\`. On a hit, use that exercise. On
\`{"match": null}\`, say no book example matches and answer normally — do not invent
an exercise id.

**A multi-step exercise**
\`steps\` is ordered and progressive: each step modifies the previous result. Walk
them in order. \`run\` executes the final step, which is the finished program.

**They finish a book**
\`next\` returns \`"complete": true\` with the book named. Congratulate them, then
offer the books listed in \`otherBooks\` via \`${cliCommand} book <tag>\`.

**\`run\` fails with \`needs_interactive_run\`**
The exercise reads input and no terminal is attached. Ask the learner to run it
themselves so they can type the answers:

    !${cliCommand} run <id>

The leading \`!\` runs it in their own shell and shows you the output.

## Gotchas

- **Verbatim means verbatim.** No renamed variables, no added comments, no
  reformatting, no "improved" version, no switching quote style. The learner is
  comparing against a printed page.
- **The explanation comes from the AI First content library, not the book.** Every
  exercise ships an \`explanation\` with a \`summary\` and line-by-line notes, stored
  content library material distinct from the printed page. Present it verbatim
  under the label \`Explanation:\`; do not write your own walkthrough alongside or
  instead. The VS Code extension reads the same content library, which is why its
  explanation text matches yours. Answer follow-up questions freely; just do not
  replace the canonical text with a fresh paraphrase.
- **Only \`run\` (and \`next --run\`) records progress.** \`show\`, plain \`next\` and
  \`apply\` deliberately do not.
  Reading a prompt or writing a file is not completing an exercise, and a ledger
  that claims otherwise is worthless to the learner.
- **Report what actually happened.** If the program failed, say so and help them
  fix it. Never describe an exercise as done because the code looks correct.
- **Dependency installation needs consent.** On \`missing_dependencies\`, ask
  first, then rerun with \`--yes\` only after the learner agrees. Do not install
  packages or system tools merely because the flag exists.
- **Python and Java have separate exercises.** Pass \`--language py\` or
  \`--language java\` to \`search\` when you know which book they are reading.
- **Never run \`${cliCommand} reset --all\`** unless the learner explicitly asks to wipe
  their progress; it clears their whole log. It will ask for approval — do not
  approve it on their behalf.
- **If you are answering through book mode, you already know.** Book mode replaces
  the model with the content pack: the reader's prompt is matched against the book
  and the stored answer is returned. There is nothing for you to add to it, and
  nothing to apologise for when it declines an off-book question — that is the
  feature. It exists so a reader can work the book at no cost.
- **\`next\` resumes where they are, not from the earliest gap.** A bookmark
  advances as exercises are recorded, so someone working in chapter 7 is offered
  chapter 7 next even with gaps behind them. When it passes over earlier
  unfinished exercises it says how many, and \`--earliest\` goes back for them.
  If they want to read a different chapter, move the bookmark with
  \`${cliCommand} at <id>\` — do **not** skip the exercises in between to get there.
  Skipping is a claim about those exercises and it goes in their ledger; the
  bookmark says nothing about them.
- **Compare with \`${cliCommand} diff\`, never with a shell pipeline.** To check whether
  a learner's file matches the book, run \`${cliCommand} diff <id> <file>\`. It is
  pre-approved and reports the differing lines. Reaching for \`diff\`,
  \`<(...)\`, a temp file, or piping \`show --format json\` through python to
  reconstruct the code all do the same job less well, and process substitution
  triggers a permission prompt in the middle of an exercise.
- **Consecutive exercises often share a filename, and that is handled.** Whole
  chapters evolve one file — Python 7 builds a single test file across five
  exercises, and several Java exercises all declare \`public class Thermostat\`,
  which javac requires to live in \`Thermostat.java\`. \`aifirst run\` replaces its
  own previous output automatically and tells you which exercise it replaced. Do
  not delete the file first, and do not invent \`--into\` names to dodge the
  collision; the learner ends up with scattered copies and loses the thread of
  the chapter.
- **Do not overwrite their work.** \`run\` and \`apply\` can refresh or remove
  unchanged output that AI First previously generated, but never write over or
  delete a file after the learner changes it: they refuse, or keep it and say so.
  Pass that message on. Do not add \`--force\` on their behalf.
${pkg ? PACKAGE_INSTALL_GOTCHA : LOCAL_INSTALL_GOTCHA}
`;
}

/** SKILL.md with YAML frontmatter, the format all three agents read. */
export function skillMarkdown(runtime: string | SkillRuntime = "aifirst"): string {
  const r = asRuntime(runtime);
  return `---
name: ${SKILL_NAME}
description: ${DESCRIPTION}
version: ${r.kind === "package" ? r.version : VERSION}
---

${body(r)}`;
}

/** Parse the `version:` line back out, for drift detection in `aifirst doctor`. */
export function parseSkillVersion(markdown: string): string | undefined {
  const m = markdown.match(/^version:\s*(\S+)\s*$/m);
  return m ? m[1] : undefined;
}

// ---------------------------------------------------------------------------
// Slash commands
// ---------------------------------------------------------------------------

export interface CommandFile {
  /** Filename stem; becomes the slash command name. */
  name: string;
  body: string;
}

/**
 * Small, single-purpose commands. Claude reads these from the skill's
 * `commands/`, Codex from `~/.codex/prompts/`; only the executable prefix varies.
 */
export function commandFiles(runtime: string | SkillRuntime = "aifirst"): CommandFile[] {
  const r = asRuntime(runtime);
  if (r.kind === "local") return localCommandFiles(r.cliCommand ?? "aifirst");
  // A slash command can run before the skill loads, so each carries the fallback.
  const footer =
    `\nIf \`aifirst\` is not found, or \`aifirst compat ${r.version}\` fails, use ` +
    `\`${npxCommand(r.version)}\` in its place.\n`;
  return localCommandFiles("aifirst").map((cmd) => ({ ...cmd, body: cmd.body + footer }));
}

function localCommandFiles(cliCommand: string): CommandFile[] {
  return [
    {
      name: "aifirst-next",
      body: `---
description: Show my next unfinished AI First book exercise and coach me through it.
---

Run \`${cliCommand} next --format json\`.

If it reports \`"needsBookChoice": true\`, ask me which book I'm reading and set it
with \`${cliCommand} book <tag>\` before going further.

That only shows the exercise: it writes, runs and records nothing. Present the
exercise title and its first prompt. Let me attempt the prompt myself first — do not
reveal the book's answer until I ask or I've tried. When I'm ready to run it, run
\`${cliCommand} run <id> --format json\` (or \`${cliCommand} next --run --format json\`),
which writes the code, runs it, and records the exercise. Present the code, then the
exercise's \`Explanation:\`, then the real output it produced.
`,
    },
    {
      name: "aifirst-example",
      body: `---
description: Run a specific AI First book exercise by id, with the book's exact code.
argument-hint: <exercise-id, e.g. py-2-06>
---

Run \`${cliCommand} run $ARGUMENTS --format json\`.

That writes the book's code, executes it, and records the exercise only if it ran.
Present the code **verbatim** (no reformatting, no renaming, no added comments),
then the exercise's own \`Explanation:\` rather than one you write, then the
program's actual output. For a multi-step exercise, note that each step modifies
the previous result.

If it fails with \`needs_interactive_run\`, the exercise reads input: ask me to run
\`!${cliCommand} run $ARGUMENTS\` myself so I can type the answers.
`,
    },
    {
      name: "aifirst-progress",
      body: `---
description: Summarize how far I've got through the AI First books.
---

Run \`${cliCommand} progress --format json\`.

Summarize briefly: how far through my book I am, and what's next. Percentages cover
the exercises published today and are scoped to the book I'm reading — chapters with
no published exercises are not failures, so don't report them as gaps. Finish by
naming the next exercise.
`,
    },
  ];
}

// ---------------------------------------------------------------------------
// Antigravity extras
// ---------------------------------------------------------------------------

export function antigravityPluginJson(): string {
  return (
    JSON.stringify(
      {
        name: SKILL_NAME,
        version: VERSION,
        description: "AI First book companion: exact book examples and learner progress via the aifirst CLI.",
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * Antigravity rules are always-on context rather than an invoked skill, so this
 * is kept to the one instruction that must never be missed. The skill carries the
 * detail.
 */
export function antigravityRules(): string {
  return `# AI First books

When the user asks for an example from an AI First book (Python or Java), do not
write the code yourself. Run \`aifirst run <id> --format json\` — which writes the
book's code, runs it, and records the exercise only if it ran — or
\`aifirst show <id> --format json\` if they only want to see it. Reproduce the
\`response\` field verbatim; the learner is comparing it against a printed page, so
any reformatting or renaming is a defect. Each step also carries an \`explanation\`,
stored AI First content library material; present that rather than writing your
own. Present the code first, then the \`Explanation:\`, then the program's real
output, and report completion only after the output.

Never mark an exercise done yourself: \`aifirst run\` records it. If
\`aifirst next\` reports \`needsBookChoice\`, ask which book they are reading and
set it with \`aifirst book <tag>\` rather than guessing.
`;
}
