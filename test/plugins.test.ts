/**
 * Each catalog's rules for the generated plugin packages (scripts/plugins.ts).
 *
 * These encode what Tracetoon learned getting its plugin through the same
 * catalogs: the Anthropic directory rejected launchers and binaries, a top-level
 * bin/ breaks claude.ai and Cowork installs, the directory holds a skill that
 * names an environment variable, key or URL, or that points to an MCP server or
 * install command the package does not declare, and `npx --prefer-offline` fails
 * with ETARGET right after a release.
 */

import { describe, expect, it } from "bun:test";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  PACKAGES,
  PLUGINS_DIR,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  allFiles,
  packageFiles,
  replayHookCommand,
  staleFiles,
} from "../scripts/plugins";
import { main } from "../src/index";
import { skillMarkdown } from "../src/skills/content";
import { INSTALL_HOST, VERSION } from "../src/version";

const text = (body: string | Uint8Array) => (typeof body === "string" ? body : new TextDecoder().decode(body));

function frontmatter(md: string): Record<string, unknown> {
  const m = md.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) throw new Error("no frontmatter");
  return Bun.YAML.parse(m[1]!) as Record<string, unknown>;
}

it("plugins/ matches the generator (run: bun scripts/plugins.ts)", () => {
  expect(staleFiles()).toEqual([]);
});

describe("every package", () => {
  for (const name of PACKAGES) {
    const files = packageFiles(name);

    it(`${name}: holds only Markdown, JSON, a PNG and the licence`, () => {
      for (const path of files.keys()) {
        const base = path.split("/").pop()!;
        expect({ path, ok: /\.(md|json|png)$/.test(base) || base === "LICENSE" }).toEqual({ path, ok: true });
      }
    });

    it(`${name}: uses LF line endings only`, () => {
      for (const [path, body] of files) {
        if (typeof body === "string") expect({ path, crlf: body.includes("\r") }).toEqual({ path, crlf: false });
      }
    });

    it(`${name}: has no bin/ folder (it stops claude.ai and Cowork installs)`, () => {
      expect([...files.keys()].filter((p) => /(^|\/)bin\//.test(p))).toEqual([]);
    });

    it(`${name}: its skill has strict-YAML frontmatter, a name matching its folder, and stays within 500 lines`, () => {
      const md = text(files.get(`skills/${PLUGIN_NAME}/SKILL.md`)!);
      const meta = frontmatter(md);
      expect(meta.name).toBe(PLUGIN_NAME);
      expect(typeof meta.description).toBe("string");
      expect(String(meta.version)).toBe(PLUGIN_VERSION);
      expect(md.split("\n").length).toBeLessThanOrEqual(500);
    });

    it(`${name}: every npx call is pinned to exactly this version, without --prefer-offline`, () => {
      for (const [path, body] of files) {
        if (!/\.(md|json)$/.test(path)) continue;
        const t = text(body);
        expect({ path, hit: t.includes("--prefer-offline") }).toEqual({ path, hit: false });
        for (const m of t.matchAll(/npx -y ([\w@.<>-]+)/g)) {
          // README tells people what the plugin does in general terms.
          if (m[1] === "aifirst@<version>") continue;
          expect({ path, call: m[1] }).toEqual({ path, call: `aifirst@${PLUGIN_VERSION}` });
        }
      }
    });

    it(`${name}: the skill and commands name no URL, installer or environment variable`, () => {
      for (const [path, body] of files) {
        if (!/^(skills|commands)\//.test(path)) continue;
        // $ARGUMENTS is the slash-command placeholder, not an environment variable.
        const t = text(body).replaceAll("$ARGUMENTS", "");
        expect({ path, url: /https?:\/\//.test(t) }).toEqual({ path, url: false });
        expect({ path, installer: /install\.(sh|ps1)|irm |curl /.test(t) }).toEqual({ path, installer: false });
        expect({ path, env: /\$[A-Z_]{3,}|%[A-Z_]+%|\$env:/.test(t) }).toEqual({ path, env: false });
      }
    });

    it(`${name}: README and REVIEW say what it is and what runs`, () => {
      expect(text(files.get("README.md")!).split(/\s+/).length).toBeGreaterThan(40);
      const reviewDoc = text(files.get("REVIEW.md")!);
      for (const heading of ["## What runs", "## What it reads", "## What it writes", "## What it sends"]) {
        expect(reviewDoc).toContain(heading);
      }
    });

    it(`${name}: carries an Agent Plugins 1.0 manifest at the same version`, () => {
      const manifest = JSON.parse(text(files.get("plugin.json")!));
      expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
      expect(manifest.name).toBe(PLUGIN_NAME);
      expect(manifest.version).toBe(PLUGIN_VERSION);
    });
  }

  it("the committed tree has no symlinks", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((e) => {
        const full = join(dir, e);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) return [full];
        return st.isDirectory() ? walk(full) : [];
      });
    expect(walk(PLUGINS_DIR)).toEqual([]);
  });
});

describe("Claude Code package (AI First marketplace)", () => {
  const files = packageFiles("claude");

  it("ships the replay hook: the CLI on PATH, else the pinned npm package", () => {
    const hooks = JSON.parse(text(files.get("hooks/hooks.json")!));
    expect(Object.keys(hooks.hooks)).toEqual(["UserPromptSubmit"]);
    expect(hooks.hooks.UserPromptSubmit[0].hooks[0].command).toBe(replayHookCommand());
    expect(replayHookCommand()).toBe(`aifirst replay hook || npx -y aifirst@${PLUGIN_VERSION} replay hook`);
  });

  it("names its commands under the plugin namespace", () => {
    expect([...files.keys()].filter((p) => p.startsWith("commands/")).sort()).toEqual([
      "commands/example.md",
      "commands/next.md",
      "commands/progress.md",
    ]);
  });

  it("keeps the replay workflow in its skill", () => {
    expect(text(files.get("skills/aifirst/SKILL.md")!)).toContain("A captured Claude Code replay");
  });
});

describe("Anthropic plugin directory package (unverified publisher)", () => {
  const files = packageFiles("claude-directory");
  const paths = [...files.keys()];

  it("is skill and commands only: no hooks, no MCP server", () => {
    expect(paths.some((p) => /(^|\/)hooks\//.test(p))).toBe(false);
    expect(paths.some((p) => /(^|\/)\.?mcp\.json$/.test(p))).toBe(false);
  });

  it("plugin.json uses only the fields Claude Code reads, plus the listing icon and privacy policy", () => {
    const manifest = JSON.parse(text(files.get(".claude-plugin/plugin.json")!));
    const allowed = new Set([
      "name",
      "version",
      "description",
      "author",
      "homepage",
      "repository",
      "license",
      "keywords",
      "icon",
      "privacyPolicyUrl",
    ]);
    expect(Object.keys(manifest).filter((k) => !allowed.has(k))).toEqual([]);
  });

  it("points to no MCP server or install command it does not declare", () => {
    for (const [path, body] of files) {
      if (!/\.(md|json)$/.test(path)) continue;
      const t = text(body);
      expect({ path, mcp: /\bmcp\b/i.test(t) }).toEqual({ path, mcp: false });
      expect({ path, add: /marketplace add|mcp add|\/plugin install/i.test(t) }).toEqual({ path, add: false });
    }
  });

  it("drops the replay workflow its missing hook would feed", () => {
    expect(text(files.get("skills/aifirst/SKILL.md")!)).not.toContain("captured Claude Code replay");
  });
});

describe("package skill text", () => {
  const md = skillMarkdown({ kind: "package", version: "9.9.9", replayHook: true });

  it("checks the CLI version once and falls back to the pinned npm package", () => {
    expect(md).toContain("aifirst compat 9.9.9");
    expect(md).toContain("npx -y aifirst@9.9.9");
  });

  it("leaves the installer commands to the README", () => {
    expect(md).not.toContain(INSTALL_HOST);
  });

  it("does not change the locally installed skill", () => {
    expect(skillMarkdown()).not.toContain("## Running the CLI");
    expect(skillMarkdown()).toContain(`curl -fsSL ${INSTALL_HOST}/install.sh | bash`);
  });
});

it("every package in the tree is generated at the CLI's own version", () => {
  expect(PLUGIN_VERSION).toBe(VERSION);
  expect(text(allFiles().get("README.md")!)).toContain(`version ${VERSION}`);
});

describe("aifirst compat", () => {
  async function compat(version: string): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    }) as typeof process.stdout.write;
    const saved = process.exitCode;
    process.exitCode = 0;
    try {
      const code = await main(["compat", version, "--format", "json"]);
      return { code, out: lines.join("") };
    } finally {
      process.stdout.write = write;
      process.exitCode = saved ?? 0;
    }
  }

  it("passes for this version and older ones", async () => {
    expect((await compat(VERSION)).code).toBe(0);
    expect((await compat("0.1.0")).code).toBe(0);
    expect(JSON.parse((await compat("0.1.0")).out)).toMatchObject({ version: VERSION, required: "0.1.0", ok: true });
  });

  it("fails for a newer version, so the skill falls back to npx", async () => {
    const r = await compat("999.0.0");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).ok).toBe(false);
  });

  it("compares a prerelease by its numeric core", async () => {
    const [major, minor, patch] = VERSION.split(".").map(Number);
    expect((await compat(`${major}.${minor}.${patch}-rc.3`)).code).toBe(0);
  });
});
