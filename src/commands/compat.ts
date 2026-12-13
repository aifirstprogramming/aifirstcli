/**
 * `aifirst compat <version>`: is this CLI new enough for a plugin that needs
 * `<version>`?
 *
 * The plugin packages can't pin which `aifirst` is on PATH, so their skill asks
 * this once per session and falls back to the pinned `npx -y aifirst@<version>`
 * when it fails. A CLI that predates this command answers "unknown command" with
 * a non-zero exit, which the skill reads the same way: too old.
 */

import type { Args } from "../cli";
import { formatFlag } from "../cli";
import { compareVersions } from "../content";
import { CliError, dim, glyph, green, json, out, yellow } from "../output";
import { VERSION } from "../version";

export function compat(args: Args): void {
  const format = formatFlag(args, ["text", "json"]);
  const required = args.positionals[0];
  if (!required || !/^\d+(\.\d+)*([-+].*)?$/.test(required)) {
    throw new CliError("Name the version to check, e.g. aifirst compat 0.16.0", "missing_argument");
  }
  // Prerelease suffixes compare by their numeric core: 0.16.0-rc.2 needs 0.16.0's commands.
  const core = (v: string) => v.replace(/[-+].*$/, "");
  const ok = compareVersions(core(VERSION), core(required)) >= 0;

  if (format === "json") {
    json({ version: VERSION, required, ok });
  } else if (ok) {
    out(`  ${green(glyph.done)} aifirst ${VERSION} ${dim(`(needs ${required})`)}`);
  } else {
    out(`  ${yellow(glyph.todo)} aifirst ${VERSION} is older than ${required}`);
    out(dim(`  ${glyph.arrow} aifirst update`));
  }
  if (!ok) process.exitCode = 1;
}
