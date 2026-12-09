/**
 * Re-running setup changes nothing it does not need to (book run py 8.9,
 * java ch10): config.json and progress.json are written only on change, and
 * `aifirst --help` prints help.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { recordPack } from "../src/log/progress";
import { read as readConfig, setBook, setPermissionsOptOut } from "../src/config";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-setup-rerun-"));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

async function aifirst(args: string[]): Promise<{ stdout: string; code: number }> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    cwd: sandbox,
    env: {
      ...process.env,
      // No AI tools on PATH: setup prepares only the built-in learner.
      PATH: dirname(process.execPath),
      AIFIRST_STATE_DIR: join(sandbox, "state"),
      AIFIRST_HOME_OVERRIDE: join(sandbox, "home"),
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  return { stdout, code: proc.exitCode ?? 0 };
}

describe("setup writes only on change", () => {
  it("does not rewrite config.json or progress.json on a re-run", async () => {
    await aifirst(["book", "py"]);
    expect((await aifirst(["init", "--yes", "--format", "json"])).code).toBe(0);
    const config = join(sandbox, "state", "config.json");
    const progress = join(sandbox, "state", "progress.json");
    const before = [statSync(config).mtimeMs, statSync(progress).mtimeMs];
    await Bun.sleep(30);
    expect((await aifirst(["init", "--yes", "--format", "json"])).code).toBe(0);
    expect([statSync(config).mtimeMs, statSync(progress).mtimeMs]).toEqual(before);
  });

  it("skips no-op writes in the setters", async () => {
    const config = join(sandbox, "config.json");
    const progress = join(sandbox, "progress.json");
    setBook("ai-first-python-programming", config);
    setPermissionsOptOut(false, config);
    recordPack("1.0.0", progress);
    const before = [statSync(config).mtimeMs, statSync(progress).mtimeMs];
    await Bun.sleep(30);
    setBook("ai-first-python-programming", config);
    setPermissionsOptOut(false, config);
    recordPack("1.0.0", progress);
    expect([statSync(config).mtimeMs, statSync(progress).mtimeMs]).toEqual(before);
    setBook("ai-first-java-programming", config);
    expect(readConfig(config).book).toBe("ai-first-java-programming");
  });
});

describe("--help", () => {
  it("prints the command list", async () => {
    const r = await aifirst(["--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("aifirst next --run");
  });
});
