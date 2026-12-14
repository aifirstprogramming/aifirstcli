# AI First for Claude Code

Companion for the AI First book series: serves the book's exact Python and Java examples, runs them, and tracks your progress through the aifirst CLI.

The AI First books print a prompt and the exact code that prompt produces. This
plugin teaches your agent to hand back the book's own answer instead of writing
its own, to run it in your per-book workspace, and to record an exercise only
when it actually ran.

## What you get

- **The AI First skill.** Ask for an exercise ("show me py-2-06"), paste a prompt
  from the book, or ask what comes next.
- **Slash commands:** `/aifirst:next`, `/aifirst:example <id>` and `/aifirst:progress`.
- **A replay hook** that recognises a prompt pasted from the book and attaches the captured answer before Claude replies.


## Install the plugin

In Claude Code:

    /plugin install aifirst --marketplace aifirstprogramming/aifirstcli

Or let the CLI do it: `aifirst init`.

## Install the AI First CLI

The plugin runs the `aifirst` command-line tool. Install it once:

- **macOS, Linux or WSL:** `curl -fsSL https://aifirstprogramming.com/install.sh | bash`
- **Windows (PowerShell):** `irm https://aifirstprogramming.com/install.ps1 | iex`
- **With Node.js 18 or later:** `npm install -g aifirst`

If `aifirst` isn't installed, the plugin runs the CLI through
`npx -y aifirst@<version>` when Node.js is available. Restart your agent after
installing so it finds the new command.

## Version

Plugin 0.17.3 runs `aifirst` 0.17.3 or later.

## More

- What this plugin runs, reads and writes: [REVIEW.md](REVIEW.md)
- Privacy: https://github.com/aifirstprogramming/aifirstcli/blob/main/PRIVACY.md
- Source and issues: https://github.com/aifirstprogramming/aifirstcli
