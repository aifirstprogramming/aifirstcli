import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { Content, Replay, ReplayOperation, ReplayStep } from "../content/types";
import { GeneratedFileStore } from "../generatedFiles";

interface AuthoredTransition {
  before: Set<string>;
  after: Set<string>;
  afterOrLater: Set<string>;
}

export type ReplayFileDecision =
  | { kind: "execute" }
  | { kind: "replace"; path: string; content: string }
  | { kind: "already-applied"; path: string }
  | { kind: "reject"; path: string };

function operationKey(operation: Extract<ReplayOperation, { type: "write" | "edit" }>): string {
  return operation.type === "write"
    ? JSON.stringify(["write", operation.path, operation.content])
    : JSON.stringify(["edit", operation.path, operation.oldText, operation.newText, operation.replaceAll === true]);
}

function replaySequences(replay: Replay | undefined): ReplayOperation[][] {
  if (!replay) return [];
  const canonical = replay.events?.length
    ? replay.events.filter((event) => event.type === "operation").map((event) => event.operation)
    : replay.operations;
  return [
    canonical,
    ...(replay.workflow?.variants ?? []).map((variant) =>
      variant.events?.length
        ? variant.events.filter((event) => event.type === "operation").map((event) => event.operation)
        : variant.operations,
    ),
  ];
}

export function applyKnownEdit(current: string, operation: Extract<ReplayOperation, { type: "edit" }>): string | undefined {
  if (!current.includes(operation.oldText)) return undefined;
  if (!operation.replaceAll && current.indexOf(operation.oldText) !== current.lastIndexOf(operation.oldText)) return undefined;
  return operation.replaceAll
    ? current.split(operation.oldText).join(operation.newText)
    : current.replace(operation.oldText, operation.newText);
}

function cloneState(state: Map<string, string>): Map<string, string> {
  return new Map(state);
}

function stepForExercise(content: Content, exerciseId: string): ReplayStep | undefined {
  return content.examples.find((example) => example.id === exerciseId)?.steps.at(-1) as ReplayStep | undefined;
}

function finalStates(
  content: Content,
  step: ReplayStep,
  memo: Map<string, Map<string, string>[]>,
  visiting: Set<string>,
): Map<string, string>[] {
  const cached = memo.get(step.id);
  if (cached) return cached.map(cloneState);
  if (visiting.has(step.id)) return [new Map()];
  visiting.add(step.id);

  const predecessorId = step.replay?.initialState?.fromExercise;
  const predecessor = predecessorId ? stepForExercise(content, predecessorId) : undefined;
  const initial = predecessor ? finalStates(content, predecessor, memo, visiting) : [new Map<string, string>()];
  const sequences = replaySequences(step.replay);
  const output: Map<string, string>[] = [];

  for (const base of initial) {
    for (const sequence of sequences.length > 0 ? sequences : [[]]) {
      const state = cloneState(base);
      for (const operation of sequence) {
        if (operation.type === "write") {
          state.set(operation.path, operation.content);
        } else if (operation.type === "edit") {
          const current = state.get(operation.path);
          if (current === undefined) continue;
          const next = applyKnownEdit(current, operation);
          if (next !== undefined) state.set(operation.path, next);
        }
      }
      output.push(state);
    }
  }

  visiting.delete(step.id);
  memo.set(step.id, output.map(cloneState));
  return output;
}

function buildTransitions(content: Content, step: ReplayStep): Map<string, AuthoredTransition> {
  const transitions = new Map<string, AuthoredTransition>();
  const memo = new Map<string, Map<string, string>[]>();
  const predecessorId = step.replay?.initialState?.fromExercise;
  const predecessor = predecessorId ? stepForExercise(content, predecessorId) : undefined;
  const initial = predecessor ? finalStates(content, predecessor, memo, new Set()) : [new Map<string, string>()];

  for (const base of initial) {
    for (const sequence of replaySequences(step.replay)) {
      const state = cloneState(base);
      const records: Array<{
        key: string;
        path: string;
        before?: string;
        after: string;
        sequenceIndex: number;
      }> = [];

      sequence.forEach((operation, sequenceIndex) => {
        if (operation.type !== "write" && operation.type !== "edit") return;
        const before = state.get(operation.path);
        const after = operation.type === "write"
          ? operation.content
          : before === undefined
            ? undefined
            : applyKnownEdit(before, operation);
        if (after === undefined) return;
        state.set(operation.path, after);
        records.push({ key: operationKey(operation), path: operation.path, before, after, sequenceIndex });
      });

      for (const record of records) {
        const transition = transitions.get(record.key) ?? {
          before: new Set<string>(),
          after: new Set<string>(),
          afterOrLater: new Set<string>(),
        };
        if (record.before !== undefined) transition.before.add(record.before);
        transition.after.add(record.after);
        transition.afterOrLater.add(record.after);
        for (const later of records) {
          if (later.path === record.path && later.sequenceIndex > record.sequenceIndex) {
            transition.afterOrLater.add(later.after);
          }
        }
        transitions.set(record.key, transition);
      }
    }
  }

  return transitions;
}

function targetInside(root: string, path: string): string {
  if (isAbsolute(path)) throw new Error(`Replay path must be relative: ${path}`);
  const target = resolve(root, path);
  const remainder = relative(resolve(root), target);
  if (remainder === ".." || remainder.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(remainder)) {
    throw new Error(`Replay path escapes the workspace: ${path}`);
  }
  return target;
}

/** Authorizes authored checkpoints and unchanged files recorded as AI First output. */
export class ReplayStateGuard {
  private readonly transitions: Map<string, AuthoredTransition>;
  private readonly authoredStates = new Map<string, Set<string>>();
  /** The book's versions of each file when the step starts (its predecessor's results). */
  private readonly initialStates = new Map<string, Set<string>>();
  private readonly owner: string | undefined;

  constructor(
    content: Content,
    step: ReplayStep,
    private readonly generatedFiles = new GeneratedFileStore(),
  ) {
    this.owner = step.exampleId;
    this.transitions = buildTransitions(content, step);
    const memo = new Map<string, Map<string, string>[]>();
    const predecessorId = step.replay?.initialState?.fromExercise;
    const predecessor = predecessorId ? stepForExercise(content, predecessorId) : undefined;
    for (const state of predecessor ? finalStates(content, predecessor, memo, new Set()) : []) {
      for (const [path, value] of state) {
        const values = this.initialStates.get(path) ?? new Set<string>();
        values.add(value);
        this.initialStates.set(path, values);
      }
    }
    const visited = new Set<string>();
    let current: ReplayStep | undefined = step;
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      for (const state of finalStates(content, current, memo, new Set())) {
        for (const [path, value] of state) {
          const values = this.authoredStates.get(path) ?? new Set<string>();
          values.add(value);
          this.authoredStates.set(path, values);
        }
      }
      const predecessorId: string | undefined = current.replay?.initialState?.fromExercise;
      current = predecessorId ? stepForExercise(content, predecessorId) : undefined;
    }
  }

  /** The book's versions of a workspace-relative file before this step; empty when the step introduces it. */
  initialContents(path: string): ReadonlySet<string> {
    return this.initialStates.get(path) ?? new Set();
  }

  record(path: string): void {
    // Owned by the exercise, so Run can find the file this replay wrote and run
    // that one instead of writing a second copy under another name.
    this.generatedFiles.record(path, this.owner);
  }

  decide(operation: Extract<ReplayOperation, { type: "write" | "edit" }>, root: string): ReplayFileDecision {
    const path = targetInside(root, operation.path);
    if (!existsSync(path)) return operation.type === "write" ? { kind: "execute" } : { kind: "reject", path };

    const current = readFileSync(path, "utf8");
    const transition = this.transitions.get(operationKey(operation));
    if (transition?.afterOrLater.has(current)) {
      if (operation.type === "write" && current !== operation.content) return { kind: "execute" };
      return { kind: "already-applied", path };
    }
    if (transition?.before.has(current)) return { kind: "execute" };

    if (this.generatedFiles.matches(path)) {
      if (operation.type === "write") return { kind: "execute" };
      if (transition?.after.size === 1) {
        return { kind: "replace", path, content: transition.after.values().next().value! };
      }
      if (!transition) return { kind: "execute" };
      return { kind: "reject", path };
    }

    if (!transition && operation.type === "write") {
      if (current === operation.content) return { kind: "already-applied", path };
      return this.authoredStates.get(operation.path)?.has(current)
        ? { kind: "execute" }
        : { kind: "reject", path };
    }
    if (!transition) {
      return this.authoredStates.get(operation.path)?.has(current)
        ? { kind: "execute" }
        : { kind: "reject", path };
    }
    return { kind: "reject", path };
  }
}

/** The files a replay-built project has after `step`, as the book's sessions leave them, by workspace-relative path. */
export function authoredReplayState(content: Content, step: ReplayStep): Map<string, string> {
  return finalStates(content, step, new Map(), new Set())[0] ?? new Map();
}

/** A file of a replay-built project that a later exercise of it wrote. */
export interface LaterProjectFile {
  /** Workspace-relative, as the replays name it. */
  path: string;
  /** The later exercise whose version the file holds. */
  from: string;
  /** Going back deletes it: the project does not have it yet at this step. */
  removed?: boolean;
  /** For a removed file, the exercise that first adds it, when `from` is not that one. */
  addedBy?: string;
}

/** What going back to an earlier step of a replay-built project changes before its replay runs. */
export interface ReplayGoBack {
  /** The later exercises' files going back replaces or removes; empty when the step is not earlier. */
  newer: LaterProjectFile[];
  /** The latest exercise whose files are in the project: running it again returns there. */
  latest?: string;
  /** Files to write, workspace-relative: the project as this step's replay expects to find it. */
  restore: { path: string; content: string }[];
  /** Files to delete, workspace-relative: later exercises' files the project does not have at this step. */
  remove: string[];
  /** Book files AI First did not record writing; recorded so the replay updates them instead of asking. */
  adopt: string[];
  /** The project's exercises after this one in the book, whether or not their files are here (also when `newer` is empty). */
  later?: string[];
}

/**
 * Re-running an earlier exercise of a replay-built project (PocketCFO
 * java-11-01 after 11-02, py-9-01 after 9-03) rewrote its own files and left
 * the files later exercises added, so the build broke with no warning (book
 * run 7, java 11.23). The `aifirst run` projects already ask first (newerBookFiles);
 * this finds the same later files for a replay: the project's files that hold,
 * unedited, a later exercise's version (recorded as written by it, or exactly
 * its authored text), and what to do to put the project back at this step.
 * The reader's own edits are never in it; the replay asks about those.
 */
export function replayGoBack(
  content: Content,
  step: ReplayStep,
  root: string,
  generatedFiles = new GeneratedFileStore(),
  later: (a: string, b: string) => number,
): ReplayGoBack {
  const none: ReplayGoBack = { newer: [], restore: [], remove: [], adopt: [] };
  if (!step.replay) return none;
  const memo = new Map<string, Map<string, string>[]>();
  const stateOf = (candidate: ReplayStep) => finalStates(content, candidate, memo, new Set())[0] ?? new Map<string, string>();
  const chainOf = (candidate: ReplayStep): string[] => {
    const ids: string[] = [];
    let current: ReplayStep | undefined = candidate;
    while (current && !ids.includes(current.exampleId)) {
      ids.push(current.exampleId);
      const predecessorId: string | undefined = current.replay?.initialState?.fromExercise;
      current = predecessorId ? stepForExercise(content, predecessorId) : undefined;
    }
    return ids;
  };
  // The project's exercises: this one, the ones it builds on, and the later
  // ones that build on it.
  const members = new Map<string, Map<string, string>>();
  for (const id of chainOf(step)) {
    const member = id === step.exampleId ? step : stepForExercise(content, id);
    if (member) members.set(id, stateOf(member));
  }
  for (const example of content.examples) {
    const last = example.steps.at(-1) as ReplayStep | undefined;
    if (!last?.replay || members.has(example.id)) continue;
    if (chainOf(last).includes(step.exampleId)) members.set(example.id, stateOf(last));
  }
  const descendants = [...members.keys()].filter((id) => later(id, step.exampleId) > 0);
  if (descendants.length === 0) return none;

  const atStep = members.get(step.exampleId) ?? stateOf(step);
  const predecessorId = step.replay.initialState?.fromExercise;
  const predecessor = predecessorId ? stepForExercise(content, predecessorId) : undefined;
  const beforeStep = predecessor ? stateOf(predecessor) : new Map<string, string>();
  // A file the replay edits must be at its version before this step for the
  // edit to apply; one it writes whole is replaced by the replay itself.
  const touched = new Map<string, "write" | "edit">();
  for (const sequence of [...replaySequences(step.replay), step.replay.operations]) {
    const seen = new Set<string>();
    for (const operation of sequence) {
      if (operation.type !== "write" && operation.type !== "edit") continue;
      if (seen.has(operation.path)) continue;
      seen.add(operation.path);
      if (operation.type === "edit" || !touched.has(operation.path)) touched.set(operation.path, operation.type);
    }
  }
  const creators = new Map<string, string>();
  for (const [id, state] of [...members].sort(([a], [b]) => later(a, b))) {
    for (const path of state.keys()) if (!creators.has(path)) creators.set(path, id);
  }

  const plan: ReplayGoBack = { newer: [], restore: [], remove: [], adopt: [] };
  for (const path of creators.keys()) {
    let target: string;
    try {
      target = targetInside(root, path);
    } catch {
      continue;
    }
    if (!existsSync(target)) continue;
    let current: string;
    try {
      current = readFileSync(target, "utf8");
    } catch {
      continue;
    }
    if (atStep.has(path) && current === atStep.get(path)) continue;
    const first = touched.get(path);
    const wanted = !atStep.has(path) || first === "write"
      ? undefined
      : first === "edit" ? beforeStep.get(path) : atStep.get(path);
    if (wanted !== undefined && current === wanted) continue;
    const recorded = generatedFiles.matches(target) ? generatedFiles.ownerOf(target) : undefined;
    // Without a record, a file is the book's only when it is exactly the text
    // a later exercise of the project leaves there.
    const owner = recorded && members.has(recorded)
      ? recorded
      : descendants.filter((id) => members.get(id)!.get(path) === current).sort(later).at(-1);
    if (!owner || later(owner, step.exampleId) <= 0) continue;
    if (!atStep.has(path)) {
      const addedBy = creators.get(path);
      plan.newer.push({ path, from: owner, removed: true, ...(addedBy && addedBy !== owner ? { addedBy } : {}) });
      plan.remove.push(path);
      continue;
    }
    plan.newer.push({ path, from: owner });
    if (wanted !== undefined) plan.restore.push({ path, content: wanted });
    else if (recorded !== owner) plan.adopt.push(path);
  }
  const owners = plan.newer.map((file) => file.from).sort(later);
  // `later` even when nothing is newer: a project at this step after going
  // back is still behind its furthest completed step (book run 7, py R2.3).
  const after = [...descendants].sort(later);
  return owners.length > 0 ? { ...plan, latest: owners.at(-1), later: after } : { ...none, later: after };
}

/**
 * Put a replay-built project back at the step `replayGoBack` planned for,
 * before its replay runs. Returns how to undo it: the reader can still cancel
 * at an edited file after choosing to go back, and the later steps' files were
 * gone while Cancel said nothing had changed (book run 7, py R.2).
 */
export function applyReplayGoBack(
  plan: ReplayGoBack,
  root: string,
  owner: string,
  generatedFiles = new GeneratedFileStore(),
): () => void {
  const touched = [...new Set([...plan.remove, ...plan.restore.map((file) => file.path), ...plan.adopt])]
    .map((path) => targetInside(root, path));
  const saved = touched.map((target) => {
    const record = generatedFiles.recordPath(target);
    return {
      target,
      file: existsSync(target) ? { data: readFileSync(target), stat: statSync(target) } : undefined,
      record: existsSync(record) ? readFileSync(record) : undefined,
    };
  });
  for (const path of plan.remove) {
    const target = targetInside(root, path);
    rmSync(target, { force: true });
    generatedFiles.forget(target);
  }
  for (const file of plan.restore) {
    const target = targetInside(root, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
    generatedFiles.record(target, owner);
  }
  const newer = new Map(plan.newer.map((file) => [file.path, file.from]));
  for (const path of plan.adopt) generatedFiles.record(targetInside(root, path), newer.get(path));
  return () => {
    for (const { target, file, record } of saved) {
      if (file) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.data, { mode: file.stat.mode });
        utimesSync(target, file.stat.atime, file.stat.mtime);
      } else {
        rmSync(target, { force: true });
      }
      const recordPath = generatedFiles.recordPath(target);
      if (record) {
        mkdirSync(dirname(recordPath), { recursive: true });
        writeFileSync(recordPath, record, { mode: 0o600 });
      } else {
        rmSync(recordPath, { force: true });
      }
    }
  };
}
