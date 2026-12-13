# AI First agent plugin

The AI First skill ships as plugin packages as well as the raw skill files
`aifirst init` writes. The packages are what plugin marketplaces and directories
list, so readers can find AI First from inside their agent.

`scripts/plugins.ts` generates them into `plugins/` from the same skill source as
the raw install (`src/skills/content.ts`, `package` runtime).
`test/plugins.test.ts` enforces each catalog's rules, and fails when `plugins/`
is stale. After changing the skill text or bumping the version, run
`bun scripts/plugins.ts`.

| Folder | Catalog | Holds |
| --- | --- | --- |
| `plugins/claude/` | Claude Code, through the AI First marketplace | skill, `/aifirst:*` commands, replay hook |
| `plugins/claude-directory/` | Anthropic plugin directory | skill and commands (no hooks until the org is Verified) |
| `plugins/codex/` | Codex marketplace and the OpenAI plugin directory | skill |
| `plugins/agent/` | Agent Plugins 1.0 hosts (Copilot CLI, Kiro) | skill |

## How a package reaches the CLI

Packages are text-only: Markdown, JSON, one PNG and the licence. Catalogs reject
launchers and binaries, and a top-level `bin/` stops claude.ai and Cowork
installs. So a package can't carry the launcher script the raw Claude install
uses. It reaches the CLI in two ways instead:

1. `aifirst` on PATH, when `aifirst compat <plugin version>` passes. Once per
   session, the skill runs that check.
2. Otherwise `npx -y aifirst@<plugin version>`: the npm package, pinned to
   exactly the version the package was generated for. It is never
   `--prefer-offline`, because a cached package list fails with ETARGET right
   after a release.

The replay hook uses the same order in one shell-neutral command:
`aifirst replay hook || npx -y aifirst@<version> replay hook`.

If neither works, the skill tells the learner, in words, that the plugin's
README has the installer. The Anthropic directory holds a packaged skill that
names URLs, environment variables or install commands, so those stay in the
README.

## How `aifirst init` installs it (Claude Code)

`aifirst init` and `aifirst skill install` prefer the plugin
(`src/agents/claude.ts`, `src/agents/claudePlugin.ts`):

1. **Plugin already installed** (from the marketplace, the directory as
   `aifirst@synced`, or an earlier `init`, and not disabled in `enabledPlugins`):
   - Adopt it, and remove the raw `SKILL.md` and `commands/` so the skill doesn't
     load twice.
   - If it comes from our marketplace and is older than the CLI, run
     `claude plugin marketplace update aifirst` and `claude plugin update`.
2. **Otherwise**, when `claude` is on PATH and `aifirst` or `npx` is reachable by
   name, run `claude plugin marketplace add aifirstprogramming/aifirstcli` and
   `claude plugin install aifirst@aifirst`.
3. **If that fails**, or the reader passed `--no-plugin`, write the raw skill as
   before. The failure reason is shown as a note.

Notes on the plugin route:

- The launcher script stays even with the plugin installed. The permission
  entries use it, and so does the user-level replay hook.
- The CLI keeps that user-level hook only when the plugin has no
  `hooks/hooks.json`, which is the case for the directory package. With the
  full package, the plugin's own hook replaces it.
- Permissions add the bare `aifirst …` entries, because the plugin's skill calls
  the CLI by name. `doctor` and `skill check` show `plugin <version>` for a
  plugin install.

Under `AIFIRST_HOME_OVERRIDE` (tests and sandboxes), the plugin route is off
unless `AIFIRST_CLAUDE_PLUGIN=1`. Every `claude plugin` call runs with
`CLAUDE_CONFIG_DIR` set to the managed config, so an override can never reach a
real `~/.claude`.

## Catalog rules the tests enforce

These come from Tracetoon's submissions to the same catalogs (see
`~/src/tracetoon/docs/agents/listings.md` and `submissions.md`):

- Packages hold only `.md`, `.json`, `.png` and `LICENSE`, with no `bin/` and
  no symlinks.
- `SKILL.md` frontmatter parses as strict YAML, `name` matches its folder, and
  the file stays within 500 lines.
- The skill and commands name no URL, installer or environment variable.
- The directory package has no hooks and no MCP server. It names no
  `marketplace add`, `mcp add` or `/plugin install` command, and its
  `plugin.json` uses only the fields the directory reads.
- Every package carries an Agent Plugins 1.0 `plugin.json`, plus a README and
  a REVIEW.md that say what runs, reads, writes and sends.

Also run `claude plugin validate --profile directory --strict plugins/claude`
(and `plugins/claude-directory`) before a submission. Both passed with Claude
Code 2.1.346.

## Spike results (2026-12-13)

Checked against Claude Code 2.1.346 and codex-cli 0.173.0:

- **Claude Code.** `claude plugin marketplace add <owner/repo|path> --json` and
  `claude plugin install <plugin>@<marketplace> --json` run without prompting.
  `claude plugin list --json` and `claude plugin uninstall --json` work the same
  way. Plugin commands are namespaced, so `commands/next.md` is
  `/aifirst:next`.
- **Codex.** `codex plugin marketplace add <owner/repo> [--ref <ref>]`,
  `codex plugin add aifirst@<marketplace>`, `codex plugin list --json` and
  `codex plugin remove`. The Codex package carries no replay hook until the
  hook output contract is checked for Codex.
- **npm.** The `aifirst` name is unclaimed on npm, and so is the `@aifirst`
  scope (`@aifirst/content` installs from GitHub, not npm). Creating the npm
  organisation is an owner step.

## Release (planned)

The packages go to readers from a generated `plugins` branch, never from `main`.
After a `v*` tag, the release workflow does this in order:

1. Publish the npm packages.
2. Wait until every pinned tarball downloads.
3. Commit `plugins/` from the tag as the root of the `plugins` branch, tagged
   `plugins/v<version>`.

The repository's marketplace files then point at that branch.
