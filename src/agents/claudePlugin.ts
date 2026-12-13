/**
 * Whether Claude Code has the AI First plugin installed and enabled.
 *
 * Claude Code records plugins in `~/.claude/plugins/installed_plugins.json`
 * under `<plugin>@<marketplace>` (a directory listing installs as
 * `aifirst@synced`), and `settings.json` can disable one in `enabledPlugins`.
 * A reader may have installed the plugin from a marketplace or the directory
 * without ever running `aifirst init`, so `init` asks here before writing the
 * raw skill: installing both would load the skill twice.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { claude as paths } from "../paths";
import { readIfExists, which } from "./util";

export const CLAUDE_PLUGIN = "aifirst";

interface Entry {
  installPath?: string;
  version?: string;
}

export interface ClaudePluginInstall {
  /** `aifirst@<marketplace>`. */
  id: string;
  version?: string;
  installPath?: string;
  /** False for the directory package, which may not ship hooks. */
  hooks: boolean;
}

function readJson<T>(path: string): T | undefined {
  const raw = readIfExists(path);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function installedPluginsFile(): string {
  return join(paths.root(), "plugins", "installed_plugins.json");
}

/** Every enabled install of the AI First plugin, newest scope first as Claude lists them. */
export function claudePluginInstalls(): ClaudePluginInstall[] {
  const installed = readJson<{ plugins?: Record<string, Entry[]> }>(installedPluginsFile());
  const enabled =
    readJson<{ enabledPlugins?: Record<string, boolean> }>(join(paths.root(), "settings.json"))?.enabledPlugins ?? {};
  return Object.entries(installed?.plugins ?? {})
    .filter(([id, entries]) => id.startsWith(`${CLAUDE_PLUGIN}@`) && Array.isArray(entries) && entries.length > 0)
    .filter(([id]) => enabled[id] !== false)
    .map(([id, entries]) => {
      const entry = entries[0]!;
      return {
        id,
        version: entry.version,
        installPath: entry.installPath,
        // An entry without an install path can't be inspected; assume the full
        // package, which has the hook.
        hooks: !entry.installPath || existsSync(join(entry.installPath, "hooks", "hooks.json")),
      };
    });
}

export function claudePlugin(): ClaudePluginInstall | undefined {
  return claudePluginInstalls()[0];
}

// ---------------------------------------------------------------------------
// Installing through Claude Code's own plugin commands
// ---------------------------------------------------------------------------

/** The marketplace this repository serves, named in `.claude-plugin/marketplace.json`. */
export const MARKETPLACE_SOURCE = "aifirstprogramming/aifirstcli";
export const MARKETPLACE_NAME = "aifirst";
export const PLUGIN_ID = `${CLAUDE_PLUGIN}@${MARKETPLACE_NAME}`;

/**
 * The `claude` binary to install the plugin with, or undefined when the plugin
 * route is off.
 *
 * It is off when the reader opted out (`--no-plugin`), and under a home override
 * (tests, sandboxes) unless `AIFIRST_CLAUDE_PLUGIN=1` asks for it: there `claude`
 * would otherwise clone a marketplace into a throwaway home.
 */
export function pluginClaudeBin(): string | undefined {
  if (process.env.AIFIRST_NO_PLUGIN === "1") return undefined;
  if (process.env.AIFIRST_HOME_OVERRIDE && process.env.AIFIRST_CLAUDE_PLUGIN !== "1") return undefined;
  return which("claude");
}

/**
 * A plugin can't carry the launcher, so it only works when Claude can reach the
 * CLI by name or through npx. Without either, the raw skill and its launcher
 * are the better install.
 */
export function pluginRuntimeReachable(): boolean {
  return Boolean(which("aifirst") || which("npx"));
}

async function claudePluginCommand(bin: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  // Point claude at the config this CLI manages, so a home override holds.
  const env = { ...process.env, CLAUDE_CONFIG_DIR: paths.root() };
  try {
    const proc = Bun.spawn([bin, "plugin", ...args, "--json"], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env });
    const timer = setTimeout(() => proc.kill(), 120_000);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    clearTimeout(timer);
    return { ok: proc.exitCode === 0, output: `${stdout}${stderr}`.trim() };
  } catch (e) {
    return { ok: false, output: (e as Error).message };
  }
}

/** The readable reason from `claude plugin … --json` output, which ends in one JSON line. */
function reason(output: string): string {
  const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of [...lines].reverse()) {
    try {
      const parsed = JSON.parse(line) as { message?: unknown };
      if (typeof parsed.message === "string") return parsed.message;
    } catch {
      // Not JSON: plain text.
    }
  }
  return lines[0] ?? "unknown error";
}

/** Add the marketplace and install the plugin. Returns why not when it can't. */
export async function installClaudePlugin(bin: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const added = await claudePluginCommand(bin, ["marketplace", "add", MARKETPLACE_SOURCE]);
  // Adding a marketplace that is already there is fine; the install below decides.
  const installed = await claudePluginCommand(bin, ["install", PLUGIN_ID]);
  if (installed.ok) return { ok: true };
  return { ok: false, reason: reason(added.ok ? installed.output : added.output) };
}

export async function uninstallClaudePlugin(bin: string, id: string): Promise<boolean> {
  return (await claudePluginCommand(bin, ["uninstall", id])).ok;
}

/**
 * Bring our marketplace's plugin up to date. Only `@aifirst` installs: a
 * directory install (`@synced`) is updated by Claude Code itself.
 */
export async function updateClaudePlugin(bin: string, id: string): Promise<boolean> {
  if (id !== PLUGIN_ID) return false;
  await claudePluginCommand(bin, ["marketplace", "update", MARKETPLACE_NAME]);
  return (await claudePluginCommand(bin, ["update", id])).ok;
}
