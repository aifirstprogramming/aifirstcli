import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveContent } from "../src/content";
import type { Content, ReplayOperation, ReplayStep } from "../src/content/types";
import { ReplayStateGuard } from "../src/learn/replayState";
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
