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

## How `aifirst init` installs it (Codex)

`src/agents/codex.ts` and `src/agents/codexPlugin.ts` follow the same order as
Claude Code:

1. **Plugin already installed** (`[plugins."aifirst@<marketplace>"]` in
   `~/.codex/config.toml` with `enabled` not false):
   - Adopt it, and remove the raw skill folder.
   - If it comes from our marketplace and is older than the CLI, run
     `codex plugin marketplace upgrade aifirst` and `codex plugin add aifirst@aifirst`.
2. **Otherwise**, when `codex` is on PATH and `aifirst` or `npx` is reachable,
   run `codex plugin marketplace add aifirstprogramming/aifirstcli` and
   `codex plugin add aifirst@aifirst`.
3. **If that fails, or with `--no-plugin`**, write the raw skill.

Notes on the Codex route:

- The `/aifirst-*` prompt commands are written to `~/.codex/prompts/` either
  way, because the Codex package carries none.
- The installed version comes from the newest folder under
  `~/.codex/plugins/cache/<marketplace>/aifirst/`.
- Commands run with `CODEX_HOME` set to the managed folder, and time out after
  90 seconds, since Codex can stall fetching a remote marketplace.
- Under a home override the route is off unless `AIFIRST_CODEX_PLUGIN=1`.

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

## npm channel

`scripts/npm-packages.ts` builds the npm packages from the release's own binaries
(nothing is recompiled):

| Package | Holds |
| --- | --- |
| `@aifirstprogramming/cli-{linux,darwin,win32}-{x64,arm64}` | One release binary, selected by npm's `os`/`cpu` |
| `aifirst` | `scripts/npm/aifirst.js`, a dependency-free Node 18+ launcher that runs the platform package and sets `AIFIRST_LAUNCHER` |

None of them has an install script. The `-baseline` (pre-AVX2) and `-musl`
(Alpine) builds stay installer-only.

`AIFIRST_LAUNCHER` is `npm:<version>` for a global install and `npx:<version>`
under npx. It changes how the CLI behaves:

- **`aifirst update`** leaves an npm install to `npm install -g aifirst@latest`.
  Under npx, it explains that the version is pinned by whoever ran npx.
- **`doctor`** says how the CLI was installed.
- **The Claude launcher** runs `npx -y aifirst@<version>` rather than pointing
  into npm's cache.

The `@aifirst` scope belongs to an unrelated organisation, so never publish
anything under it, including `@aifirst/content`, which is only a GitHub
dependency name.

## Release

`.github/workflows/release.yml`, on a `v*` tag:

1. **`release` job.**
   1. Build the npm packages and check `plugins/` at the tag. Both run before
      the GitHub release is created, so a bad set fails before anything is
      public.
   2. Create the release.
   3. Publish the npm packages with trusted publishing and provenance: platform
      packages first, then the wrapper. A version that is already published is
      skipped, so a rerun finishes a partial publish. `scripts/npm-dist-tag.ts`
      picks the dist-tag: `latest`, or `next` for a prerelease once a final
      version exists.
2. **`plugins` job.**
   1. Wait until every pinned tarball downloads.
   2. Run `scripts/plugins-branch.ts --push`, which commits `plugins/` from the
      tag as the root of the `plugins` branch (fast-forward only) and tags it
      `plugins/v<version>`.

Steps 1.3 and 2 run only when the `NPM_PUBLISH` repository variable is set.

The marketplace files on main, `.claude-plugin/marketplace.json` (Claude Code)
and `.agents/plugins/marketplace.json` (Codex), point at the `plugins` branch.
`scripts/plugins.ts` generates them, and they are part of its stale check.

### Owner steps

1. **Done:** the npm org `aifirstprogramming` exists (2026-12-13), and
   `NPM_PUBLISH` is set.
2. **First publish, by hand.** npm can only trust packages that already exist,
   so on the first tag the workflow's npm step fails after the GitHub release
   is created. Then:
   1. Download the release assets
      (`gh release download v<version> -R aifirstprogramming/aifirstcli -D assets`).
   2. Build the packages with
      `bun scripts/npm-packages.ts assets out <version>`.
   3. Publish each folder it prints, in order:
      `npm publish <dir> --access public --tag latest`.
   4. Wait until every package resolves:
      `npm view <package>@<version> version` prints the version. npm answers
      a publish with "being processed" and shows a `0.0.0-stage`
      placeholder until it is done, usually within minutes. On v0.17.0,
      `@aifirstprogramming/cli-win32-x64` stayed in npm review long after the
      other six cleared: no
      email, nothing in `npm stage list`, and publishing again fails with
      E409 "Cannot publish over previously staged version". Nothing can be
      done but wait, or ask npm support.
   5. Re-run the failed jobs. The npm step skips the versions that are already
      published, and the `plugins` job then publishes the branch. A re-run
      started before every package resolves fails again with E404, because
      the workflow tries to publish a package npm doesn't show yet.
3. **Trusted publishing, on the day of the next tag.** A trust configuration
   expires after 48 hours unless a publish uses it. With npm 11.15 or later:

   ```sh
   for p in aifirst @aifirstprogramming/cli-linux-x64 @aifirstprogramming/cli-linux-arm64 \
            @aifirstprogramming/cli-darwin-x64 @aifirstprogramming/cli-darwin-arm64 \
            @aifirstprogramming/cli-win32-x64 @aifirstprogramming/cli-win32-arm64; do
     npm trust github "$p" --repo aifirstprogramming/aifirstcli --file release.yml --allow-publish --yes
     sleep 2
   done
   ```

   Then, for each package, set Settings → Publishing access → "Require
   two-factor authentication and disallow tokens".
