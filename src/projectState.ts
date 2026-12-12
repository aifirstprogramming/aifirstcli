/**
 * The files of a shared project (`scaffold.projectRoot`) as the book has them
 * at one exercise.
 *
 * A chapter project builds up across exercises: each writes its own file and
 * the scaffold files it needs, and `clean` takes files out again (java-6-05
 * removes ThermostatApp.java until java-6-13 brings a new one). Writing only
 * one exercise's own files cannot put the project back at an earlier step, or
 * forward again: going back to java-6-03 after java-6-15 rewrote 6-03's three
 * files and kept 6-13's ThermostatApp.java, and the build broke (java r3
 * 6.21b). The project at step N is instead every exercise of that project up
 * to and including N, folded in book order.
 */

import { basename, isAbsolute } from "node:path";
import { exercisePath } from "@aifirst/content";
import { scaffoldFileData } from "./content/scaffold";
import type { Content, Example, Step } from "./content/types";
import { bookOrderCompare, bookOrdered } from "./exercises";

type ProjectScaffold = NonNullable<Step["scaffold"]> & { projectRoot?: string; responsePath?: string; clean?: string[] };

export interface ProjectFile {
  /** Project-relative, with forward slashes. */
  path: string;
  data: string | Uint8Array;
  binary: boolean;
  /** The exercise whose version of the file this is. */
  from: string;
}

export interface ProjectState {
  /** The project's files at this step, by project-relative path. */
  files: Map<string, ProjectFile>;
  /** Every path an exercise of this project writes at any step. */
  known: Set<string>;
  /** The project's exercises, in book order. */
  members: string[];
  /** The exercise that first writes each known path, in book order. */
  creators: Map<string, string>;
}

/** A project-relative path that stays inside the project. */
export function safeProjectPath(path: string): boolean {
  return !path.startsWith("/") && !isAbsolute(path) && !/^[A-Za-z]:[\\/]/.test(path) && !path.split(/[\\/]+/).includes("..");
}

export function normalProjectPath(path: string): string {
  return path.split("\\").join("/").replace(/^(?:\.\/)+/, "");
}

function projectRootOf(step: Step): string | undefined {
  return (step.scaffold as ProjectScaffold | undefined)?.projectRoot;
}

function responsePathOf(example: Example, step: Step): string {
  const scaffold = step.scaffold as ProjectScaffold | undefined;
  return normalProjectPath(scaffold?.responsePath ?? basename(exercisePath(example, step)));
}

function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/**
 * The project's files at `step`, or undefined when the step is not part of a
 * shared project. `responsePath` overrides where this step's own file goes
 * (`--into`), relative to the project root.
 */
export function projectStateAt(
  content: Content,
  example: Example,
  step: Step,
  responsePath?: string,
): ProjectState | undefined {
  const root = projectRootOf(step);
  if (!root) return undefined;
  const later = bookOrderCompare(content);
  const memberExamples = bookOrdered(content).filter((candidate) =>
    candidate.bookId === example.bookId && candidate.steps.some((candidate) => projectRootOf(candidate) === root));
  const files = new Map<string, ProjectFile>();
  const known = new Set<string>();
  const creators = new Map<string, string>();

  for (const member of memberExamples) {
    const folded = later(member.id, example.id) < 0 || member.id === example.id;
    for (const memberStep of member.steps) {
      if (projectRootOf(memberStep) !== root) continue;
      const own = member.id === example.id && memberStep.id === step.id;
      const include = folded && (member.id !== example.id || memberStep.index <= step.index);
      const scaffold = memberStep.scaffold as ProjectScaffold;
      const response = own && responsePath ? normalProjectPath(responsePath) : responsePathOf(member, memberStep);
      const learn = (path: string) => {
        known.add(path);
        if (!creators.has(path)) creators.set(path, member.id);
      };
      learn(response);
      for (const file of scaffold.files ?? []) if (safeProjectPath(file.path)) learn(normalProjectPath(file.path));
      if (!include) continue;
      for (const clean of scaffold.clean ?? []) {
        if (safeProjectPath(clean)) files.delete(normalProjectPath(clean));
      }
      files.set(response, { path: response, data: withNewline(memberStep.response), binary: false, from: member.id });
      for (const file of scaffold.files ?? []) {
        if (!safeProjectPath(file.path)) continue;
        const source = scaffoldFileData(file, content);
        if (!source) continue;
        const path = normalProjectPath(file.path);
        const data = !source.binary && typeof source.data === "string" ? withNewline(source.data) : source.data;
        files.set(path, { path, data, binary: source.binary, from: member.id });
      }
    }
  }
  return { files, known, members: memberExamples.map((member) => member.id), creators };
}

/** Trailing-newline differences are not a difference in the code. */
function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n").replace(/\n+$/, "") === b.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

/**
 * The exercise whose book version this text is: a printed response or a
 * scaffold file. Undefined for text the book never had (the reader's edits).
 */
export function bookFileOwner(text: string, content: Content): string | undefined {
  for (const step of content.steps) {
    if (sameText(step.response, text)) return step.exampleId;
  }
  for (const step of content.steps) {
    for (const file of step.scaffold?.files ?? []) {
      if (file.fromExercise || (file as { contentBase64?: string }).contentBase64 !== undefined) continue;
      if (typeof file.content === "string" && sameText(file.content, text)) return step.exampleId;
    }
  }
  return undefined;
}
