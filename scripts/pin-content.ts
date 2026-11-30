#!/usr/bin/env bun
/**
 * Pins @aifirst/content in package.json to the exact commit a content release
 * tag points to.
 *
 * A tag can be moved after the fact, so a commit pin keeps every build of a
 * given CLI commit on the same content. An annotated tag is followed to its
 * commit (the `^{}` line from `git ls-remote`), never pinned by the tag object.
 *
 * Usage:  bun scripts/pin-content.ts <tag>
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CONTENT_REPOSITORY = "https://github.com/aifirstprogramming/aifirstcontent";

/** The commit a tag points to, from `git ls-remote <repo> refs/tags/<tag> refs/tags/<tag>^{}`. */
export function commitForTag(lsRemoteOutput: string, tag: string): string {
  const refs = new Map<string, string>();
  for (const line of lsRemoteOutput.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (sha && ref) refs.set(ref, sha);
  }
  // An annotated tag lists the tag object and, peeled, the commit it names.
  const sha = refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
  if (!sha) throw new Error(`Content tag ${tag} was not found in ${CONTENT_REPOSITORY}.`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Content tag ${tag} resolved to "${sha}", not a full commit hash.`);
  return sha;
}

export function contentPin(commit: string): string {
  return `github:aifirstprogramming/aifirstcontent#${commit}`;
}

if (import.meta.main) {
  const tag = process.argv[2];
  if (!tag) {
    console.error("Usage: bun scripts/pin-content.ts <tag>");
    process.exit(2);
  }
  const listed = Bun.spawnSync(["git", "ls-remote", CONTENT_REPOSITORY, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (listed.exitCode !== 0) {
    console.error(listed.stderr.toString().trim() || `git ls-remote failed for ${tag}`);
    process.exit(1);
  }
  const commit = commitForTag(listed.stdout.toString(), tag);
  const path = join(import.meta.dir, "..", "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  pkg.dependencies["@aifirst/content"] = contentPin(commit);
  writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
  console.log(`Pinned @aifirst/content to ${tag} at ${commit}.`);
}
