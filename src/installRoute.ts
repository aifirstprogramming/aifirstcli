/**
 * How this CLI was installed, which decides who may upgrade it.
 *
 * The npm wrapper (scripts/npm/aifirst.js) sets AIFIRST_LAUNCHER to
 * `npm:<version>` for an npm install, or `npx:<version>` when npx started it
 * (a plugin's pinned fallback, or a reader's own `npx aifirst`). Anything else
 * is the standalone binary from the installer, which `aifirst update` replaces
 * in place.
 */

export type InstallRoute =
  | { kind: "native" }
  | { kind: "npm"; version: string }
  | { kind: "npx"; version: string };

export function installRoute(env: Record<string, string | undefined> = process.env): InstallRoute {
  const m = /^(npm|npx):(.+)$/.exec(env.AIFIRST_LAUNCHER ?? "");
  if (!m) return { kind: "native" };
  return { kind: m[1] as "npm" | "npx", version: m[2]! };
}

export const NPM_UPGRADE_COMMAND = "npm install -g aifirst@latest";

export function describeInstallRoute(route: InstallRoute = installRoute()): string {
  switch (route.kind) {
    case "npm":
      return "installed with npm";
    case "npx":
      return `run through npx (aifirst@${route.version})`;
    default:
      return "standalone install";
  }
}
