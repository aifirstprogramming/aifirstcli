/**
 * The Claude adapter's plugin route, against a fake `claude` that records its
 * arguments and installs the way Claude Code does: an entry in
 * `plugins/installed_plugins.json` under CLAUDE_CONFIG_DIR.
 *
 * Nothing here touches a real ~/.claude or a real `claude`.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAgent } from "../src/agents/claude";
import { claudePlugin } from "../src/agents/claudePlugin";
import { claudeEntries } from "../src/permissions";
import { VERSION } from "../src/version";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

let home: string;
let fakeBin: string;
let log: string;
const saved = {
  home: process.env.AIFIRST_HOME_OVERRIDE,
  path: process.env.PATH,
  plugin: process.env.AIFIRST_CLAUDE_PLUGIN,
  noPlugin: process.env.AIFIRST_NO_PLUGIN,
  fail: process.env.FAKE_CLAUDE_FAIL,
  hooks: process.env.FAKE_CLAUDE_HOOKS,
};

/** A `claude` that logs each call and, on `plugin install`, records an install. */
const FAKE_CLAUDE = `#!/usr/bin/env bash
echo "$*" >> "${"$"}FAKE_CLAUDE_LOG"
if [ "$1 $2" = "plugin install" ]; then
  if [ -n "$FAKE_CLAUDE_FAIL" ]; then echo "marketplace not found" >&2; exit 1; fi
  dir="$CLAUDE_CONFIG_DIR/plugins/cache/aifirst/aifirst/$FAKE_CLAUDE_VERSION"
  mkdir -p "$dir"
  if [ "$FAKE_CLAUDE_HOOKS" != "0" ]; then mkdir -p "$dir/hooks"; echo '{}' > "$dir/hooks/hooks.json"; fi
  printf '{"version":2,"plugins":{"%s":[{"scope":"user","installPath":"%s","version":"%s"}]}}' \\
    "$3" "$dir" "$FAKE_CLAUDE_VERSION" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json"
fi
if [ "$1 $2" = "plugin uninstall" ]; then rm -f "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json"; fi
exit 0
`;

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
}

function settings(): Record<string, any> {
  const path = join(home, ".claude", "settings.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function hookCommands(): string[] {
  return (settings().hooks?.UserPromptSubmit ?? []).flatMap((e: any) => e.hooks.map((h: any) => h.command));
}

/** Record an install the way a directory listing does, without the CLI. */
function preinstalled(id: string, opts: { hooks: boolean; version?: string }): void {
  const dir = join(home, ".claude", "plugins", "cache", id);
  mkdirSync(dir, { recursive: true });
  if (opts.hooks) {
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(join(dir, "hooks", "hooks.json"), "{}");
  }
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { [id]: [{ scope: "user", installPath: dir, version: opts.version ?? VERSION }] } }),
  );
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aifirst-plugin-home-"));
  fakeBin = join(home, "fake-bin");
  log = join(home, "claude.log");
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(fakeBin, "claude"), FAKE_CLAUDE);
  chmodSync(join(fakeBin, "claude"), 0o755);
  // The plugin route needs the CLI reachable by name.
  writeFileSync(join(fakeBin, "aifirst"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(fakeBin, "aifirst"), 0o755);

  process.env.AIFIRST_HOME_OVERRIDE = home;
  process.env.PATH = `${fakeBin}:${saved.path}`;
  process.env.AIFIRST_CLAUDE_PLUGIN = "1";
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_VERSION = VERSION;
  delete process.env.AIFIRST_NO_PLUGIN;
  delete process.env.FAKE_CLAUDE_FAIL;
  delete process.env.FAKE_CLAUDE_HOOKS;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const [key, env] of [
    ["home", "AIFIRST_HOME_OVERRIDE"],
    ["path", "PATH"],
    ["plugin", "AIFIRST_CLAUDE_PLUGIN"],
    ["noPlugin", "AIFIRST_NO_PLUGIN"],
    ["fail", "FAKE_CLAUDE_FAIL"],
    ["hooks", "FAKE_CLAUDE_HOOKS"],
  ] as const) {
    const value = saved[key];
    if (value === undefined) delete process.env[env];
    else process.env[env] = value;
  }
});

posixOnly("claude adapter, plugin route", () => {
  it("installs the plugin from the AI First marketplace instead of writing the skill", async () => {
    const result = await claudeAgent.install();
    expect(calls()).toEqual([
      "plugin marketplace add aifirstprogramming/aifirstcli --json",
      "plugin install aifirst@aifirst --json",
    ]);
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(false);
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "aifirst-cli.sh"))).toBe(true);
    expect(hookCommands()).toEqual([]);
    expect(result.notes?.join(" ")).toContain("aifirst@aifirst plugin");
    expect(await claudeAgent.check()).toEqual({ state: "current", version: VERSION, kind: "plugin" });
  });

  it("migrates a raw 0.15 install: the skill files and user-level hook go, the plugin's hook takes over", async () => {
    process.env.AIFIRST_NO_PLUGIN = "1";
    await claudeAgent.install();
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(true);
    expect(hookCommands()).toHaveLength(1);

    delete process.env.AIFIRST_NO_PLUGIN;
    await claudeAgent.install();
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(false);
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "commands"))).toBe(false);
    expect(hookCommands()).toEqual([]);
  });

  it("falls back to the raw skill when the plugin can't be installed", async () => {
    process.env.FAKE_CLAUDE_FAIL = "1";
    const result = await claudeAgent.install();
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(true);
    expect(hookCommands()).toHaveLength(1);
    expect(result.notes?.[0]).toContain("Plugin install skipped (marketplace not found)");
    expect(await claudeAgent.check()).toEqual({ state: "current", version: VERSION });
  });

  it("--no-plugin writes the raw skill without calling claude", async () => {
    process.env.AIFIRST_NO_PLUGIN = "1";
    await claudeAgent.install();
    expect(calls()).toEqual([]);
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(true);
  });

  it("adopts a plugin installed from the directory, and keeps the user-level hook it can't ship", async () => {
    preinstalled("aifirst@synced", { hooks: false });
    await claudeAgent.install();
    expect(calls()).toEqual([]);
    expect(existsSync(join(home, ".claude", "skills", "aifirst", "SKILL.md"))).toBe(false);
    expect(hookCommands()).toHaveLength(1);
    expect(claudePlugin()).toMatchObject({ id: "aifirst@synced", hooks: false });
  });

  it("ignores a plugin the reader disabled", async () => {
    preinstalled("aifirst@synced", { hooks: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "aifirst@synced": false } }));
    expect(claudePlugin()).toBeUndefined();
  });

  it("updates an older plugin from its own marketplace", async () => {
    preinstalled("aifirst@aifirst", { hooks: true, version: "0.0.1" });
    await claudeAgent.install();
    expect(calls()).toEqual(["plugin marketplace update aifirst --json", "plugin update aifirst@aifirst --json"]);
  });

  it("pre-approves bare aifirst commands for the plugin's skill", async () => {
    await claudeAgent.install();
    await claudeAgent.grantPermissions();
    const allow: string[] = settings().permissions.allow;
    for (const entry of claudeEntries()) expect(allow).toContain(entry);
    expect(await claudeAgent.permissionState()).toBe("allowlisted");
  });

  it("uninstalls the plugin on remove", async () => {
    await claudeAgent.install();
    await claudeAgent.remove();
    expect(calls().at(-1)).toBe("plugin uninstall aifirst@aifirst --json");
    expect(claudePlugin()).toBeUndefined();
    expect(existsSync(join(home, ".claude", "skills", "aifirst"))).toBe(false);
  });
});
