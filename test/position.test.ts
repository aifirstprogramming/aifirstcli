import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveContent } from "../src/content";
import { bookOrderCompare, bookOrdered, resume } from "../src/exercises";
import { mark, read } from "../src/log/progress";

/**
 * Where a learner *is* and what they have *finished* are different questions.
 *
 * `next` used to answer the second: it returned the earliest unfinished exercise,
 * so someone working through chapter 7 was handed a chapter 2 exercise every time
 * they asked what was next. Holding their place would have meant skipping the forty
 * exercises in between, which is a claim about those exercises and goes in the
 * ledger. A bookmark says nothing about them.
 *
 * NOTE: `next` now auto-runs in bare-mode, so `nextId` returns the exercise that
 * was *after* the one that was run. Each test accounts for this.
 */

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "aifirst-pos-"));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

async function aifirst(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    cwd: sandbox,
    env: {
      ...process.env,
      AIFIRST_STATE_DIR: join(sandbox, "state"),
      AIFIRST_HOME_OVERRIDE: join(sandbox, "home"),
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  await proc.exited;
  return { stdout, stderr, code: proc.exitCode ?? 0 };
}

/**
 * Return the exercise ID that `next` would show BEFORE running it.
 *
 * Because `next` now auto-runs, we read the `next` field from the JSON
 * (which contains the *next* exercise after the one that was run), then
 * step back to find the one that was actually returned.
 */
const nextId = async (extra: string[] = []): Promise<string> => {
  const r = await aifirst(["next", "--format", "json", ...extra]);
  const data = JSON.parse(r.stdout);
  // In bare-mode, `next` is the exercise AFTER the one that was run.
  // The exercise that was returned is in `exerciseId`.
  return data.exerciseId;
};

describe("the bookmark", () => {
  beforeEach(async () => {
    await aifirst(["book", "py"]);
  });

  it("advances as exercises are recorded, so next continues the chapter", async () => {
    await aifirst(["done", "py-1-01"]);
    await aifirst(["done", "py-7-01"]);
    await aifirst(["done", "py-7-02"]);

    // The reported bug: this returned py-2-08.
    expect(await nextId()).toBe("py-7-03");
  });

  it("says how many earlier exercises it passed over", async () => {
    await aifirst(["done", "py-7-01"]);
    // next only shows the exercise after the bookmark, and counts the gaps behind it.
    const r = await aifirst(["next", "--format", "json"]);
    const out = JSON.parse(r.stdout);
    expect(out.next.id).toBe("py-7-02");
    expect(out.earlierUnfinished).toBeGreaterThan(0);
    expect(out.recorded).toBe(false);
  });

  it("still offers the gaps when asked", async () => {
    await aifirst(["done", "py-7-01"]);
    expect(await nextId(["--earliest"])).toBe("py-1-01");
  });

  it("only moves forward on its own", async () => {
    await aifirst(["done", "py-7-01"]);
    // Going back to fill in an earlier exercise must not drag the bookmark back.
    await aifirst(["done", "py-1-01"]);
    const at = JSON.parse((await aifirst(["at", "--format", "json"])).stdout);
    expect(at.position).toBe("py-7-01");
  });

  it("moves where told, in either direction", async () => {
    await aifirst(["done", "py-7-01"]);
    await aifirst(["at", "py-5-01"]);
    expect(await nextId()).toBe("py-5-01");
  });

  it("clears back to strict order", async () => {
    await aifirst(["done", "py-7-01"]);
    await aifirst(["at", "--clear"]);
    expect(await nextId()).toBe("py-1-01");
  });

  it("falls back rather than claiming the book is finished", async () => {
    // Test selection directly: the final Python exercise opens a persistent
    // pygame editor, so an integration run would wait for the reader to close it.
    const { content } = resolveContent();
    const book = content.books.find((candidate) => candidate.tag === "py")!;
    const last = book.sections.flatMap((section) => section.chapters)
      .flatMap((chapter) => chapter.examples)
      .at(-1)!;
    const result = resume(
      content,
      { version: 1, exercises: {}, position: last.id },
      { kind: "book", book },
    );
    expect(result.example?.id).toBe(last.id);
  });

  it("is not a completion — it records nothing", async () => {
    await aifirst(["at", "py-7-03"]);
    const progress = JSON.parse((await aifirst(["progress", "--format", "json"])).stdout);
    expect(progress.overall.done).toBe(0);
    expect(progress.overall.skipped).toBe(0);
  });

  it("survives being written and read back", async () => {
    await aifirst(["at", "py-6-01"]);
    const at = JSON.parse((await aifirst(["at", "--format", "json"])).stdout);
    expect(at.position).toBe("py-6-01");
  });
});

describe("book order", () => {
  const { content } = resolveContent();
  const scopeFor = (tag: string) => ({ kind: "book" as const, book: content.books.find((b) => b.tag === tag)! });
  const done = (...ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, { status: "done" as const, at: "2026-12-05T00:00:00.000Z", via: "self" as const }]));

  it("lists an exercise added later where the book puts it", () => {
    const ids = bookOrdered(content).map((example) => example.id);
    expect(ids.indexOf("py-6-08")).toBeGreaterThan(ids.indexOf("py-6-03"));
    expect(ids.indexOf("py-6-08")).toBeLessThan(ids.indexOf("py-6-04"));
    expect(ids.indexOf("java-9-10")).toBe(ids.indexOf("java-9-07") + 1);
  });

  it("continues from py-6-03 to py-6-08, not py-6-04", () => {
    const result = resume(
      content,
      { version: 1, exercises: done("py-6-01", "py-6-02", "py-6-03"), position: "py-6-03" },
      scopeFor("py"),
    );
    expect(result.example?.id).toBe("py-6-08");
  });

  it("continues from java-9-07 to java-9-10", () => {
    const result = resume(
      content,
      { version: 1, exercises: done("java-9-07"), position: "java-9-07" },
      scopeFor("java"),
    );
    expect(result.example?.id).toBe("java-9-10");
  });

  it("counts an exercise skipped over in book order as earlier and unfinished", () => {
    // py-6-04 is after py-6-08 in the book, so finishing it passes py-6-08 by.
    const result = resume(
      content,
      { version: 1, exercises: done("py-6-01", "py-6-02", "py-6-03", "py-6-04"), position: "py-6-04" },
      scopeFor("py"),
    );
    expect(result.example?.id).toBe("py-6-05");
    expect(result.earlierUnfinished).toBeGreaterThan(0);
  });

  it("orders ids by the book for the bookmark", () => {
    const compare = bookOrderCompare(content);
    expect(compare("py-6-08", "py-6-04")).toBeLessThan(0);
    expect(compare("java-9-10", "java-9-08")).toBeLessThan(0);
    expect(compare("py-6-01", "py-6-01")).toBe(0);
  });

  it("moves the bookmark forward in book order when an exercise is completed", () => {
    const path = join(sandbox, "progress.json");
    mark("py-6-04", { path });
    // py-6-08 has a higher id but comes earlier in the book: no move.
    mark("py-6-08", { path });
    expect(read(path).position).toBe("py-6-04");
  });
});
