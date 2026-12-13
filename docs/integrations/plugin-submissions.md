# Plugin catalog submissions (copy-paste kit)

Text and steps for the catalogs that need a person: an account, a web form or
an attestation. [plugin.md](plugin.md) explains the packages and how a release
publishes them. Submit only after a release has pushed the `plugins` branch
(tag `plugins/v<version>`), so each catalog reads the current packages. Track
the outcome in the Status table at the end.

Shared facts:

- **Name:** AI First
- **One line (GitHub About):** Companion CLI for the AI First book series. One-line install; adds book skills to Claude Code, Codex, Antigravity and VS Code, serves the book's exact examples, and tracks your progress.
- **Plugin description:** Companion for the AI First book series: serves the book's exact Python and Java examples, runs them, and tracks your progress through the aifirst CLI.
- **Repository:** https://github.com/aifirstprogramming/aifirstcli (packages on the `plugins` branch: https://github.com/aifirstprogramming/aifirstcli/tree/plugins)
- **Website:** https://aifirstprogramming.com
- **Privacy policy:** https://github.com/aifirstprogramming/aifirstcli/blob/main/PRIVACY.md
- **Licence:** Apache-2.0
- **Icon:** `assets/aifirst.png` in each package (from `docs/brand/aifirst.png`)
- **Requirements:** the `aifirst` CLI, or Node.js 18 or later so the skill can run `npx -y aifirst@<version>`; macOS, Linux or Windows

## Which package goes where

| Catalog | Package (folder on `plugins`) | What it carries |
| --- | --- | --- |
| Claude Code (own marketplace) | `claude/` | Skill, slash commands, replay hook |
| Anthropic plugin directory | `claude-directory/` | Skill and slash commands only: no hooks, URLs or env vars in the skill |
| Codex (repo marketplace) | `codex/` | Skill |
| OpenAI plugin directory | `codex/` (zipped) | Skill |
| GitHub Copilot CLI (awesome-copilot) | `agent/` | Skill (Agent Plugins 1.0) |
| Kiro Powers | `agent/` | Skill |

The own marketplaces need no submission: `claude plugin marketplace add
aifirstprogramming/aifirstcli` and `codex plugin marketplace add
aifirstprogramming/aifirstcli`, and `aifirst init` runs them for the reader.

## Anthropic plugin directory

1. Sign in at https://claude.ai/directory/manage.
2. Repository `aifirstprogramming/aifirstcli`, branch `plugins`, plugin path
   `claude-directory`.
3. Category: education (or learning, whichever the form offers). Description:
   the plugin description above.
4. Hooks are accepted only from Verified organizations, so this package has no
   replay hook. The full package stays on our marketplace. Once the
   organization is verified, submit `claude` instead.
5. Reviewers may hold on the pinned `npx -y aifirst@<version>` fallback.
   `REVIEW.md` says what runs, what it reads and writes, and what it sends.
6. A directory install appears as `aifirst@synced`. `aifirst init` detects it
   and keeps its own user-level replay hook, because the directory package has
   none.

## OpenAI Codex plugin directory

Needs the OpenAI org owner, identity verification and a short video.

1. Build the ZIP from the release's `plugins` tag:
   `git archive --format=zip -o aifirst-codex.zip plugins/v<version>:codex`
2. Upload it at https://platform.openai.com/plugins and choose **Skills only**.
3. Display name: AI First. Short description: AI First book companion.
   Category: Education.
4. Long description: the `interface.longDescription` in
   `codex/.codex-plugin/plugin.json`.
5. Test cases. Should start the skill:
   1. "What's my next AI First exercise?"
   2. "Run the example from chapter 2 of AI First Python."
   3. "Show my progress through the AI First book."
   4. (a prompt pasted from the book) "Write a function that reverses a string."

   Should not start it:
   1. "Fix the failing test in src/parser.ts."
   2. "What is a Python list comprehension?"
6. Video (about 2 minutes): ask Codex for the next exercise, run it, then ask
   for progress.

## GitHub Copilot (awesome-copilot)

Submit through the issue form at https://github.com/github/awesome-copilot,
naming a release tag and its full commit SHA:

- **Repository:** https://github.com/aifirstprogramming/aifirstcli, path `agent`
- **Ref:** `plugins/v<version>` and its 40-character SHA
  (`git rev-parse plugins/v<version>^{commit}`)

## Kiro Powers

Submit at https://kiro.dev/registry/submit/?type=power. Repository
https://github.com/aifirstprogramming/aifirstcli, folder `agent` on the
`plugins` branch. Use case (3–4 words): "AI First book exercises".

## awesome-claude-code

The list takes recommendations **only from people, through the web issue
form** (not the `gh` CLI, not an agent), and favours projects with users.
Submit it yourself, last:
https://github.com/hesreallyhim/awesome-claude-code/issues/new?template=recommend-resource.yml

- **Display Name:** AI First
- **Category:** the closest learning/education category the form offers
- **Link:** https://github.com/aifirstprogramming/aifirstcli
- **Author Name:** AI First Programming
- **Author Link:** https://github.com/aifirstprogramming
- **Description:** Claude Code plugin for the AI First book series: serves and runs the book's exact Python and Java examples and tracks reader progress.

## Status

| Catalog | Submitted | Result |
| --- | --- | --- |
| Anthropic plugin directory | | |
| OpenAI plugin directory | | |
| awesome-copilot | | |
| Kiro Powers | | |
| awesome-claude-code | | |
