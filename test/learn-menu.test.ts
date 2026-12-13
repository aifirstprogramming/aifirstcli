import { describe, expect, test } from "bun:test";
import { inBook, resolveContent } from "../src/content";
import { chapterLabel, exerciseLabel, launchTarget, learnChapters, lookupExercise, shorthandHint, shorthandResolution } from "../src/learn/menu";
import { alternateRunTargets } from "../src/learn/native";
import type { ReplayStep } from "../src/content/types";
import type { ProgressLog } from "../src/log/progress";

const content = resolveContent().content;
const python = content.books.find((book) => book.tag === "py")!;
const pythonScope = { kind: "book" as const, book: python };

describe("learn menu exercise lookup", () => {
  test("resolves full ids and selected-book shorthand directly", () => {
    expect(lookupExercise("py-2-01", content, pythonScope)).toMatchObject({
      kind: "exercise",
      example: { id: "py-2-01" },
    });
    expect(lookupExercise("2.1", content, pythonScope)).toMatchObject({
      kind: "exercise",
      example: { id: "py-2-01" },
    });
    expect(lookupExercise("2-1", content, pythonScope)).toMatchObject({
      kind: "exercise",
      example: { id: "py-2-01" },
    });
  });

  test("maps C.N to the N-th exercise of chapter C in book order", () => {
    const chapterExamples = (book: typeof python, number: number) =>
      book.sections.flatMap((section) => section.chapters).find((chapter) => chapter.number === number)!.examples;
    // Pick a chapter whose order differs from its id numbers, so the test is meaningful.
    const reordered = python.sections.flatMap((section) => section.chapters).find((chapter) =>
      chapter.examples.some((example, index) => !example.id.endsWith(`-${String(index + 1).padStart(2, "0")}`))
    )!;
    expect(reordered).toBeDefined();
    reordered.examples.forEach((example, index) => {
      expect(lookupExercise(`${reordered.number}.${index + 1}`, content, pythonScope)).toMatchObject({
        kind: "exercise",
        example: { id: example.id },
      });
    });
    // One past the last published exercise matches nothing, even if such an id once existed.
    const count = chapterExamples(python, reordered.number).length;
    expect(lookupExercise(`${reordered.number}.${count + 1}`, content, pythonScope)).toEqual({ kind: "none" });
    expect(lookupExercise(`${reordered.number}.0`, content, pythonScope)).toEqual({ kind: "none" });
    // Full ids keep working, including ones whose number differs from their position.
    for (const example of reordered.examples) {
      expect(lookupExercise(example.id, content, pythonScope)).toMatchObject({ kind: "exercise", example: { id: example.id } });
    }
  });

  test("offers a shorthand example that selects a real exercise in the reader's book", () => {
    for (const book of content.books) {
      const scope = { kind: "book" as const, book };
      expect(lookupExercise(shorthandHint(content, scope), content, scope).kind).toBe("exercise");
    }
  });

  test("lets an explicit full id identify its owning book", () => {
    expect(lookupExercise("java-2-01", content, pythonScope)).toMatchObject({
      kind: "exercise",
      example: { id: "java-2-01" },
    });
  });

  test("makes shorthand explicit when all books contain it", () => {
    const result = lookupExercise("2.1", content, { kind: "all" });
    expect(result.kind).toBe("matches");
    if (result.kind === "matches") {
      expect(result.examples.map((example) => example.id)).toEqual(["java-2-01", "py-2-01"]);
    }
  });

  test("returns title and prompt searches as reviewable matches", () => {
    expect(lookupExercise("Basket of Fruits", content, pythonScope)).toMatchObject({
      kind: "matches",
      examples: [{ id: "py-2-01" }],
    });
    expect(lookupExercise("Write a six line program with three baskets", content, pythonScope)).toMatchObject({
      kind: "matches",
      examples: [{ id: "py-2-01" }],
    });
  });

  test("searches hyphenated prompt words instead of reading them as an id (java r3 12.11)", () => {
    const java = { kind: "book" as const, book: content.books.find((book) => book.tag === "java")! };
    const ids = (input: string) => {
      const result = lookupExercise(input, content, java);
      return result.kind === "exercise" ? [result.example.id] : result.kind === "matches" ? result.examples.map((e) => e.id) : [];
    };
    expect(ids("year-to-date")).toContain("java-12-03");
    expect(ids("text-based trend visualization")).toContain("java-12-05");
    // An id-shaped input that names no exercise still matches nothing.
    expect(lookupExercise("java-99-99", content, java).kind).toBe("none");
  });

  test("rejects short fuzzy queries instead of matching language fragments", () => {
    expect(lookupExercise("py", content, pythonScope)).toEqual({ kind: "none" });
    expect(lookupExercise("ai", content, pythonScope)).toEqual({ kind: "none" });
  });
});

describe("learn menu progress labels", () => {
  test("keeps empty chapters visible and reports chapter status", () => {
    const log: ProgressLog = {
      version: 1,
      exercises: {
        "py-2-01": { status: "done", at: "2026-01-01T00:00:00.000Z", via: "run" },
        "py-2-08": { status: "skipped", at: "2026-01-01T00:00:00.000Z", via: "self" },
      },
    };
    const views = learnChapters(content, log, pythonScope);
    const chapter2 = views.find((chapter) => chapter.view.number === 2)!;
    const chapter8 = views.find((chapter) => chapter.view.number === 8)!;

    expect(chapter2.counts.done).toBe(1);
    expect(chapter2.counts.skipped).toBe(1);
    expect(chapterLabel(chapter2)).toContain("1/7, 1 skipped");
    expect(chapterLabel(chapter8)).toContain("no exercises in this chapter");
    expect(exerciseLabel(chapter2.view.examples[0], log)).toContain("py-2-01");
  });
});

describe("book prompts that launch a program (py 9.8, 10.3)", () => {
  const log = (done: string[] = []) => ({ version: 1, exercises: Object.fromEntries(done.map((id) => [id, { status: "done" }])) }) as never;

  test("maps Launch savetheduckling and Launch the level editor to their project", () => {
    expect(launchTarget("Launch savetheduckling", content, log())?.id).toBe("py-9-01");
    expect(launchTarget("launch savetheduckling.", content, log(["py-9-01", "py-9-02"]))?.id).toBe("py-9-02");
    expect(launchTarget("Launch the level editor", content, log())?.id).toBe("py-10-01");
    expect(launchTarget("Launch the level editor", content, log(["py-10-01", "py-10-02", "py-10-03"]))?.id).toBe("py-10-03");
    expect(launchTarget("Launch a rocket", content, log())).toBeUndefined();
  });

  test("offers main.py beside the level editor, and nothing else for other exercises (py 10.2)", () => {
    const step = (id: string) => content.steps.find((candidate) => candidate.id === id) as ReplayStep;
    const targets = alternateRunTargets(step("py-10-01"));
    expect(targets.map((target) => target.file)).toEqual(["main.py"]);
    expect(targets[0]!.step.execution.commands).toEqual([["python3", "main.py"]]);
    expect(alternateRunTargets(step("py-9-03"))).toEqual([]);
    expect(alternateRunTargets(step("py-2-01"))).toEqual([]);
  });
});

describe("C.N shorthand names the exercise it opened (py 7.5)", () => {
  test("says which exercise of the chapter it is, with its id", () => {
    const example = content.examples.find((candidate) => candidate.id === "py-7-12")!;
    expect(shorthandResolution("7.13", example)).toBe(`7.13 is exercise 13 of chapter 7 in book order: py-7-12 ${example.title}`);
    expect(shorthandResolution("py-7-12", example)).toBeUndefined();
  });
});

describe("steps the book does not print (book run 7, java 6.2)", () => {
  const java = content.books.find((book) => book.tag === "java")!;
  const javaScope = { kind: "book" as const, book: java };
  const chapter6 = java.sections.flatMap((section) => section.chapters).find((chapter) => chapter.number === 6)!;
  const trafficLight = content.examples.find((example) => example.id === "java-6-16")!;

  test("are marked in lists", () => {
    expect(inBook(trafficLight)).toBe(false);
    expect(exerciseLabel(trafficLight, { version: 1, exercises: {} } as unknown as ProgressLog)).toContain("Traffic light class (not in the book)");
    const book = content.examples.find((example) => example.id === "java-6-11")!;
    expect(exerciseLabel(book, { version: 1, exercises: {} } as unknown as ProgressLog)).not.toContain("not in the book");
  });

  test("are skipped by C.N, so 6.12 is the 12th book prompt of chapter 6", () => {
    const bookOrder = chapter6.examples.filter((example) => example.id !== "java-6-16");
    expect(bookOrder.length).toBe(chapter6.examples.length - 1);
    bookOrder.forEach((example, index) => {
      expect(lookupExercise(`6.${index + 1}`, content, javaScope)).toMatchObject({ kind: "exercise", example: { id: example.id } });
    });
    expect(lookupExercise("6.11", content, javaScope)).toMatchObject({ example: { id: "java-6-11" } });
    expect(lookupExercise("6.12", content, javaScope)).toMatchObject({ example: { id: "java-6-12" } });
    expect(lookupExercise(`6.${bookOrder.length + 1}`, content, javaScope)).toEqual({ kind: "none" });
    // Its id still opens it.
    expect(lookupExercise("java-6-16", content, javaScope)).toMatchObject({ example: { id: "java-6-16" } });
  });

  test("leave every other chapter's C.N as it was", () => {
    for (const book of content.books) {
      const scope = { kind: "book" as const, book };
      for (const chapter of book.sections.flatMap((section) => section.chapters)) {
        if (chapter.examples.every(inBook)) {
          chapter.examples.forEach((example, index) => {
            expect(lookupExercise(`${chapter.number}.${index + 1}`, content, scope)).toMatchObject({ example: { id: example.id } });
          });
        }
      }
    }
    // py-7-14 (no book prompt, after Listing 7-17) is the last of chapter 7,
    // so 7.1 to 7.13 are unchanged; 7.14 no longer names it.
    expect(content.examples.filter((example) => !inBook(example)).map((example) => example.id).sort()).toEqual(["java-6-16", "py-7-14"]);
    const chapter7 = python.sections.flatMap((section) => section.chapters).find((chapter) => chapter.number === 7)!;
    expect(chapter7.examples.at(-1)!.id).toBe("py-7-14");
    chapter7.examples.slice(0, -1).forEach((example, index) => {
      expect(lookupExercise(`7.${index + 1}`, content, pythonScope)).toMatchObject({ example: { id: example.id } });
    });
  });
});
