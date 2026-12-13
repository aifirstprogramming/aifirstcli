#!/usr/bin/env bun
/**
 * Generates the text-only plugin packages in `plugins/`, one folder per catalog.
 *
 * Every package comes from the same skill source as the raw install
 * (`src/skills/content.ts`), rendered in its `package` runtime: it calls
 * `aifirst` on PATH and falls back to `npx -y aifirst@<this version>`. Nothing
 * in a package executes; catalogs reject launchers and binaries, so a package
 * holds only Markdown, JSON, one PNG and the licence (see
 * `test/plugins.test.ts`, which enforces each catalog's rules).
 *
 * | Folder              | Catalog                                   | Holds                      |
 * | ------------------- | ----------------------------------------- | -------------------------- |
 * | `claude/`           | Claude Code, the AI First marketplace     | skill, commands, hooks     |
 * | `claude-directory/` | Anthropic plugin directory                | skill and commands only    |
 * | `codex/`            | Codex marketplace and the OpenAI directory | skill only                 |
 * | `agent/`            | Agent Plugins 1.0 (Copilot CLI, Kiro)     | skill only                 |
 *
 * The release workflow publishes `plugins/` from the tag as the `plugins`
 * branch, once npm serves the pinned version.
 *
 * Usage:
 *   bun scripts/plugins.ts           rewrite plugins/
 *   bun scripts/plugins.ts --check   exit 1 if plugins/ is stale
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import pkg from "../package.json";
import type { SkillRuntime } from "../src/skills/content";
import { SKILL_NAME, commandFiles, npxCommand, skillMarkdown } from "../src/skills/content";
import { REPO } from "../src/version";

const ROOT = join(import.meta.dir, "..");
export const PLUGINS_DIR = join(ROOT, "plugins");
const ICON = join(ROOT, "docs", "brand", "aifirst.png");
const LICENSE = join(ROOT, "LICENSE");

export const PLUGIN_NAME = SKILL_NAME;
export const PLUGIN_VERSION: string = pkg.version;
export const PACKAGES = ["claude", "claude-directory", "codex", "agent"] as const;
export type PackageName = (typeof PACKAGES)[number];

const REPO_URL = `https://github.com/${REPO}`;
const HOMEPAGE = "https://aifirstprogramming.com";
const PRIVACY_URL = `${REPO_URL}/blob/main/PRIVACY.md`;

/** The repository's About line: every listing uses it, so they never drift apart. */
export const DESCRIPTION =
  "Companion for the AI First book series: serves the book's exact Python and Java examples, " +
  "runs them, and tracks your progress through the aifirst CLI.";

const AUTHOR = { name: "AI First Programming", url: HOMEPAGE };
const KEYWORDS = [
  "ai-first",
  "book",
  "learn-to-code",
  "python",
  "java",
  "programming-exercises",
  "education",
];

/** What the CLI can reach, for catalogs that ask (see PRIVACY.md). */
const NETWORK_HOSTS = ["aifirstprogramming.com", "github.com", "api.github.com", "registry.npmjs.org"];

/** Where a package's slash commands are named without the plugin prefix: `/aifirst:next`. */
function pluginCommandName(name: string): string {
  return name.replace(/^aifirst-/, "");
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** Claude Code's replay prompt hook: the CLI on PATH, else the pinned npm package. */
export function replayHookCommand(version = PLUGIN_VERSION): string {
  return `aifirst replay hook || ${npxCommand(version)} replay hook`;
}

function claudeHooks(version: string): string {
  return json({
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: replayHookCommand(version), timeout: 60 }] }],
    },
  });
}

/** Agent Plugins 1.0 manifest (agent-plugins.org), carried by every package. */
function agentPluginJson(version: string): string {
  return json({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: PLUGIN_NAME,
    version,
    description: DESCRIPTION,
    author: AUTHOR,
    homepage: HOMEPAGE,
    repository: REPO_URL,
    license: "Apache-2.0",
    keywords: KEYWORDS,
  });
}

/** The fields Claude Code and the Anthropic directory both read. */
function claudeDirectoryManifest(version: string): Record<string, unknown> {
  return {
    name: PLUGIN_NAME,
    version,
    description: DESCRIPTION,
    author: AUTHOR,
    homepage: HOMEPAGE,
    repository: REPO_URL,
    license: "Apache-2.0",
    keywords: KEYWORDS,
    icon: "./assets/aifirst.png",
    privacyPolicyUrl: PRIVACY_URL,
  };
}

function claudeManifest(version: string): string {
  return json({
    ...claudeDirectoryManifest(version),
    documentationUrl: `${REPO_URL}#readme`,
    supportUrl: `${REPO_URL}/issues`,
    network: { hosts: NETWORK_HOSTS },
  });
}

function codexManifest(version: string): string {
  return json({
    name: PLUGIN_NAME,
    version,
    description: DESCRIPTION,
    author: AUTHOR,
    homepage: HOMEPAGE,
    repository: REPO_URL,
    license: "Apache-2.0",
    keywords: KEYWORDS,
    skills: "./skills/",
    interface: {
      displayName: "AI First",
      shortDescription: "AI First book companion",
      longDescription:
        `${DESCRIPTION} Ask for a book exercise, paste a prompt from the book, or ask what comes next; ` +
        "the skill runs the book's own code and records the exercise only when it ran.",
      developerName: AUTHOR.name,
      category: "Education",
      capabilities: ["Interactive", "Read", "Write"],
      websiteURL: HOMEPAGE,
      defaultPrompt: ["What's my next AI First exercise?"],
      composerIcon: "./assets/aifirst.png",
      logo: "./assets/aifirst.png",
    },
  });
}

function installSection(): string {
  return `## Install the AI First CLI

The plugin runs the \`aifirst\` command-line tool. Install it once:

- **macOS, Linux or WSL:** \`curl -fsSL ${HOMEPAGE}/install.sh | bash\`
- **Windows (PowerShell):** \`irm ${HOMEPAGE}/install.ps1 | iex\`
- **With Node.js 18 or later:** \`npm install -g aifirst\`

If \`aifirst\` isn't installed, the plugin runs the CLI through
\`npx -y aifirst@<version>\` when Node.js is available. Restart your agent after
installing so it finds the new command.`;
}

function readme(name: PackageName, version: string): string {
  const host = {
    claude: "Claude Code",
    "claude-directory": "Claude Code",
    codex: "Codex",
    agent: "GitHub Copilot CLI and other Agent Plugins hosts",
  }[name];
  const hooks =
    name === "claude"
      ? "\n- **A replay hook** that recognises a prompt pasted from the book and attaches the captured answer before Claude replies.\n"
      : "";
  const commands =
    name === "claude" || name === "claude-directory"
      ? "\n- **Slash commands:** `/aifirst:next`, `/aifirst:example <id>` and `/aifirst:progress`."
      : "";
  return `# AI First for ${host}

${DESCRIPTION}

The AI First books print a prompt and the exact code that prompt produces. This
plugin teaches your agent to hand back the book's own answer instead of writing
its own, to run it in your per-book workspace, and to record an exercise only
when it actually ran.

## What you get

- **The AI First skill.** Ask for an exercise ("show me py-2-06"), paste a prompt
  from the book, or ask what comes next.${commands}${hooks}

${name === "claude" ? `## Install the plugin

In Claude Code:

    /plugin install ${PLUGIN_NAME} --marketplace ${REPO}

Or let the CLI do it: \`aifirst init\`.

` : ""}${installSection()}

## Version

Plugin ${version} runs \`aifirst\` ${version} or later.

## More

- What this plugin runs, reads and writes: [REVIEW.md](REVIEW.md)
- Privacy: ${PRIVACY_URL}
- Source and issues: ${REPO_URL}
`;
}

function review(name: PackageName, version: string): string {
  const hook =
    name === "claude"
      ? `- One \`UserPromptSubmit\` hook: \`${replayHookCommand(version)}\`. It checks
  whether your prompt matches a captured book replay and, if so, adds that
  replay as context. It never blocks a prompt.
`
      : "- No hooks.\n";
  return `# Reviewing the AI First plugin

What this plugin runs, reads, writes and sends, for catalog reviewers and
security-minded users.

## What runs

- Nothing in the plugin folder executes; it is Markdown, JSON and one PNG.
- The skill and commands run the \`aifirst\` CLI already on PATH when it is
  version ${version} or later (\`aifirst compat ${version}\` checks), and otherwise
  \`${npxCommand(version)}\`: that exact npm version, published from
  ${REPO_URL} by GitHub Actions with npm provenance.
${hook}
## What it reads

- The AI First book content embedded in the CLI.
- Your progress file under \`~/.aifirst/\`, and exercise files in your per-book
  workspace (\`~/aifirst/py\`, \`~/aifirst/java\`).

## What it writes

- Exercise files in that workspace, and only when you run an exercise. It never
  overwrites a file you changed.
- Your progress file, when an exercise actually ran.
- Packages for an exercise, only after you agree to install them.

## What it sends

- No telemetry, and no AI First server receives anything.
- npm, to download the CLI on first use when it isn't installed.
- Your language's package manager, only for dependencies you approve.

Privacy policy: ${PRIVACY_URL}
`;
}

/** Every file of one package, path relative to the package folder. */
export function packageFiles(name: PackageName, version = PLUGIN_VERSION): Map<string, string | Uint8Array> {
  const replayHook = name === "claude";
  const runtime: SkillRuntime = { kind: "package", version, replayHook };
  const files = new Map<string, string | Uint8Array>();

  files.set(`skills/${SKILL_NAME}/SKILL.md`, skillMarkdown(runtime));
  files.set("plugin.json", agentPluginJson(version));
  files.set("assets/aifirst.png", new Uint8Array(readFileSync(ICON)));
  // LF only: the directory rejects line endings other than LF, and git checks LICENSE out as LF.
  files.set("LICENSE", readFileSync(LICENSE, "utf8").replaceAll("\r\n", "\n"));
  files.set("README.md", readme(name, version));
  files.set("REVIEW.md", review(name, version));

  if (name === "claude" || name === "claude-directory") {
    files.set(
      ".claude-plugin/plugin.json",
      name === "claude" ? claudeManifest(version) : json(claudeDirectoryManifest(version)),
    );
    for (const cmd of commandFiles(runtime)) {
      files.set(`commands/${pluginCommandName(cmd.name)}.md`, cmd.body);
    }
  }
  if (name === "claude") files.set("hooks/hooks.json", claudeHooks(version));
  if (name === "codex") files.set(".codex-plugin/plugin.json", codexManifest(version));
  return files;
}

function packagesIndex(version: string): string {
  return `# AI First plugin packages

Generated by scripts/plugins.ts for version ${version}. Each folder is one
catalog's package; all run the \`aifirst\` CLI, or \`${npxCommand(version)}\` when
it isn't installed.

- [\`claude/\`](claude/): Claude Code (skill, slash commands, replay hook)
- [\`claude-directory/\`](claude-directory/): the Anthropic plugin directory (skill and commands)
- [\`codex/\`](codex/): Codex and the OpenAI plugin directory (skill)
- [\`agent/\`](agent/): Agent Plugins hosts such as GitHub Copilot CLI and Kiro (skill)
`;
}

/** The whole `plugins/` tree, path relative to `plugins/`. */
export function allFiles(version = PLUGIN_VERSION): Map<string, string | Uint8Array> {
  const all = new Map<string, string | Uint8Array>([["README.md", packagesIndex(version)]]);
  for (const name of PACKAGES) {
    for (const [path, body] of packageFiles(name, version)) all.set(`${name}/${path}`, body);
  }
  return all;
}

function listTree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listTree(full));
    else out.push(relative(PLUGINS_DIR, full).replaceAll("\\", "/"));
  }
  return out.sort();
}

function same(a: string | Uint8Array, b: Buffer): boolean {
  return Buffer.compare(typeof a === "string" ? Buffer.from(a) : Buffer.from(a), b) === 0;
}

/**
 * The repository's marketplace files, on main. Both serve packages from the
 * `plugins` branch (scripts/plugins-branch.ts), which the release workflow
 * publishes only once npm serves the version those packages pin.
 */
export const MARKETPLACE_NAME = "aifirst";
export const PLUGINS_BRANCH = "plugins";

export function marketplaceFiles(): Map<string, string> {
  const url = `${REPO_URL}.git`;
  return new Map([
    [
      ".claude-plugin/marketplace.json",
      json({
        name: MARKETPLACE_NAME,
        owner: { name: AUTHOR.name, url: AUTHOR.url },
        description: DESCRIPTION,
        plugins: [
          {
            name: PLUGIN_NAME,
            source: { source: "git-subdir", url, path: "claude", ref: PLUGINS_BRANCH },
            description: DESCRIPTION,
            category: "education",
            tags: ["python", "java", "learning", "book"],
          },
        ],
      }),
    ],
    [
      ".agents/plugins/marketplace.json",
      json({
        name: MARKETPLACE_NAME,
        interface: { displayName: "AI First" },
        plugins: [
          {
            name: PLUGIN_NAME,
            source: { source: "git-subdir", url, path: "./codex", ref: PLUGINS_BRANCH },
            policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
            category: "Education",
          },
        ],
      }),
    ],
  ]);
}

/** Paths that differ between the generator and the committed tree. */
export function staleFiles(): string[] {
  const want = allFiles();
  const have = listTree(PLUGINS_DIR);
  const stale = have.filter((p) => !want.has(p));
  for (const [path, body] of want) {
    const full = join(PLUGINS_DIR, path);
    if (!existsSync(full) || !same(body, readFileSync(full))) stale.push(path);
  }
  for (const [path, body] of marketplaceFiles()) {
    const full = join(ROOT, path);
    if (!existsSync(full) || !same(body, readFileSync(full))) stale.push(`../${path}`);
  }
  return stale.sort();
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const stale = staleFiles();
    if (stale.length > 0) {
      console.error(`plugins/ is stale; run: bun scripts/plugins.ts\n  ${stale.join("\n  ")}`);
      process.exit(1);
    }
    console.log("plugins/ is up to date");
  } else {
    rmSync(PLUGINS_DIR, { recursive: true, force: true });
    for (const [path, body] of allFiles()) {
      const full = join(PLUGINS_DIR, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, body);
    }
    for (const [path, body] of marketplaceFiles()) {
      mkdirSync(dirname(join(ROOT, path)), { recursive: true });
      writeFileSync(join(ROOT, path), body);
    }
    console.log(`wrote plugins/ for ${PLUGIN_VERSION}`);
  }
}
