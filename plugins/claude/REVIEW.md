# Reviewing the AI First plugin

What this plugin runs, reads, writes and sends, for catalog reviewers and
security-minded users.

## What runs

- Nothing in the plugin folder executes; it is Markdown, JSON and one PNG.
- The skill and commands run the `aifirst` CLI already on PATH when it is
  version 0.17.0 or later (`aifirst compat 0.17.0` checks), and otherwise
  `npx -y aifirst@0.17.0`: that exact npm version, published from
  https://github.com/aifirstprogramming/aifirstcli by GitHub Actions with npm provenance.
- One `UserPromptSubmit` hook: `aifirst replay hook || npx -y aifirst@0.17.0 replay hook`. It checks
  whether your prompt matches a captured book replay and, if so, adds that
  replay as context. It never blocks a prompt.

## What it reads

- The AI First book content embedded in the CLI.
- Your progress file under `~/.aifirst/`, and exercise files in your per-book
  workspace (`~/aifirst/py`, `~/aifirst/java`).

## What it writes

- Exercise files in that workspace, and only when you run an exercise. It never
  overwrites a file you changed.
- Your progress file, when an exercise actually ran.
- Packages for an exercise, only after you agree to install them.

## What it sends

- No telemetry, and no AI First server receives anything.
- npm, to download the CLI on first use when it isn't installed.
- Your language's package manager, only for dependencies you approve.

Privacy policy: https://github.com/aifirstprogramming/aifirstcli/blob/main/PRIVACY.md
