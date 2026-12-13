/**
 * The Codex adapter's plugin route, against a fake `codex` that records its
 * arguments and installs the way Codex does: a `[plugins."id"]` table in
 * config.toml and the package under plugins/cache, both under CODEX_HOME.
 *
 * Nothing here touches a real ~/.codex or a real `codex`.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexAgent } from "../src/agents/codex";
import { codexPlugin } from "../src/agents/codexPlugin";
import { VERSION } from "../src/version";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

let home: string;
let log: string;
const keys = ["AIFIRST_HOME_OVERRIDE", "PATH", "AIFIRST_CODEX_PLUGIN", "AIFIRST_NO_PLUGIN", "FAKE_CODEX_FAIL", "FAKE_CODEX_LOG", "FAKE_CODEX_VERSION"] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

const FAKE_CODEX = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_CODEX_LOG"
if [ "$1 $2" = "plugin add" ]; then
  if [ -n "$FAKE_CODEX_FAIL" ]; then echo "marketplace aifirst not found"; exit 1; fi
  mkdir -p "$CODEX_HOME/plugins/cache/aifirst/aifirst/$FAKE_CODEX_VERSION"
  printf '[plugins."%s"]\\nenabled = true\\n' "$3" > "$CODEX_HOME/config.toml"
fi
if [ "$1 $2" = "plugin remove" ]; then rm -f "$CODEX_HOME/config.toml"; fi
exit 0
`;

const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
const skillFile = () => join(home, ".codex", "skills", "aifirst", "SKILL.md");
const prompt = () => join(home, ".codex", "prompts", "aifirst-next.md");

function preinstalled(id: string, version: string, enabled = true): void {
  mkdirSync(join(home, ".codex", "plugins", "cache", id.split("@")[1]!, "aifirst", version), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), `model = "gpt"\n\n[plugins."${id}"]\nenabled = ${enabled}\n`);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aifirst-codex-plugin-"));
  const bin = join(home, "fake-bin");
  log = join(home, "codex.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(bin, "codex"), FAKE_CODEX);
  writeFileSync(join(bin, "aifirst"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(bin, "codex"), 0o755);
  chmodSync(join(bin, "aifirst"), 0o755);
  process.env.AIFIRST_HOME_OVERRIDE = home;
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.AIFIRST_CODEX_PLUGIN = "1";
  process.env.FAKE_CODEX_LOG = log;
  process.env.FAKE_CODEX_VERSION = VERSION;
  delete process.env.AIFIRST_NO_PLUGIN;
  delete process.env.FAKE_CODEX_FAIL;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

posixOnly("codex adapter, plugin route", () => {
  it("installs the plugin from the AI First marketplace and keeps the prompt commands", async () => {
    const result = await codexAgent.install();
    expect(calls()).toEqual(["plugin marketplace add aifirstprogramming/aifirstcli", "plugin add aifirst@aifirst"]);
    expect(existsSync(skillFile())).toBe(false);
    expect(existsSync(prompt())).toBe(true);
    expect(result.notes?.join(" ")).toContain("aifirst@aifirst plugin");
    expect(await codexAgent.check()).toEqual({ state: "current", version: VERSION, kind: "plugin" });
  });

  it("migrates a raw install: the skill goes, the prompts stay", async () => {
    process.env.AIFIRST_NO_PLUGIN = "1";
    await codexAgent.install();
    expect(existsSync(skillFile())).toBe(true);
    delete process.env.AIFIRST_NO_PLUGIN;
    await codexAgent.install();
    expect(existsSync(skillFile())).toBe(false);
    expect(existsSync(prompt())).toBe(true);
  });

  it("falls back to the raw skill when the plugin can't be installed", async () => {
    process.env.FAKE_CODEX_FAIL = "1";
    const result = await codexAgent.install();
    expect(existsSync(skillFile())).toBe(true);
    expect(result.notes?.[0]).toContain("Plugin install skipped (marketplace aifirst not found)");
    expect(await codexAgent.check()).toEqual({ state: "current", version: VERSION });
  });

  it("adopts a plugin installed from the directory without calling codex", async () => {
    preinstalled("aifirst@openai-curated", VERSION);
    await codexAgent.install();
    expect(calls()).toEqual([]);
    expect(existsSync(skillFile())).toBe(false);
    expect(codexPlugin()).toEqual({ id: "aifirst@openai-curated", version: VERSION });
  });

  it("ignores a disabled plugin", () => {
    preinstalled("aifirst@aifirst", VERSION, false);
    expect(codexPlugin()).toBeUndefined();
  });

  it("updates an older plugin from its own marketplace", async () => {
    preinstalled("aifirst@aifirst", "0.0.1");
    await codexAgent.install();
    expect(calls()).toEqual(["plugin marketplace upgrade aifirst", "plugin add aifirst@aifirst"]);
  });

  it("uninstalls the plugin on remove", async () => {
    await codexAgent.install();
    await codexAgent.remove();
    expect(calls().at(-1)).toBe("plugin remove aifirst@aifirst");
    expect(codexPlugin()).toBeUndefined();
    expect(existsSync(prompt())).toBe(false);
  });
});
