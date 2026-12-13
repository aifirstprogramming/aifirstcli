#!/usr/bin/env bun
/**
 * The npm dist-tag a release publishes to. A final version goes to `latest`. A
 * prerelease goes to `next` once a final version exists; before that it goes to
 * `latest`, so `npx -y aifirst` gets the newest release without anyone moving
 * the tag by hand. Trusted publishing can publish but not change dist-tags
 * afterwards, so the tag is chosen here, at publish time.
 *
 *   bun scripts/npm-dist-tag.ts <version> "$(npm view aifirst versions --json)"
 */

export function npmDistTag(version: string, published: string[]): "latest" | "next" {
  if (!version.includes("-")) return "latest";
  return published.some((v) => !v.includes("-")) ? "next" : "latest";
}

/**
 * Reads `npm view <pkg> versions --json`: an array, or a bare string for one
 * version. A package that doesn't exist yet prints an E404 error object, which
 * means nothing is published. Any other output throws, so a failed lookup never
 * passes for "no final version yet".
 */
export function parsePublished(text: string): string[] {
  const value: unknown = text.trim() ? JSON.parse(text) : undefined;
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  if ((value as { error?: { code?: unknown } } | undefined)?.error?.code === "E404") return [];
  throw new Error("Could not read the published versions from npm view <package> versions --json.");
}

if (import.meta.main) {
  const [version, published] = process.argv.slice(2);
  if (!version) {
    console.error('usage: bun scripts/npm-dist-tag.ts <version> "<npm view versions --json output>"');
    process.exit(2);
  }
  console.log(npmDistTag(version, parsePublished(published ?? "")));
}
