/**
 * The AI First plugin in Codex.
 *
 * Codex records a plugin as `[plugins."<plugin>@<marketplace>"]` in
 * `~/.codex/config.toml` (`enabled = false` turns it off) and unpacks it under
 * `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`. A reader may have
 * installed it from the Codex directory or our marketplace without `aifirst
 * init`, so init asks here before writing the raw skill: both would load the
 * skill twice.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compareVersions } from "../content";
import { codex as paths } from "../paths";
import { readIfExists, which } from "./util";

export const CODEX_PLUGIN = "aifirst";
export const CODEX_MARKETPLACE_SOURCE = "aifirstprogramming/aifirstcli";
export const CODEX_MARKETPLACE_NAME = "aifirst";
export const CODEX_PLUGIN_ID = `${CODEX_PLUGIN}@${CODEX_MARKETPLACE_NAME}`;

export interface CodexPluginInstall {
  /** `aifirst@<marketplace>`. */
  id: string;
  version?: string;
}

function config(): Record<string, unknown> | undefined {
  const raw = readIfExists(join(paths.root(), "config.toml"));
  if (raw === undefined) return undefined;
  try {
    return Bun.TOML.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The newest cached version, which is the one Codex loads. */
function cachedVersion(id: string): string | undefined {
  const [plugin, marketplace] = id.split("@");
  const dir = join(paths.root(), "plugins", "cache", marketplace!, plugin!);
  if (!existsSync(dir)) return undefined;
  const versions = readdirSync(dir).filter((v) => /^\d/.test(v));
  return versions.sort((a, b) => compareVersions(b, a))[0];
}

export function codexPlugin(): CodexPluginInstall | undefined {
  const plugins = (config()?.plugins ?? {}) as Record<string, { enabled?: unknown }>;
  const id = Object.keys(plugins).find(
    (key) => key.startsWith(`${CODEX_PLUGIN}@`) && plugins[key]?.enabled !== false,
  );
  return id ? { id, version: cachedVersion(id) } : undefined;
}

/**
 * The `codex` binary to install the plugin with, or undefined when the plugin
 * route is off: the reader opted out (`--no-plugin`), or a home override
 * (tests, sandboxes) is set without `AIFIRST_CODEX_PLUGIN=1`.
 */
export function pluginCodexBin(): string | undefined {
  if (process.env.AIFIRST_NO_PLUGIN === "1") return undefined;
  if (process.env.AIFIRST_HOME_OVERRIDE && process.env.AIFIRST_CODEX_PLUGIN !== "1") return undefined;
  return which("codex");
}

async function codexPluginCommand(bin: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  // Point codex at the home this CLI manages, so a home override holds.
  const env = { ...process.env, CODEX_HOME: paths.root() };
  try {
    const proc = Bun.spawn([bin, "plugin", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env });
    // Codex can stall on a slow marketplace fetch; give up and fall back rather than hang init.
    const timer = setTimeout(() => proc.kill(), 90_000);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    clearTimeout(timer);
    return { ok: proc.exitCode === 0, output: `${stdout}${stderr}`.trim() };
  } catch (e) {
    return { ok: false, output: (e as Error).message };
  }
}

function reason(output: string): string {
  return output.split("\n").map((l) => l.trim()).find(Boolean) ?? "unknown error";
}

/** Add the marketplace and install the plugin. Returns why not when it can't. */
export async function installCodexPlugin(bin: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const added = await codexPluginCommand(bin, ["marketplace", "add", CODEX_MARKETPLACE_SOURCE]);
  // Adding a marketplace that is already there may fail; the install decides.
  const installed = await codexPluginCommand(bin, ["add", CODEX_PLUGIN_ID]);
  if (installed.ok) return { ok: true };
  return { ok: false, reason: reason(added.ok ? installed.output : added.output) };
}

/** Bring our marketplace's copy up to date. A directory install is Codex's to update. */
export async function updateCodexPlugin(bin: string, id: string): Promise<boolean> {
  if (id !== CODEX_PLUGIN_ID) return false;
  const upgraded = await codexPluginCommand(bin, ["marketplace", "upgrade", CODEX_MARKETPLACE_NAME]);
  if (!upgraded.ok) return false;
  return (await codexPluginCommand(bin, ["add", id])).ok;
}

export async function uninstallCodexPlugin(bin: string, id: string): Promise<boolean> {
  return (await codexPluginCommand(bin, ["remove", id])).ok;
}
