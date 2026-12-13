# aifirst

Companion CLI for the [AI First](https://aifirstprogramming.com) Apress book series.

The books print a prompt and the exact code it produces. This CLI installs a skill into whichever AI
tools you already use, so that when you ask for a book example you get **the book's answer** —
character for character — instead of whatever a model generates today. It also keeps a private log of
which exercises you've done.

## Install

```sh
curl -fsSL https://aifirstprogramming.com/install.sh | bash
```

<!-- The scripts under install/ are the source of truth; the website repo
     (aifirstprogramming/aifirstwebsite) serves copies of them from static/. -->


```powershell
irm https://aifirstprogramming.com/install.ps1 | iex
```

**With npm.** If you can't run the install script (a locked-down work machine,
for example) or you already use Node.js 18 or later, install from npm instead:

```sh
npm install -g aifirst
aifirst init
```

To try it without installing anything, run `npx -y aifirst init`. An npm install
updates with `npm install -g aifirst@latest`, not `aifirst update`.

On Linux and Windows, the installer immediately opens guided setup. On macOS,
open a new terminal and run `aifirst init` when the installer finishes; this
temporary extra step avoids a Bun terminal-input bug. Guided setup asks which
book you are reading, creates a learning workspace, and offers to start the
built-in learner. No AI tool is required.

Run `aifirst` later to reopen AI First Home, or `aifirst learn` to go directly to
guided offline learning.

The install script needs nothing else — no Node, no Python, no JVM. The binary is self-contained and ships with all
the book content inside it, so it works offline on first run.

### Security and code signing

AI First Programming has applied to the SignPath Foundation for open-source
Windows code signing. Windows executables remain unsigned while that
application is pending. See the [code signing policy](CODE_SIGNING_POLICY.md)
for project roles, privacy and network behavior, system changes, and release
integrity details.

## Supported tools

| Tool | What gets installed | Where |
| --- | --- | --- |
| Claude Code | the AI First plugin (skill, slash commands, replay hook), or the raw skill when plugins aren't available | `claude plugin`, or `~/.claude/skills/aifirst/` |
| Codex | the AI First plugin, or the raw skill when plugins aren't available, plus prompt commands | `codex plugin`, or `~/.codex/skills/aifirst/`; `~/.codex/prompts/` |
| Antigravity (IDE) | plugin bundle | `~/.gemini/config/plugins/aifirst/` |
| Antigravity CLI (`agy`) | plugin bundle | `~/.gemini/antigravity-cli/plugins/aifirst/` |
| VS Code | the AI First extension | Marketplace |

You can also install the plugin yourself, without running `init`:
`claude plugin marketplace add aifirstprogramming/aifirstcli` then
`claude plugin install aifirst@aifirst` (Codex: `codex plugin marketplace add
aifirstprogramming/aifirstcli` then `codex plugin add aifirst@aifirst`). The plugin runs `aifirst` when it is installed
and falls back to `npx`. See [docs/integrations/plugin.md](docs/integrations/plugin.md).

AI tool integrations are optional. Setup detects what you have, shows you, asks
once, and installs into all of it. With none installed, the built-in learner still
provides the complete deterministic book workflow.

Skill files are additive and confined to an `aifirst`-named directory per tool. `init` **also**
pre-approves the everyday `aifirst` commands, which is the one thing written outside those
directories — without it you approve a prompt for every step of every exercise:

| Tool | Allowlist written to |
| --- | --- |
| Claude Code | `~/.claude/settings.json` → `permissions.allow` (merged; a `.aifirst-backup` is written first) |
| Codex | `~/.codex/rules/default.rules` (a marker-delimited block) |
| Antigravity | not writable — `doctor` tells you to add `command(aifirst)` to its Allow list |

`aifirst init` and `aifirst skill install` both set this up, so an upgrade (which refreshes skills
through `skill install`) keeps it current. Only the reading, recording, and trusted captured-replay commands are allowlisted.
**`reset`, `skill` and `update` deliberately keep prompting**, so an assistant that misreads an instruction can't wipe your ledger or replace the
binary without you saying yes. Pass `--no-permissions` to skip this entirely, and
`aifirst skill remove` reverses both the files and the allowlist. Your choice to skip is remembered, so
`doctor` won't nag. No model configuration or credential is ever touched.

`aifirst doctor` reports per tool whether commands are pre-approved, and **exits non-zero if a tool
with the skill installed will still prompt** — a setup that works but interrupts you constantly is not
a healthy one.

## Commands

```
aifirst home                         readiness checklist and guided menu
aifirst init [--yes] [--no-permissions] [--claude|--codex|--antigravity|--vscode]
aifirst book [py|java|all]          which book you're reading
aifirst workspace [id|book]         where that book's files are stored
aifirst next                        your next unfinished exercise, in your book (shows only)
aifirst next --run                  write that exercise, run it, record it
aifirst run <id> [--into <file>]    write the code, run it, record it
aifirst dependencies <id>           list and check required packages
aifirst dependencies install <id>   install them after confirmation
aifirst show <id>                   the book's prompt and exact code
aifirst list [py|java] [--chapter N]
aifirst prompt <id>                 just the prompt, to paste into a chat
aifirst apply <id> [--into <file>]  write the code without running it
aifirst search "<prompt text>"      find the exercise for a prompt
aifirst done|skip <id>              record progress by hand
aifirst at [<id>]                   show or move where you are in the book
aifirst diff <id> [file]            does your file match the book?
aifirst serve [--port N]            book mode: serve the book with no model
aifirst book-mode on|off|status     point Claude Code at it, or put it back
aifirst claude [-- <claude args...>]  launch Claude Code with native replay tools
aifirst learn                       built-in guided learner; no AI tool required
aifirst learn --claude [-- <claude args...>]
aifirst learn --recover             recover a stale Claude-backed session
aifirst reset <id>|--all
aifirst progress [--format text|json|md]
aifirst doctor
aifirst skill install|check|remove
aifirst update [--content] [--check]
```

Most commands take `--book <tag>` or `--all` to override the book you picked.

Commands that write files use the same per-book workspace as Learn and the
installed AI assistant skills: `~/aifirst/py` or `~/aifirst/java` by default.
Run `aifirst workspace <id-or-book> --format json` to resolve the authoritative
absolute path. Explicit `--into` and `--file` destinations still override it.

Exercises can declare Python packages separately from their source code. Before `run`, `next --run`,
or a local `learn` replay changes files, aifirst imports those modules with the same Python
interpreter that will run the exercise. Missing packages are listed and require confirmation before
installation. In an active virtual environment they install there; otherwise they install into that
interpreter's user package site, so a later command such as `python3 level_editor.py` works without
administrator access. Non-interactive callers receive a `missing_dependencies` JSON error and must
retry with `--yes` only after the learner approves.

Exercise ids look like `py-2-06` or `java-3-05`. `py-2-06.2` addresses step 2 of a multi-step exercise.
Unambiguous prefixes work: `aifirst show py-1`.

### For agents

`--format json` is a stable contract, and it's what the installed skills use:

```sh
aifirst run py-2-06 --format json                        # write, run, record — the main one
aifirst show py-2-06 --format json                       # canonical prompt + response
aifirst search "Write a Hello World app" --format json   # resolve prompt text to an exercise
aifirst next --format json                               # show only; may return needsBookChoice
```

Errors also render as JSON (on stderr) when `--format json` is set, and every command exits non-zero
on failure, so an agent can branch on the result rather than parse prose.

## How determinism works

The skill instructs the agent not to write the code itself, but to call `aifirst run` (or `show`) and
reproduce the `response` field verbatim. The answer therefore comes from the content pack, not from a
model — identical on every tool, every machine, and every run.

The skill is also explicit that the agent must not record completion itself. It can't honestly claim
an exercise is done, because only `run` records, and only when the program exits cleanly.

The matching that turns a prompt into a response lives in
[`@aifirst/content`](https://github.com/aifirstprogramming/aifirstcontent) and is shared with the VS
Code extension, so both surfaces resolve a given prompt the same way by construction rather than by
convention.


## Book mode: work the book at no cost

Every exercise ships its prompt, its code, its explanation and the command that runs
it. None of that needs a model at request time — which means working through the book
does not have to cost anything.

`aifirst serve` runs a local server that speaks the Anthropic Messages API, and
`aifirst book-mode on` points Claude Code at it:

```sh
aifirst serve            # one terminal — leave it running
aifirst book-mode on     # another
```

Now type a prompt from the page into Claude Code. It comes back to the local server,
which matches the prompt against the book through the same matcher the CLI and the
VS Code extension use, replies with the book's code and its explanation, and asks
Claude Code to run `aifirst run <id>` so the exercise executes and your progress is
recorded. **No model runs and nothing leaves the machine**, which is why it is free.

```sh
aifirst book-mode status # where Claude Code is pointed, and whether the server is up
aifirst book-mode off    # back to the real Claude, at the usual cost
```

`off` restores `~/.claude/settings.json` exactly; there is a backup at
`settings.json.aifirst-backup` either way, and `aifirst doctor` tells you when book
mode is on so a forgotten setting is never a mystery.

### What it will not do

It answers from the books or not at all. Ask it why your own code is failing and it
says so and tells you how to leave — it does **not** quietly forward the question to
Anthropic, because a mode you turned on to spend nothing should not spend anything.

Book mode is a convenience, not a supported Claude Code configuration. It works by
speaking the public Messages API to a client that is free to change; if a Claude Code
update breaks it, `aifirst book-mode off` puts everything back and the rest of the
CLI is unaffected.

### Built-in learning

`aifirst learn` is a first-party terminal walkthrough. It opens the next exercise,
presents authored choices and plans, prepares trusted book examples, and lets the
learner decide when to launch the finished program. It uses no model, account, API
key, editor extension, or external AI application.

In an interactive terminal, `aifirst` Home and `aifirst learn` open a retained
full-screen interface with keyboard and mouse pickers, a scrollable lesson
transcript, separately shaded plan panels, syntax-highlighted Python and Java,
Maven-aware `pom.xml` rendering, and color-coded unified diffs with line numbers
and syntax colors. Dragging across
text copies the TUI selection; Ctrl+C with a selection, Ctrl+Shift+C, and Cmd+C
copy it again, and normal terminal paste works in exercise lookup. Under SSH/tmux,
the TUI emits OSC52 directly so tmux's `set-clipboard` path can forward it to the
local terminal. Explicit
commands and machine-readable output remain ordinary terminal output. Use
`--plain` for the classic numbered interface; non-interactive,
`TERM=dumb`, `NO_COLOR`, and `AIFIRST_TUI=0` sessions also fall back to it.

The learning menu also works as a full-book navigator. It shows overall and
current-chapter progress, lets you browse every chapter and published exercise,
and remains available after the book is complete. Type an exercise id such as
`py-2-06`, selected-book shorthand such as `2.6`, or title/prompt words directly
at the menu. Exact ids run immediately; text searches show the matching exercise
before anything is written. A separate read path shows the authored material
without writing files or marking the exercise complete.

Typing `py`, `python`, `java`, or `all` at the main menu changes books immediately.
A full id also switches to its owning book and workspace; number-only shorthand
stays within the selected book. Replays preserve learner-owned files and pause
with the underlying command detail when a safe operation cannot continue.

Once the code is ready, the learner can run it, finish without running, review the
exercise, return to the menu, or exit. A clean run and an explicit
Finish-without-running choice both record the lesson as done; the authored
explanation appears after that decision. Only then does the lesson-complete menu
offer Next, Main menu, Review, and Exit. Choosing an exercise explicitly moves the
reading bookmark, including when returning to an earlier chapter, so the next
session continues from the place you selected.

Graphical pygame exercises open in their own window while the learning TUI stays
visible with a running status panel. They are not stopped by the ordinary
30-second command watchdog; close the program window, or press Esc/Ctrl+C in the
TUI to terminate the program process tree and return. Progress is recorded only
after the program exits cleanly.

Planning questions are asked one at a time in the built-in learner. A choice that
needs model-generated code explains that immediately and offers the book answer,
a restart, or an AI assistant before asking anything else. Every next exercise is
introduced with its title, chapter, and prompt before operations begin, and
captured edits render as concise unified diffs rather than full replacement files.
Re-running a captured project recognizes exact authored states and hashes of the
last files AI First generated. Content fixes can therefore refresh unchanged
generated files, while any learner modification still stops the replay before overwrite.

The learner reuses the same dependency checks as `run`: missing packages are
shown before any exercise files change, require approval, and are verified before
the exercise resumes. Ordinary lessons are offline; installing a missing runtime
or package may use the network after approval.

Maven-backed Java projects declare Maven as a required system tool. Learn checks
for `mvn` before creating project files and, after approval, can install it through
a supported package manager. A missing or declined install leaves the workspace
unchanged.

Lesson text is rendered as terminal Markdown, with syntax-highlighted Python and
Java code panels. In both the TUI and plain interface it streams at a fast readable
pace; press **Space** or **Enter** to reveal the rest of the current paragraph,
list, or code block. Use
`aifirst learn --no-animation`, or set `AIFIRST_LEARN_CHARS_PER_SECOND=0`, for
immediate output. A different positive value changes the animation rate.

### Claude-backed local learning

`aifirst claude` starts the local book responder and opens Claude Code against it
with native `Write`/`Edit`/`Bash` replay tool calls. Use it as the normal AI First
Claude launcher:

```sh
aifirst claude
```

`aifirst learn --claude` starts the local book responder and opens Claude Code
against it with a temporary profile for the current terminal session:

```sh
aifirst learn --claude
```

It starts Claude Code with a temporary home and settings file. The session
does not change `~/.claude/settings.json`, use the normal Claude profile, or
receive normal Claude authentication variables. The responder binds an unused
loopback port, so another local book server does not block it.

Exercises with an authored planning workflow can group related questions in one native dialog and
label the book path as **Book Recommended**. Local learning changes no files
until the displayed plan is approved. Choices that require new model-generated
code offer the book path, a restart, or instructions for continuing in normal
Claude Code with the AI First skill.

Both learning interfaces default to 540 characters per second before releasing
an associated tool call. `AIFIRST_LEARN_CHARS_PER_SECOND` controls both; other
launch and serving modes remain unthrottled.

In the Claude-backed session, use complete commands such as `aifirst next` and
`aifirst show py-1-01`, typed with **no leading slash**. Claude Code's own
slash-command layer intercepts anything starting with `/` before it can reach
the local responder, so `/aifirst next` never gets there. Type the command
plainly instead. Stored exercise replies show Code first and Explanation
second. General questions and commands that alter configuration or state stay
in the terminal instead of running through the local chat.

When Claude Code exits, the temporary responder, settings directory, and
session record are removed. If the terminal or process is interrupted, run
`aifirst learn --recover` after confirming no local learning session is still
active. `aifirst doctor` reports active, stale, and malformed Claude-backed session state.

## What "done" means

An exercise is complete when **the program actually ran**. `aifirst run` writes the book's code,
executes it, and records it only on a clean exit. Neither `show` nor `apply` records anything: reading
a prompt or dropping a file on disk isn't doing the exercise, and a ledger that says otherwise is
worthless to the learner. `aifirst done <id>` remains for exercises you did by hand, in VS Code, or
without a runtime installed.

Eleven exercises read input. Those carry sample input in the content pack, so they run to completion
unattended — an assistant can't type into a running program, and Claude Code's `!` prefix
[doesn't attach an interactive stdin](https://github.com/anthropics/claude-code/issues/47103). Run one
from a real terminal and you type the values yourself instead.

## Your learner log

Plain JSON at `~/.aifirst/progress.json` (`$XDG_STATE_HOME/aifirst` if set,
`%LOCALAPPDATA%\aifirst` on Windows). Read it, edit it, copy it between machines, delete it. Your book
choice lives beside it in `config.json`, so resetting progress doesn't lose it.

AI First stores SHA-256 ownership records beneath `generated-files/` in the same
state directory. Those records contain paths and hashes, never learner source code.

The progress log is a personal ledger, not an assessment — there's no verification and nothing to defend against
tampering.

Progress is scoped to the book you're reading, so a Python reader sees a denominator they can
actually finish rather than one inflated by a book they don't own. `aifirst book` switches; `--all`
shows everything. `next` never crosses out of your book — finish one and it says so, and offers the
others.

Percentages count **authored** exercises only. Both books have chapters written ahead of their
examples; counting those would tell you you're 15% done when you've finished everything that exists.

## Content

The books ship inside the binary, and `aifirst update --content` pulls a newer pack into
`~/.aifirst/content/` when one is published. A downloaded pack is validated through the same strict
loader the CLI uses before it's put in place, and is only ever preferred when strictly newer — so a
bad download can't leave you unable to see your exercises, and content fixes reach readers without a
new CLI release.

Current coverage is 38 exercises: chapters 1–3 of both books. Later chapters exist but have no
examples authored yet.

## Development

```sh
bun install
bun run check          # sync check + typecheck + tests
bun test
bun run build:local    # a binary for this machine, into ./bin
bun run build          # all non-darwin release targets
```

### Manual testing in Docker

Build and run the latest checkout in a clean Linux environment. The image contains the standalone
CLI, Claude Code, Python, and Java for exercising book examples; it does not use the host's agent
config or learner state.

```sh
./scripts/docker-test.sh show py-1-01
./scripts/docker-test.sh shell
```

The runner rebuilds the image on every invocation, so source changes are included automatically.
Shells start in `/home/aifirst`, with projects directly visible under
`aifirst/py` and `aifirst/java`.
Progress and configuration persist in the named Docker volume `aifirst-cli-test-home`; remove it
when you want a completely fresh learner:

```sh
./scripts/docker-test.sh clean
```

The optional `AIFIRST_DOCKER_IMAGE` and `AIFIRST_DOCKER_VOLUME` environment variables let you use
different Docker names when testing in parallel.

Run the real-Claude regression harness before changing server routing or replay confirmation:

```sh
./scripts/docker-live-test.sh
```

It mounts the installed Claude Code binary into a reproducible Bun/Python test image, starts the
real local Messages API server, submits a fuzzy prompt through Claude, resumes the same Claude
session with the confirmation, and verifies that the displayed exercise is the one replayed. The
unit responder and launch-configuration tests run alongside it.

The rocket Showtail regression is generated from a real Claude plan-mode session and then runs
offline through `aifirst learn --claude`. Regenerate its untouched Claude transcript, Showtail v2 report,
and source bundle with sibling `Showtail` and `aifirstcontent` checkouts:

```sh
./scripts/docker-capture-rocket-showtail.sh
```

This command consumes Claude quota and replaces only
`../aifirstcontent/test/fixtures/rocket-showtail`. The normal regression reads the committed
fixture, regenerates its test-only book from report JSON plus source, and requires exact canonical
conversation equality and byte-identical source files. Override sibling locations with
`SHOWTAIL_REPO` and `AIFIRST_CONTENT_REPO`.

Published exercises may also carry a Claude Code replay. Entering the exercise's exact book prompt
starts the replay automatically when the AI First skill or either learning interface is active. Replays apply
their trusted content operations to the workspace and run the recorded command through the normal
CLI pipeline. Close matches ask for confirmation; reply `yes` to run the pending replay or `no` to
cancel it. The explicit `aifirst replay` subcommands remain available for Showtail import and
compatibility testing, but learners do not need a separate replay mode.

`aifirst learn --claude` uses the Claude Code binary bundled into the image. The container does not copy host
credentials or normal Claude configuration; the command starts with its temporary isolated profile and
the local book responder. To test a different standalone Claude executable, override the bundled
one with `AIFIRST_DOCKER_CLAUDE_BIN`:

```sh
AIFIRST_DOCKER_CLAUDE_BIN=/path/to/claude ./scripts/docker-test.sh learn
```

`@aifirst/content` is pinned to the exact commit of a release tag of
[`aifirstcontent`](https://github.com/aifirstprogramming/aifirstcontent), so a fresh clone builds with
nothing else checked out and the content cannot change if a tag moves. To work on content and the CLI together, link a local checkout:

```sh
cd ../aifirstcontent && bun link
cd -                 && bun link @aifirst/content
```

`bun run sync-content` copies the package's books into `books/` and regenerates the embedded module;
both are committed so a release is reproducible from a single commit. Bumping the content pin means
running `bun scripts/pin-content.ts <tag>`, which pins the commit that tag points to, then
`bun install` and `sync-content`. The content-sync workflow does this automatically when content is
released.

Note the `paths` entry in `tsconfig.json`: the package is installed from git and ships TypeScript
source with no built `dist`. Bun finds it through the package's `bun` export condition, but tsc
doesn't understand that condition and would otherwise resolve the import to `any` — passing the
typecheck while checking nothing.

Tests never touch a real config: `AIFIRST_HOME_OVERRIDE` and `AIFIRST_STATE_DIR` redirect every path,
and the end-to-end suite runs the CLI as a subprocess in a temp sandbox. Use the same variables to try
things by hand:

```sh
AIFIRST_HOME_OVERRIDE=/tmp/fakehome AIFIRST_STATE_DIR=/tmp/fakestate bun run src/index.ts init --claude
```

### Releasing

Fixes land on `main` first, through a pull request. A release is one more pull request on `main` that
bumps `version` in `package.json`, with `@aifirst/content` already pinned to an exact commit, followed
by an annotated tag `vX.Y.Z` on the merged commit. There is no long-lived release branch: when
a hotfix must ship while `main` holds unreleased work, branch from the last tag, cherry-pick the fix,
tag that branch, and delete it afterwards. See the
[decision note](docs/ai/plans/2026-11-30-main-first-release-workflow.md).

Tag `vX.Y.Z`. The release workflow builds each OS family on its native GitHub-hosted runner and
publishes nine artifacts plus `SHA256SUMS`. A manual workflow run builds and verifies artifacts but
does not publish a release.

Two things are easy to get wrong here:

- **macOS must be built on macOS.** Apple Silicon refuses to execute an unsigned arm64 binary, so a
  Linux-cross-compiled darwin artifact dies on launch. The workflow ad-hoc signs with the JIT
  entitlements Bun requires; set `MACOS_CERTIFICATE`, `MACOS_CERTIFICATE_PASSWORD` and
  `MACOS_SIGN_IDENTITY` to sign with a Developer ID instead.
- **Windows must be built on Windows.** Bun can only set the ProductName, CompanyName, version and
  other PE resources on a native Windows build host. Those fields are enforced by the SignPath
  artifact configuration before signing.
- **Artifact names are a three-way contract** between `src/targets.ts`, `src/platform.ts` and
  `install/install.sh`. `test/platform.test.ts` keeps them in agreement. The `-baseline` variants exist
  for x64 CPUs without AVX2 (which Bun's default build requires and which crash on it) and `-musl` for
  Alpine; both the installer and `aifirst update` detect these, so a learner is never upgraded onto a
  binary that won't start.

## Verification notes

- Claude Code and Codex adapters were developed and tested against real installations.
- **Antigravity paths come from Google's published documentation, not local inspection** — they need a
  test on a machine with Antigravity installed. Note it shares `~/.gemini` with the Gemini CLI.
- The Java filename derivation (naming the file after the public class so `javac` accepts it) is unit
  tested, but has not been run through a real JDK.

## License

The CLI source, documentation, generated artifacts, and distributable examples
are released under the [Apache License 2.0](LICENSE). Its embedded content is
provided by the separately Apache-2.0-licensed
[`aifirstcontent`](https://github.com/aifirstprogramming/aifirstcontent)
repository. See [NOTICE](NOTICE) for attribution.

The license does not grant rights to the AI First names or logos. See
[TRADEMARKS.md](TRADEMARKS.md).
