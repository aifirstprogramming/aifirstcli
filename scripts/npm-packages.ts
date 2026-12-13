#!/usr/bin/env bun
/**
 * npm packages made from the release's own binaries. Nothing is compiled: each
 * platform package carries the exact release asset (already checksummed in
 * SHA256SUMS), and the unscoped `aifirst` wrapper carries a small Node launcher
 * (scripts/npm/aifirst.js) that runs it. No install scripts.
 *
 *   bun scripts/npm-packages.ts <artifacts-dir> <out-dir> <version>
 *
 * Prints each package folder in publish order: platform packages first, then the
 * wrapper whose optionalDependencies pin them to the same version.
 *
 * The `-baseline` (pre-AVX2) and `-musl` (Alpine) builds stay installer-only:
 * npm can't pick a package by CPU feature, and its libc selection isn't
 * reliable across the npm versions readers have.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../package.json";

const ROOT = join(import.meta.dir, "..");
const TEMPLATES = join(import.meta.dir, "npm");

/** npm scope for the platform packages. `@aifirst` belongs to an unrelated organisation. */
export const SCOPE = "@aifirstprogramming";
export const WRAPPER = "aifirst";

const COMMON = {
  license: "Apache-2.0",
  homepage: "https://aifirstprogramming.com",
  repository: { type: "git", url: "git+https://github.com/aifirstprogramming/aifirstcli.git" },
  bugs: "https://github.com/aifirstprogramming/aifirstcli/issues",
  author: "AI First Programming",
};

/** Release asset → npm `os`/`cpu`. */
export const NPM_PLATFORMS = [
  { asset: "aifirst-linux-x64", os: "linux", cpu: "x64" },
  { asset: "aifirst-linux-arm64", os: "linux", cpu: "arm64" },
  { asset: "aifirst-darwin-x64", os: "darwin", cpu: "x64" },
  { asset: "aifirst-darwin-arm64", os: "darwin", cpu: "arm64" },
  { asset: "aifirst-windows-x64.exe", os: "win32", cpu: "x64" },
  { asset: "aifirst-windows-arm64.exe", os: "win32", cpu: "arm64" },
] as const;

export function platformPackageName(os: string, cpu: string): string {
  return `${SCOPE}/cli-${os}-${cpu}`;
}

/** Every package name a release publishes, platform packages first. */
export function npmPackageNames(): string[] {
  return [...NPM_PLATFORMS.map((p) => platformPackageName(p.os, p.cpu)), WRAPPER];
}

export interface NpmPackage {
  name: string;
  dir: string;
}

const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

/** LF only, matching how git checks the licence out. */
const license = () => readFileSync(join(ROOT, "LICENSE"), "utf8").replaceAll("\r\n", "\n");

export function buildNpmPackages(artifacts: string, out: string, version: string): NpmPackage[] {
  if (version !== pkg.version) throw new Error(`package.json is ${pkg.version}, not ${version}.`);
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`Output folder ${out} is not empty.`);
  for (const p of NPM_PLATFORMS) {
    if (!existsSync(join(artifacts, p.asset))) throw new Error(`Release asset ${p.asset} is missing from ${artifacts}.`);
  }
  mkdirSync(out, { recursive: true });

  const packages: NpmPackage[] = [];
  for (const p of NPM_PLATFORMS) {
    const name = platformPackageName(p.os, p.cpu);
    const dir = join(out, `cli-${p.os}-${p.cpu}`);
    const exe = p.os === "win32" ? ".exe" : "";
    mkdirSync(join(dir, "bin"), { recursive: true });
    const binary = join(dir, "bin", `aifirst${exe}`);
    copyFileSync(join(artifacts, p.asset), binary);
    chmodSync(binary, 0o755);
    writeFileSync(join(dir, "LICENSE"), license());
    writeFileSync(
      join(dir, "README.md"),
      `# ${name}\n\nThe prebuilt AI First CLI ${version} for ${p.os}-${p.cpu}, from the GitHub release.\n` +
        `Install \`aifirst\` instead; it picks this package for you: \`npm install -g aifirst\`.\n`,
    );
    writeJson(join(dir, "package.json"), {
      name,
      version,
      description: `The AI First CLI binary for ${p.os}-${p.cpu}. Install the aifirst package instead.`,
      ...COMMON,
      os: [p.os],
      cpu: [p.cpu],
      files: ["bin/"],
      preferUnplugged: true,
    });
    packages.push({ name, dir });
  }

  const dir = join(out, WRAPPER);
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(join(TEMPLATES, "aifirst.js"), join(dir, "bin", "aifirst.js"));
  chmodSync(join(dir, "bin", "aifirst.js"), 0o755);
  copyFileSync(join(TEMPLATES, "README.md"), join(dir, "README.md"));
  writeFileSync(join(dir, "LICENSE"), license());
  writeJson(join(dir, "package.json"), {
    name: WRAPPER,
    version,
    description: pkg.description,
    ...COMMON,
    keywords: ["ai-first", "book", "learn-to-code", "python", "java", "claude-code", "codex", "agent-skills"],
    bin: { aifirst: "bin/aifirst.js" },
    files: ["bin/"],
    engines: { node: ">=18" },
    optionalDependencies: Object.fromEntries(packages.map((p) => [p.name, version])),
  });
  packages.push({ name: WRAPPER, dir });
  return packages;
}

if (import.meta.main) {
  const [artifacts, out, version] = process.argv.slice(2);
  if (!artifacts || !out || !version) {
    console.error("usage: bun scripts/npm-packages.ts <artifacts-dir> <out-dir> <version>");
    process.exit(2);
  }
  for (const p of buildNpmPackages(resolve(artifacts), resolve(out), version)) console.log(p.dir);
}
