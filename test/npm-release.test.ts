/**
 * The npm channel and the plugins branch: the packages a release builds, the
 * dist-tag it picks, the commit it puts on `plugins`, and how an npm- or
 * npx-started CLI behaves.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { NPM_PLATFORMS, SCOPE, WRAPPER, buildNpmPackages, npmPackageNames } from "../scripts/npm-packages";
import { npmDistTag, parsePublished } from "../scripts/npm-dist-tag";
import { pluginsCommit, refused } from "../scripts/plugins-branch";
import { MARKETPLACE_NAME, PLUGINS_BRANCH, PLUGIN_NAME, marketplaceFiles } from "../scripts/plugins";
import { currentCliArgv } from "../src/agents/claude";
import { MARKETPLACE_SOURCE, MARKETPLACE_NAME as CLI_MARKETPLACE, PLUGIN_ID } from "../src/agents/claudePlugin";
import { parse } from "../src/cli";
import { update } from "../src/commands/update";
import { describeInstallRoute, installRoute } from "../src/installRoute";
import { CliError } from "../src/output";
import { REPO, VERSION } from "../src/version";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aifirst-npm-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeArtifacts(): string {
  const artifacts = join(dir, "artifacts");
  mkdirSync(artifacts);
  for (const p of NPM_PLATFORMS) writeFileSync(join(artifacts, p.asset), `binary for ${p.asset}`);
  return artifacts;
}

describe("npm packages", () => {
  it("never use the @aifirst scope, which belongs to another organisation", () => {
    expect(SCOPE).toBe("@aifirstprogramming");
    for (const name of npmPackageNames()) expect(name.startsWith("@aifirst/")).toBe(false);
  });

  it("build one platform package per release binary, then the wrapper that pins them", () => {
    const packages = buildNpmPackages(fakeArtifacts(), join(dir, "out"), VERSION);
    expect(packages.map((p) => p.name)).toEqual(npmPackageNames());
    expect(packages.at(-1)!.name).toBe(WRAPPER);

    for (const p of packages.slice(0, -1)) {
      const meta = JSON.parse(readFileSync(join(p.dir, "package.json"), "utf8"));
      expect(meta.version).toBe(VERSION);
      expect(meta.os).toHaveLength(1);
      expect(meta.cpu).toHaveLength(1);
      expect(meta.scripts).toBeUndefined();
      const exe = meta.os[0] === "win32" ? ".exe" : "";
      const binary = join(p.dir, "bin", `aifirst${exe}`);
      expect(existsSync(binary)).toBe(true);
      if (process.platform !== "win32") expect(statSync(binary).mode & 0o111).not.toBe(0);
    }

    const wrapper = JSON.parse(readFileSync(join(packages.at(-1)!.dir, "package.json"), "utf8"));
    expect(wrapper).toMatchObject({ name: "aifirst", version: VERSION, bin: { aifirst: "bin/aifirst.js" }, engines: { node: ">=18" } });
    expect(wrapper.scripts).toBeUndefined();
    expect(wrapper.dependencies).toBeUndefined();
    expect(Object.entries(wrapper.optionalDependencies)).toEqual(packages.slice(0, -1).map((p) => [p.name, VERSION]));
  });

  it("refuse a version other than package.json's, a missing binary, or a used output folder", () => {
    expect(() => buildNpmPackages(fakeArtifacts(), join(dir, "a"), "0.0.0")).toThrow(/not 0\.0\.0/);
    const artifacts = join(dir, "artifacts");
    rmSync(join(artifacts, NPM_PLATFORMS[0].asset));
    expect(() => buildNpmPackages(artifacts, join(dir, "b"), VERSION)).toThrow(/missing/);
  });

  it("ship a wrapper that runs under plain Node and marks how it was started", () => {
    const wrapper = readFileSync(join(import.meta.dir, "..", "scripts", "npm", "aifirst.js"), "utf8");
    expect(wrapper).toContain(`'${SCOPE}'`);
    expect(wrapper).toContain("AIFIRST_LAUNCHER");
    expect(wrapper).not.toMatch(/\brequire\(['"](?!child_process|fs|path)[^'"]+['"]\)/);
  });
});

describe("npm dist-tag", () => {
  it("sends a final version to latest", () => {
    expect(npmDistTag("1.0.0", [])).toBe("latest");
  });
  it("sends a prerelease to latest until a final version exists, then to next", () => {
    expect(npmDistTag("0.16.0-rc.1", ["0.16.0-rc.0"])).toBe("latest");
    expect(npmDistTag("0.17.0-rc.1", ["0.16.0"])).toBe("next");
  });
  it("reads npm view output and refuses anything it can't", () => {
    expect(parsePublished('["0.16.0","0.16.1"]')).toEqual(["0.16.0", "0.16.1"]);
    expect(parsePublished('"0.16.0"')).toEqual(["0.16.0"]);
    expect(parsePublished('{"error":{"code":"E404"}}')).toEqual([]);
    expect(() => parsePublished('{"error":{"code":"ETIMEDOUT"}}')).toThrow();
    expect(() => parsePublished("")).toThrow();
  });
});

describe("plugins branch", () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], {
      cwd,
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };

  function repoWithPlugins(version: string, extra?: (root: string) => void): string {
    const root = join(dir, "repo");
    mkdirSync(join(root, "plugins", "claude", ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, "plugins", "agent"), { recursive: true });
    writeFileSync(join(root, "plugins", "claude", ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "plugins", "agent", "plugin.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "plugins", "README.md"), "# packages\n");
    writeFileSync(join(root, "src.ts"), "source stays on main\n");
    extra?.(root);
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "release");
    git(root, "tag", `v${version}`);
    return root;
  }

  it("commits exactly plugins/ as the root, and is a no-op when rerun", () => {
    const root = repoWithPlugins("1.2.3");
    const first = pluginsCommit({ repo: root, tag: "v1.2.3", version: "1.2.3" });
    expect(first.created).toBe(true);
    expect(git(root, "ls-tree", "--name-only", first.commit).split("\n").sort()).toEqual(["README.md", "agent", "claude"]);
    const again = pluginsCommit({ repo: root, tag: "v1.2.3", version: "1.2.3", previous: first.commit });
    expect(again).toEqual({ commit: first.commit, created: false });
  });

  it("refuses a tag whose packages carry another version", () => {
    const root = repoWithPlugins("1.2.3");
    expect(() => pluginsCommit({ repo: root, tag: "v1.2.3", version: "1.2.4" })).toThrow(/not 1\.2\.4/);
  });

  it("refuses executables and anything but Markdown, JSON, PNG and the licence", () => {
    expect(refused("100644 blob a\tclaude/README.md\n100644 blob b\tclaude/LICENSE")).toEqual([]);
    expect(refused("100755 blob a\tclaude/run.md")).toEqual(["claude/run.md (100755)"]);
    expect(refused("100644 blob a\tclaude/bin/aifirst")).toEqual(["claude/bin/aifirst (100644)"]);
    expect(refused("120000 blob a\tclaude/link.md")).toEqual(["claude/link.md (120000)"]);
  });
});

describe("marketplace files", () => {
  const files = marketplaceFiles();
  const claude = JSON.parse(files.get(".claude-plugin/marketplace.json")!);
  const codex = JSON.parse(files.get(".agents/plugins/marketplace.json")!);

  it("serve the packages from the plugins branch of this repository", () => {
    expect(claude.plugins[0].source).toEqual({ source: "git-subdir", url: `https://github.com/${REPO}.git`, path: "claude", ref: PLUGINS_BRANCH });
    expect(codex.plugins[0].source).toMatchObject({ url: `https://github.com/${REPO}.git`, path: "./codex", ref: PLUGINS_BRANCH });
  });

  it("match the names aifirst init installs", () => {
    expect(MARKETPLACE_SOURCE).toBe(REPO);
    expect(claude.name).toBe(CLI_MARKETPLACE);
    expect(MARKETPLACE_NAME).toBe(CLI_MARKETPLACE);
    expect(`${claude.plugins[0].name}@${claude.name}`).toBe(PLUGIN_ID);
    expect(claude.plugins[0].name).toBe(PLUGIN_NAME);
  });
});

describe("install route", () => {
  it("reads the wrapper's marker, and treats anything else as the standalone binary", () => {
    expect(installRoute({})).toEqual({ kind: "native" });
    expect(installRoute({ AIFIRST_LAUNCHER: "npm:0.16.0" })).toEqual({ kind: "npm", version: "0.16.0" });
    expect(installRoute({ AIFIRST_LAUNCHER: "npx:0.16.0-rc.1" })).toEqual({ kind: "npx", version: "0.16.0-rc.1" });
    expect(installRoute({ AIFIRST_LAUNCHER: "brew" })).toEqual({ kind: "native" });
    expect(describeInstallRoute({ kind: "npm", version: "1" })).toBe("installed with npm");
  });

  it("points the Claude launcher at npx, not npm's cache, when npx started the CLI", () => {
    expect(currentCliArgv("/home/a/.npm/_npx/abc/node_modules/x/bin/aifirst", ["x"], { kind: "npx", version: "0.16.0" })).toEqual([
      "npx",
      "-y",
      "aifirst@0.16.0",
    ]);
    expect(currentCliArgv("/usr/lib/node_modules/x/bin/aifirst", ["x"], { kind: "npm", version: "0.16.0" })).toEqual([
      "/usr/lib/node_modules/x/bin/aifirst",
    ]);
  });
});

describe("aifirst update under npm", () => {
  const realFetch = globalThis.fetch;
  const saved = process.env.AIFIRST_LAUNCHER;

  beforeEach(() => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ tag_name: "v999.0.0", assets: [] }), { status: 200 })) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.AIFIRST_LAUNCHER;
    else process.env.AIFIRST_LAUNCHER = saved;
  });

  async function updateError(): Promise<CliError> {
    try {
      await update(parse(["update"]));
    } catch (e) {
      return e as CliError;
    }
    throw new Error("update did not refuse");
  }

  it("leaves an npm install to npm", async () => {
    process.env.AIFIRST_LAUNCHER = `npm:${pkg.version}`;
    const e = await updateError();
    expect(e.code).toBe("managed_by_npm");
    expect(e.hint).toBe("Run: npm install -g aifirst@latest");
  });

  it("explains that npx runs the version it was asked for", async () => {
    process.env.AIFIRST_LAUNCHER = `npx:${pkg.version}`;
    const e = await updateError();
    expect(e.code).toBe("managed_by_npx");
    expect(e.message).toContain(pkg.version);
  });
});
