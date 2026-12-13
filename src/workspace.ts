import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, resolve as resolvePath } from "node:path";
import { exercisePath, resolve as resolveExercise } from "@aifirst/content";
import { ALL_BOOKS, setWorkspace, workspaceFor } from "./config";
import { resolveScope, selectBook } from "./books";
import type { Book, Content, Example, Step } from "./content/types";
import { GeneratedFileStore } from "./generatedFiles";
import { responseFilePath } from "./exerciseFiles";
import { home } from "./paths";
import { CliError } from "./output";

export interface WorkspaceResolution {
  key: string;
  path: string;
  book?: Book;
}

export function ensureWorkspace(content: Content, key: string): WorkspaceResolution {
  const book = content.books.find((candidate) => candidate.tag === key || candidate.id === key);
  const normalizedKey = book?.tag ?? key;
  const saved = workspaceFor(normalizedKey);
  const path = resolvePath(saved ?? join(home(), "aifirst", normalizedKey));
  mkdirSync(path, { recursive: true });
  if (!saved) setWorkspace(normalizedKey, path);
  return { key: normalizedKey, path, ...(book ? { book } : {}) };
}

/** Where a book's workspace is or would be, without creating it or saving it to config. */
export function workspacePathFor(content: Content, example: Example): string {
  const book = content.books.find((candidate) => candidate.id === example.bookId);
  const key = book?.tag ?? example.bookId;
  return resolvePath(workspaceFor(key) ?? join(home(), "aifirst", key));
}

export function workspaceForExample(content: Content, example: Example): WorkspaceResolution {
  const book = content.books.find((candidate) => candidate.id === example.bookId);
  if (!book) throw new CliError(`No book owns ${example.id}`, "unknown_book");
  return ensureWorkspace(content, book.tag);
}

/** Trailing-newline differences are not a difference in the code. */
function sameCode(a: string, b: string): boolean {
  return a.replace(/\r\n/g, "\n").replace(/\n+$/, "") === b.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

/**
 * The file a replay already wrote this step's code to, if one is still there.
 *
 * A replay writes the response under the name the session used (py-1-01 writes
 * `hello.py`), and Run used to write a second copy under its own name
 * (`hello_world.py`). Running the replay's file keeps one file per exercise.
 * Only an unedited file recorded for this exercise that still holds exactly this
 * step's code qualifies.
 */
export function replayResponsePath(
  workspace: string,
  example: Example,
  step: Step,
  store = new GeneratedFileStore(),
): string | undefined {
  const fallback = resolvePath(workspace, exercisePath(example, step));
  const candidates = store.recordsUnder(workspace)
    .filter((record) => record.owner === example.id && record.path !== fallback)
    .filter((record) => {
      if (!existsSync(record.path) || !store.matches(record.path)) return false;
      try {
        return sameCode(readFileSync(record.path, "utf8"), step.response);
      } catch {
        return false;
      }
    })
    .map((record) => record.path)
    .sort();
  return candidates[0];
}

export function defaultExercisePath(content: Content, example: Example, step: Step): string {
  const workspace = workspaceForExample(content, example).path;
  const scaffold = step.scaffold as typeof step.scaffold & { projectRoot?: string; responsePath?: string };
  if (scaffold?.projectRoot && scaffold.responsePath) {
    return join(workspace, scaffold.projectRoot, scaffold.responsePath);
  }
  // Prefer the file the replay already wrote. When content names the book's
  // file (scaffold.responseFile), the replay's copy counts only under that
  // name, e.g. src/main/java/.../Transaction.java for Transaction.java, so a
  // project's response is not duplicated into the workspace root.
  const fromReplay = replayResponsePath(workspace, example, step);
  const responseFile = step.scaffold?.responseFile;
  if (fromReplay && (!responseFile || basename(fromReplay) === basename(responseFile))) return fromReplay;
  // The project file the replay writes the response to, not a second copy
  // at the workspace root (book run 7, py 8.15, java 10.13).
  return join(workspace, responseFilePath(example, step));
}

export function resolveWorkspace(content: Content, selector?: string): WorkspaceResolution {
  if (selector) {
    const directBook = content.books.find((book) =>
      book.tag.toLowerCase() === selector.toLowerCase() ||
      book.id.toLowerCase() === selector.toLowerCase() ||
      book.language.toLowerCase() === selector.toLowerCase()
    );
    if (directBook) return ensureWorkspace(content, directBook.tag);
    if (selector === ALL_BOOKS || selector.toLowerCase() === "both") return ensureWorkspace(content, ALL_BOOKS);
    try {
      return workspaceForExample(content, resolveExercise(selector, content).example);
    } catch {
      const picked = selectBook(content, selector);
      return ensureWorkspace(content, picked === "all" ? ALL_BOOKS : picked.tag);
    }
  }

  const scope = resolveScope(content);
  if (scope.kind === "book") return ensureWorkspace(content, scope.book.tag);
  if (scope.kind === "all") return ensureWorkspace(content, ALL_BOOKS);
  throw new CliError(
    "Choose a book or provide an exercise id to resolve its workspace",
    "book_choice_required",
    `Try: aifirst workspace ${content.books[0]?.tag ?? "py"}`,
  );
}
