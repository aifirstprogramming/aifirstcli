/**
 * Claude Code.
 *
 * A skill directory at `~/.claude/skills/<name>/` auto-loads as
 * `<name>@skills-dir` with no registration step. Replay adds one owned prompt
 * hook without disturbing unrelated Claude settings or hooks.
 */

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { claude as paths } from "../paths";
import { installRoute } from "../installRoute";
import type { InstallRoute } from "../installRoute";
import {
  PLUGIN_ID,
  claudePlugin,
  installClaudePlugin,
  pluginClaudeBin,
  pluginRuntimeReachable,
  uninstallClaudePlugin,
  updateClaudePlugin,
} from "./claudePlugin";
import { claudeEntries } from "../permissions";
import { commandFiles, parseSkillVersion, skillMarkdown } from "../skills/content";
import { VERSION } from "../version";
import type { Agent, Detection, InstallResult, PermissionResult, PermissionState, SkillState } from "./types";
import { captureVersion, readIfExists, removeIfExists, which, writeFileTree } from "./util";
import { rmSync } from "node:fs";

const skillFile = () => join(paths.skill(), "SKILL.md");
const commandsDir = () => paths.commands();
const launcherFile = () => join(paths.skill(), "aifirst-cli.sh");
const settingsFile = () => join(paths.root(), "settings.json");
const backupFile = () => join(paths.root(), "settings.json.aifirst-backup");
const LEGACY_REPLAY_HOOK_COMMAND = "aifirst replay hook";
const REPLAY_HOOK_MARKER = "# aifirst-managed-replay-hook-v1";

/** Convert native Windows paths to the form understood by Claude's Git Bash. */
export function bashPath(path: string, platform = process.platform): string {
  const normalized = path.replaceAll("\\", "/");
  if (platform !== "win32") return normalized;
  const drive = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  return drive ? `/${drive[1]!.toLowerCase()}/${drive[2]}` : normalized;
}

/** Quote one argument for the Bash command strings stored in Claude settings. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The compiled binary is self-contained. During source development, preserve
 * the Bun entrypoint too so a generated launcher remains executable.
 */
export function currentCliArgv(
  executable = process.execPath,
  argv = process.argv,
  route: InstallRoute = installRoute(),
): string[] {
  // Under npx the binary sits in npm's cache, which npm may clear; ask npx for
  // the same pinned version instead of naming that path.
  if (route.kind === "npx") return ["npx", "-y", `aifirst@${route.version}`];
  const entry = argv[1];
  const runtime = executable.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? "";
  if (/^bun(?:\.exe)?$/.test(runtime) && entry && /(?:^|[\\/])src[\\/]index\.(?:[cm]?[jt]s)$/.test(entry)) {
    return [executable, resolve(entry)];
  }
  return [executable];
}

export function claudeCliCommand(
  launcher = launcherFile(),
  platform = process.platform,
): string {
  return `bash ${shellQuote(bashPath(launcher, platform))}`;
}

export function launcherScript(
  argv = currentCliArgv(),
  platform = process.platform,
): string {
  const command = argv.map((arg) => shellQuote(bashPath(arg, platform))).join(" ");
  return `#!/usr/bin/env bash\nexec ${command} "$@"\n`;
}

function replayHookCommand(): string {
  return `${claudeCliCommand()} replay hook ${REPLAY_HOOK_MARKER}`;
}

function replayHookEntry(): Record<string, unknown> {
  return { hooks: [{ type: "command", command: replayHookCommand() }] };
}

function isReplayHook(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const hooks = (value as Record<string, unknown>).hooks;
  return Array.isArray(hooks) && hooks.some((hook) =>
    Boolean(
      hook &&
        typeof hook === "object" &&
        typeof (hook as Record<string, unknown>).command === "string" &&
        ((hook as Record<string, unknown>).command === LEGACY_REPLAY_HOOK_COMMAND ||
          ((hook as Record<string, unknown>).command as string).endsWith(` ${REPLAY_HOOK_MARKER}`)),
    ),
  );
}

/**
 * Read `settings.json`, tolerating absence.
 *
 * Returns undefined — distinct from `{}` — when the file exists but cannot be
 * parsed. That case must never be overwritten: it is someone's environment,
 * hooks and model configuration, and clobbering it to add a permission entry
 * would be a catastrophic trade.
 */
export function claudeSettingsPath(): string {
  return settingsFile();
}

/**
 * Change one part of `settings.json`, keeping everything else.
 *
 * Exposed so book mode writes the file the same way permissions do — one backup,
 * and a refusal rather than a clobber when the file cannot be parsed. Returns false
 * when it declined to touch anything.
 */
export function updateClaudeSettings(mutate: (data: Record<string, unknown>) => void): boolean {
  const settings = readSettings();
  if (!settings) return false;
  if (settings.raw !== undefined && !existsSync(backupFile())) {
    writeFileSync(backupFile(), settings.raw);
  }
  mutate(settings.data);
  writeFileTree(settingsFile(), JSON.stringify(settings.data, null, 2) + "\n");
  return true;
}

/** Read one part of `settings.json`; undefined when it is missing or unparseable. */
export function readClaudeSettings(): Record<string, unknown> | undefined {
  return readSettings()?.data;
}

function readSettings(): { data: Record<string, unknown>; raw?: string } | undefined {
  const raw = readIfExists(settingsFile());
  if (raw === undefined) return { data: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return { data: parsed as Record<string, unknown>, raw };
  } catch {
    return undefined;
  }
}

/** The allow entries this install needs: the launcher form, plus bare `aifirst` for the plugin. */
function wantedEntries(): string[] {
  return [...claudeEntries(claudeCliCommand()), ...(claudePlugin() ? claudeEntries() : [])];
}

function currentAllowList(data: Record<string, unknown>): string[] {
  const perms = data.permissions;
  if (!perms || typeof perms !== "object") return [];
  const allow = (perms as Record<string, unknown>).allow;
  return Array.isArray(allow) ? allow.filter((e): e is string => typeof e === "string") : [];
}

function installReplayHook(): boolean {
  return updateClaudeSettings((data) => {
    const hooks = (data.hooks && typeof data.hooks === "object" ? data.hooks : {}) as Record<string, unknown>;
    const prompts = Array.isArray(hooks.UserPromptSubmit) ? hooks.UserPromptSubmit.filter((entry) => !isReplayHook(entry)) : [];
    prompts.push(replayHookEntry());
    data.hooks = { ...hooks, UserPromptSubmit: prompts };
  });
}

function removeReplayHook(): boolean {
  return updateClaudeSettings((data) => {
    const hooks = (data.hooks && typeof data.hooks === "object" ? data.hooks : {}) as Record<string, unknown>;
    const prompts = Array.isArray(hooks.UserPromptSubmit) ? hooks.UserPromptSubmit.filter((entry) => !isReplayHook(entry)) : [];
    if (prompts.length > 0) data.hooks = { ...hooks, UserPromptSubmit: prompts };
    else {
      const rest = { ...hooks };
      delete rest.UserPromptSubmit;
      if (Object.keys(rest).length > 0) data.hooks = rest;
      else delete data.hooks;
    }
  });
}

/**
 * The plugin owns the skill now: take out the raw copy so it doesn't load
 * twice. Keep the launcher, which the permission entries and (for the directory
 * package, which may not ship hooks) the user-level replay hook still use.
 */
function adoptPlugin(id: string, pluginHooks: boolean, notes: string[]): InstallResult {
  const written: string[] = [];
  for (const path of [skillFile(), commandsDir()]) {
    if (existsSync(path)) {
      rmSync(path, { recursive: true, force: true });
      written.push(path);
    }
  }
  written.push(writeFileTree(launcherFile(), launcherScript()));
  if (pluginHooks ? removeReplayHook() : installReplayHook()) written.push(settingsFile());
  return {
    written,
    notes: [
      ...notes,
      `Installed as the ${id} plugin; manage it with /plugin in Claude Code.`,
      pluginHooks ? "The plugin brings the replay prompt hook." : "Installs the replay prompt hook.",
    ],
  };
}

export const claudeAgent: Agent = {
  key: "claude",
  label: "Claude Code",
  target: "~/.claude/skills/aifirst/",

  async detect(): Promise<Detection> {
    const bin = which("claude");
    if (bin) {
      return { installed: true, version: await captureVersion(bin), via: bin };
    }
    // Config without a binary on PATH still means Claude is in use here — the
    // launcher may not be on this shell's PATH.
    if (existsSync(paths.root())) return { installed: true, via: paths.root() };
    return { installed: false };
  },

  async install(): Promise<InstallResult> {
    let plugin = claudePlugin();
    const notes: string[] = [];

    // Prefer Claude Code's own plugin system: it lists, updates and removes the
    // skill like any other plugin. Fall back to the raw skill whenever that
    // route is unavailable, so an offline or older Claude still gets set up.
    if (plugin && plugin.version !== VERSION) {
      const bin = pluginClaudeBin();
      if (bin && (await updateClaudePlugin(bin, plugin.id))) {
        notes.push("Updated the plugin; restart Claude Code to load it.");
        plugin = claudePlugin() ?? plugin;
      }
    }
    if (!plugin) {
      const bin = pluginClaudeBin();
      if (bin && pluginRuntimeReachable()) {
        const result = await installClaudePlugin(bin);
        if (result.ok) plugin = claudePlugin() ?? { id: PLUGIN_ID, hooks: true };
        else notes.push(`Plugin install skipped (${result.reason}); installed the skill directly.`);
      }
    }

    if (plugin) return adoptPlugin(plugin.id, plugin.hooks, notes);

    const cliCommand = claudeCliCommand();
    const written = [
      writeFileTree(launcherFile(), launcherScript()),
      writeFileTree(skillFile(), skillMarkdown(cliCommand)),
    ];
    for (const cmd of commandFiles(cliCommand)) {
      written.push(writeFileTree(join(paths.commands(), `${cmd.name}.md`), cmd.body));
    }
    if (installReplayHook()) written.push(settingsFile());
    return {
      written,
      notes: [
        ...notes,
        "Loads as aifirst@skills-dir in your next Claude Code session.",
        "Installs the replay prompt hook.",
      ],
    };
  },

  async check(): Promise<SkillState> {
    const plugin = claudePlugin();
    if (plugin) {
      const version = plugin.version ?? "unknown";
      return version === VERSION
        ? { state: "current", version, kind: "plugin" }
        : { state: "drift", version, expected: VERSION, kind: "plugin" };
    }
    const text = readIfExists(skillFile());
    if (!text) return { state: "missing" };
    const version = parseSkillVersion(text);
    return version === VERSION ? { state: "current", version } : { state: "drift", version, expected: VERSION };
  },

  async remove(): Promise<string[]> {
    const removed: string[] = [];
    const plugin = claudePlugin();
    const bin = plugin ? pluginClaudeBin() ?? which("claude") : undefined;
    if (plugin && bin && (await uninstallClaudePlugin(bin, plugin.id))) removed.push(plugin.id);
    removed.push(...removeIfExists(paths.skill()));
    if (removeReplayHook()) removed.push(settingsFile());
    return removed;
  },

  permissionTarget: "~/.claude/settings.json",

  async grantPermissions(): Promise<PermissionResult> {
    const settings = readSettings();
    if (!settings) {
      return {
        state: "missing",
        changed: [],
        notes: [
          `${settingsFile()} could not be parsed, so it was left untouched. ` +
            `Add these to permissions.allow yourself: ${claudeEntries(claudeCliCommand()).join(", ")}`,
        ],
      };
    }

    const existing = currentAllowList(settings.data);
    const plugin = Boolean(claudePlugin());
    // Bare `aifirst` entries are legacy for the raw skill, which calls the
    // launcher, but the plugin's skill calls `aifirst` by name.
    const legacy = new Set(plugin ? [] : claudeEntries());
    const wanted = wantedEntries();
    const kept = existing.filter((entry) => !legacy.has(entry));
    const missing = wanted.filter((entry) => !kept.includes(entry));
    const next = [...kept, ...missing];
    const replaced = existing.length - kept.length;
    if (next.length === existing.length && next.every((entry, i) => entry === existing[i])) {
      return { state: "allowlisted", changed: [] };
    }

    // Keep a copy of whatever was there before the first modification, so a
    // learner (or we) can always get back to it.
    if (settings.raw !== undefined && !existsSync(backupFile())) {
      writeFileSync(backupFile(), settings.raw);
    }

    const permissions = {
      ...((settings.data.permissions as Record<string, unknown>) ?? {}),
      allow: next,
    };
    writeFileTree(settingsFile(), JSON.stringify({ ...settings.data, permissions }, null, 2) + "\n");

    return {
      state: "allowlisted",
      changed: [settingsFile()],
      notes: [
        `Added ${missing.length} permission entr${missing.length === 1 ? "y" : "ies"}` +
          `${replaced > 0 ? ` and replaced ${replaced} legacy entr${replaced === 1 ? "y" : "ies"}` : ""}.`,
      ],
    };
  },

  async permissionState(): Promise<PermissionState> {
    const settings = readSettings();
    if (!settings) return "missing";
    const existing = currentAllowList(settings.data);
    return wantedEntries().every((e) => existing.includes(e)) ? "allowlisted" : "missing";
  },

  async revokePermissions(): Promise<string[]> {
    const settings = readSettings();
    if (!settings) return [];
    const existing = currentAllowList(settings.data);
    const ours = new Set([...claudeEntries(), ...claudeEntries(claudeCliCommand())]);
    const kept = existing.filter((e) => !ours.has(e));
    if (kept.length === existing.length) return [];

    const permissions = {
      ...((settings.data.permissions as Record<string, unknown>) ?? {}),
      allow: kept,
    };
    writeFileTree(settingsFile(), JSON.stringify({ ...settings.data, permissions }, null, 2) + "\n");
    return [settingsFile()];
  },
};
