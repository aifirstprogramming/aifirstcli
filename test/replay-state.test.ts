import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { resolveContent } from "../src/content";
import type { Content, ReplayOperation, ReplayStep } from "../src/content/types";
import { applyReplayGoBack, authoredReplayState, ReplayStateGuard, replayGoBack } from "../src/learn/replayState";
import { bookOrderCompare } from "../src/exercises";
import { executeReplayAsync, executeReplayOperation } from "../src/replay/executor";
import { seedScaffold } from "./helpers/scaffold";
import { GeneratedFileStore } from "../src/generatedFiles";

let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function operations(step: ReplayStep): ReplayOperation[] {
  return step.replay?.events?.filter((event) => event.type === "operation").map((event) => event.operation)
    ?? step.replay?.operations
    ?? [];
}

describe("authored replay file states", () => {
  test("safely replays a completed Duckling project through its authored states", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-state-"));
    const content = resolveContent().content;
    const step = content.steps.find((candidate) => candidate.id === "py-9-01") as ReplayStep;
    const sourceOperations = operations(step).filter((operation) => operation.type === "write" || operation.type === "edit");
    for (const operation of sourceOperations) expect(executeReplayOperation(operation, root).ok).toBe(true);

    const guard = new ReplayStateGuard(content, step);
    for (const operation of sourceOperations) {
      const decision = guard.decide(operation, root);
      expect(decision.kind, `${operation.type} ${operation.path}`).not.toBe("reject");
      if (decision.kind === "execute") expect(executeReplayOperation(operation, root).ok).toBe(true);
    }
  });

  test("continues safely from an authored intermediate state", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-partial-"));
    const content = resolveContent().content;
    const step = content.steps.find((candidate) => candidate.id === "py-9-01") as ReplayStep;
    const sourceOperations = operations(step).filter((operation) => operation.type === "write" || operation.type === "edit");
    const firstEdit = sourceOperations.findIndex((operation) => operation.type === "edit");
    for (const operation of sourceOperations.slice(0, firstEdit)) executeReplayOperation(operation, root);

    const guard = new ReplayStateGuard(content, step);
    for (const operation of sourceOperations.slice(0, firstEdit)) {
      expect(guard.decide(operation, root).kind).toBe("already-applied");
    }
    expect(guard.decide(sourceOperations[firstEdit]!, root).kind).toBe("execute");
  });

  test("still rejects a learner-modified replay file", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-modified-"));
    const content = resolveContent().content;
    const step = content.steps.find((candidate) => candidate.id === "py-9-01") as ReplayStep;
    const sourceOperations = operations(step).filter((operation) => operation.type === "write" || operation.type === "edit");
    for (const operation of sourceOperations) executeReplayOperation(operation, root);
    appendFileSync(join(root, "level.py"), "\n# learner change\n");

    const levelWrite = sourceOperations.find((operation) => operation.type === "write" && operation.path === "level.py")!;
    expect(new ReplayStateGuard(content, step).decide(levelWrite, root).kind).toBe("reject");
  });

  test("allows a standalone exercise to replace an older exact book checkpoint", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-older-checkpoint-"));
    const content = resolveContent().content;
    const earlier = content.steps.find((candidate) => candidate.id === "py-9-03") as ReplayStep;
    const target = content.steps.find((candidate) => candidate.id === "py-10-02") as ReplayStep;
    seedScaffold(root, earlier, content);

    const guard = new ReplayStateGuard(content, target);
    for (const operation of target.replay!.operations) {
      if (operation.type !== "write" && operation.type !== "edit") continue;
      const decision = guard.decide(operation, root);
      expect(decision.kind, operation.type + " " + operation.path).not.toBe("reject");
      if (decision.kind === "execute") expect(executeReplayOperation(operation, root).ok).toBe(true);
    }
  });

  test("still protects a learner modification to an older book checkpoint", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-older-modified-"));
    const content = resolveContent().content;
    const earlier = content.steps.find((candidate) => candidate.id === "py-9-03") as ReplayStep;
    const target = content.steps.find((candidate) => candidate.id === "py-10-02") as ReplayStep;
    seedScaffold(root, earlier, content);
    appendFileSync(join(root, "assets_gen.py"), "\n# learner change\n");

    const assetsWrite = target.replay!.operations.find(
      (operation): operation is Extract<ReplayOperation, { type: "write" }> =>
        operation.type === "write" && operation.path === "assets_gen.py",
    )!;
    expect(new ReplayStateGuard(content, target).decide(assetsWrite, root).kind).toBe("reject");
  });

  test("repairs a tracked generated file when a corrected edit no longer applies", async () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-corrected-edit-"));
    const previous = {
      id: "old-step",
      exampleId: "old",
      response: "",
      replay: { operations: [{ type: "write", path: "main.py", content: "fixed baseline\n" }] },
    } as unknown as ReplayStep;
    const operation = { type: "edit", path: "main.py", oldText: "fixed", newText: "current" } as const;
    const target = {
      id: "new-step",
      exampleId: "new",
      response: "",
      replay: { initialState: { fromExercise: "old" }, operations: [operation] },
    } as ReplayStep;
    const content = {
      steps: [previous, target],
      examples: [{ id: "old", steps: [previous] }, { id: "new", steps: [target] }],
    } as unknown as Content;
    const file = join(root, "main.py");
    const store = new GeneratedFileStore(join(root, "state"));
    writeFileSync(file, "buggy baseline\n");
    store.record(file);

    const guard = new ReplayStateGuard(content, target, store);
    expect(guard.decide(operation, root)).toEqual({ kind: "replace", path: file, content: "current baseline\n" });

    const result = await executeReplayAsync(target.replay!, root, guard);
    expect(result.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("current baseline\n");
    expect(store.matches(file)).toBe(true);
  });

  test("does not repair a generated file after the learner changes it", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-corrected-owned-"));
    const previous = {
      id: "old-step",
      exampleId: "old",
      response: "",
      replay: { operations: [{ type: "write", path: "main.py", content: "fixed baseline\n" }] },
    } as ReplayStep;
    const operation = { type: "edit", path: "main.py", oldText: "fixed", newText: "current" } as const;
    const target = {
      id: "new-step",
      exampleId: "new",
      response: "",
      replay: { initialState: { fromExercise: "old" }, operations: [operation] },
    } as ReplayStep;
    const content = {
      steps: [previous, target],
      examples: [{ id: "old", steps: [previous] }, { id: "new", steps: [target] }],
    } as unknown as Content;
    const file = join(root, "main.py");
    const store = new GeneratedFileStore(join(root, "state"));
    writeFileSync(file, "buggy baseline\n");
    store.record(file);
    appendFileSync(file, "# learner change\n");

    expect(new ReplayStateGuard(content, target, store).decide(operation, root).kind).toBe("reject");
  });

  test("rejects an unrecognized edit against an unowned file", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-unknown-edit-"));
    const operation = { type: "edit", path: "main.py", oldText: "old", newText: "new" } as const;
    const step = {
      id: "step",
      exampleId: "example",
      response: "",
      replay: { operations: [] },
    } as unknown as ReplayStep;
    const content = {
      steps: [step],
      examples: [{ id: "example", steps: [step] }],
    } as unknown as Content;
    writeFileSync(join(root, "main.py"), "old learner file\n");

    expect(new ReplayStateGuard(content, step).decide(operation, root).kind).toBe("reject");
  });
});

describe("existing duckling files before the replay (py 9.16)", () => {
  test("names the files py-9-01 would write over, and flags the one the reader changed", async () => {
    const { existingProjectFiles } = await import("../src/learn/native");
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-existing-"));
    const content = resolveContent().content;
    const step = content.steps.find((candidate) => candidate.id === "py-9-01") as ReplayStep;
    const guard = new ReplayStateGuard(content, step);
    expect(existingProjectFiles(step, guard, root)).toEqual([]);

    for (const operation of operations(step).filter((candidate) => candidate.type === "write" || candidate.type === "edit")) {
      expect(executeReplayOperation(operation, root).ok).toBe(true);
    }
    const unchanged = existingProjectFiles(step, guard, root);
    expect(unchanged.map((file) => file.shown)).toEqual(["constants.py", "assets_gen.py", "entities.py", "level.py", "main.py"]);
    expect(unchanged.every((file) => !file.edited)).toBe(true);

    appendFileSync(join(root, "main.py"), "\n# my change\n");
    const edited = existingProjectFiles(step, guard, root);
    expect(edited.filter((file) => file.edited).map((file) => file.shown)).toEqual(["main.py"]);
    expect(edited.find((file) => file.shown === "main.py")!.canReplace).toBe(true);
  });

  test("does not flag the files a later step builds on", async () => {
    const { existingProjectFiles } = await import("../src/learn/native");
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-existing-"));
    const content = resolveContent().content;
    const first = content.steps.find((candidate) => candidate.id === "py-9-01") as ReplayStep;
    for (const operation of operations(first).filter((candidate) => candidate.type === "write" || candidate.type === "edit")) {
      expect(executeReplayOperation(operation, root).ok).toBe(true);
    }
    const second = content.steps.find((candidate) => candidate.id === "py-9-02") as ReplayStep;
    expect(existingProjectFiles(second, new ReplayStateGuard(content, second), root)).toEqual([]);
  });
});

describe("going back to an earlier step of a replay-built project (book run 7, java 11.23)", () => {
  function writeProject(at: string, files: Map<string, string>, store?: GeneratedFileStore, owner?: string): void {
    for (const [path, text] of files) {
      const target = join(at, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
      store?.record(target, owner);
    }
  }

  function filesUnder(at: string, skip: string): string[] {
    const found: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (path === skip) continue;
        if (entry.isDirectory()) walk(path);
        else found.push(relative(at, path).split("\\").join("/"));
      }
    };
    walk(at);
    return found.sort();
  }

  test("finds java-11-02's files when java-11-01 runs again, and puts the project back at 11-01", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-go-back-"));
    const workspace = join(root, "workspace");
    const store = new GeneratedFileStore(join(root, "records"));
    const content = resolveContent().content;
    const first = content.steps.find((candidate) => candidate.id === "java-11-01") as ReplayStep;
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    const atFirst = authoredReplayState(content, first);
    const atSecond = authoredReplayState(content, second);
    writeProject(workspace, atSecond, store, "java-11-02");

    const plan = replayGoBack(content, first, workspace, store, bookOrderCompare(content));
    expect(plan.latest).toBe("java-11-02");
    const removed = plan.newer.filter((file) => file.removed).map((file) => file.path);
    expect(removed.some((path) => path.endsWith("/CategoryService.java"))).toBe(true);
    expect(removed.every((path) => !atFirst.has(path))).toBe(true);
    const replaced = plan.newer.filter((file) => !file.removed);
    expect(replaced.length).toBeGreaterThan(0);
    expect(replaced.every((file) => file.from === "java-11-02" && atFirst.get(file.path) !== atSecond.get(file.path))).toBe(true);

    // Going back, then the replay's own writes: exactly java-11-01's project.
    applyReplayGoBack(plan, workspace, first.exampleId, store);
    const guard = new ReplayStateGuard(content, first, store);
    for (const operation of operations(first)) {
      if (operation.type !== "write" && operation.type !== "edit") continue;
      const decision = guard.decide(operation, workspace);
      expect(decision.kind, operation.path).not.toBe("reject");
      if (decision.kind === "execute") expect(executeReplayOperation(operation, workspace).ok).toBe(true);
    }
    expect(filesUnder(workspace, join(workspace, "records"))).toEqual([...atFirst.keys()].sort());
    for (const [path, text] of atFirst) expect(readFileSync(join(workspace, path), "utf8"), path).toBe(text);
  });

  test("recognises the later step's exact files without a record, and never the reader's edits", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-go-back-unrecorded-"));
    const store = new GeneratedFileStore(join(root, "records"));
    const content = resolveContent().content;
    const first = content.steps.find((candidate) => candidate.id === "java-11-01") as ReplayStep;
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    const atSecond = authoredReplayState(content, second);
    const workspace = join(root, "workspace");
    writeProject(workspace, atSecond);
    const service = [...atSecond.keys()].find((path) => path.endsWith("/CategoryService.java"))!;
    appendFileSync(join(workspace, service), "\n// mine\n");

    const plan = replayGoBack(content, first, workspace, store, bookOrderCompare(content));
    expect(plan.newer.length).toBeGreaterThan(0);
    expect(plan.newer.map((file) => file.path)).not.toContain(service);
    // The replay writes these whole: recorded as the book's, so it updates them instead of asking.
    expect(plan.adopt.length).toBe(plan.newer.filter((file) => !file.removed).length);
    applyReplayGoBack(plan, workspace, first.exampleId, store);
    expect(existsSync(join(workspace, service))).toBe(true);
  });

  test("undoing a go-back puts the later steps' files and records back (book run 7, py R.2)", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-go-back-undo-"));
    const workspace = join(root, "workspace");
    const store = new GeneratedFileStore(join(root, "records"));
    const content = resolveContent().content;
    const first = content.steps.find((candidate) => candidate.id === "java-11-01") as ReplayStep;
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    const atSecond = authoredReplayState(content, second);
    writeProject(workspace, atSecond, store, "java-11-02");
    const plan = replayGoBack(content, first, workspace, store, bookOrderCompare(content));
    expect(plan.later).toContain("java-11-02");
    expect(plan.remove.length).toBeGreaterThan(0);

    const undo = applyReplayGoBack(plan, workspace, first.exampleId, store);
    expect(existsSync(join(workspace, plan.remove[0]!))).toBe(false);
    undo();
    for (const [path, text] of atSecond) {
      expect(readFileSync(join(workspace, path), "utf8"), path).toBe(text);
      expect(store.ownerOf(join(workspace, path)), path).toBe("java-11-02");
      expect(store.matches(join(workspace, path)), path).toBe(true);
    }
    // Back where it was: the guard finds the same later files again.
    expect(replayGoBack(content, first, workspace, store, bookOrderCompare(content)).newer).toEqual(plan.newer);
  });

  test("asks nothing when the project is at this step or an earlier one", () => {
    root = mkdtempSync(join(tmpdir(), "aifirst-replay-go-back-none-"));
    const store = new GeneratedFileStore(join(root, "records"));
    const content = resolveContent().content;
    const first = content.steps.find((candidate) => candidate.id === "java-11-01") as ReplayStep;
    const second = content.steps.find((candidate) => candidate.id === "java-11-02") as ReplayStep;
    const workspace = join(root, "workspace");
    writeProject(workspace, authoredReplayState(content, first), store, "java-11-01");
    expect(replayGoBack(content, second, workspace, store, bookOrderCompare(content)).newer).toEqual([]);
    expect(replayGoBack(content, first, workspace, store, bookOrderCompare(content)).newer).toEqual([]);
  });
});

describe("an edited file in a multi-file project (book run 7, py 9.19)", () => {
  const content = resolveContent().content;
  const step = (id: string) => content.steps.find((candidate) => candidate.id === id) as ReplayStep;

  function finishedPy901WithEditedConstants(): void {
    root = mkdtempSync(join(tmpdir(), "aifirst-9-19-"));
    seedScaffold(root, step("py-9-01"), content);
    const constants = join(root, "constants.py");
    writeFileSync(constants, readFileSync(constants, "utf8").replace("PLAYER_SPEED = 180.0", "PLAYER_SPEED = 240.0"));
  }

  test("the guard judges the whole-file writes that will run, so the book's version is offered and Keep is not", async () => {
    const { existingProjectFiles } = await import("../src/learn/native");
    finishedPy901WithEditedConstants();
    const second = step("py-9-02");
    const files = existingProjectFiles(second, new ReplayStateGuard(content, second), root, content);
    // py-9-02 rewrites constants.py and main.py imports its new names, so
    // keeping the reader's copy would break the game.
    expect(files.find((file) => file.shown === "constants.py")).toMatchObject({ edited: true, canReplace: true, canKeep: false });
    expect(files.map((file) => file.shown).sort()).toEqual(["assets_gen.py", "constants.py", "entities.py", "level.py", "main.py"]);
    expect(files.filter((file) => file.edited).map((file) => file.shown)).toEqual(["constants.py"]);
  });

  test("using the book's version leaves every module at py-9-02", () => {
    finishedPy901WithEditedConstants();
    const second = step("py-9-02");
    const guard = new ReplayStateGuard(content, second);
    // The self-contained path the responder picks for this workspace (replayModeFor).
    for (const operation of second.replay!.operations) {
      if (operation.type !== "write") continue;
      // "reject" is the edited constants.py; "Use the book's version" writes it too.
      guard.decide(operation, root);
      expect(executeReplayOperation(operation, root).ok).toBe(true);
    }
    expect(readFileSync(join(root, "constants.py"), "utf8")).toContain("CAUGHT_TEXT_COLOR");
  });

  test("Keep is offered when the step's edit still applies to the reader's version", async () => {
    const { existingProjectFiles } = await import("../src/learn/native");
    root = mkdtempSync(join(tmpdir(), "aifirst-9-19-keep-"));
    const first = {
      id: "ex-1",
      exampleId: "ex-1",
      response: "",
      scaffold: { files: [{ path: "b.txt", content: "b\n" }] },
      replay: { operations: [{ type: "write", path: "a.txt", content: "one\ntwo\n" }, { type: "write", path: "b.txt", content: "b\n" }] },
    } as unknown as ReplayStep;
    const second = {
      id: "ex-2",
      exampleId: "ex-2",
      response: "",
      replay: { initialState: { fromExercise: "ex-1" }, operations: [{ type: "edit", path: "a.txt", oldText: "two", newText: "TWO" }] },
    } as unknown as ReplayStep;
    const synthetic = {
      steps: [first, second],
      examples: [{ id: "ex-1", steps: [first] }, { id: "ex-2", steps: [second] }],
    } as unknown as Content;
    writeFileSync(join(root, "b.txt"), "b\n");
    const guard = new ReplayStateGuard(synthetic, second);

    writeFileSync(join(root, "a.txt"), "ONE\ntwo\n");
    expect(existingProjectFiles(second, guard, root, synthetic)).toEqual([
      { path: join(root, "a.txt"), shown: "a.txt", edited: true, canReplace: true, canKeep: true },
    ]);
    writeFileSync(join(root, "a.txt"), "one\n2\n");
    expect(existingProjectFiles(second, guard, root, synthetic)[0]).toMatchObject({ edited: true, canReplace: true, canKeep: false });
  });
});
