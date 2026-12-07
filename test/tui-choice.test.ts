import { describe, expect, test } from "bun:test";
import { answersSummary, questionChoice } from "../src/learn/native";
import { fitPanelTitle, tuiChoiceDetail, tuiChoiceLayout, wrappedRows } from "../src/tui/session";

describe("OpenTUI choice details", () => {
  test("retains an immutable book default without truncating or rewriting it", () => {
    const text = "A long captured Other response that must remain byte-for-byte visible to the reader.";
    expect(tuiChoiceDetail({
      key: "book_default",
      label: "Use book default",
      description: text,
      preview: text,
      badge: "BOOK DEFAULT",
    })).toBe(`BOOK DEFAULT\nUse book default\n${text}`);
  });

  test("includes distinct source descriptions and previews", () => {
    expect(tuiChoiceDetail({
      key: "source",
      label: "Source label (Recommended)",
      description: "Source description.",
      preview: "Source preview.",
    })).toBe("Option details\nSource label (Recommended)\nSource description.\n\nSource preview.");
  });

  test("keeps long detailed pickers compact", () => {
    const layout = tuiChoiceLayout(32, 60, [{
      key: "book_default",
      label: "Use book default",
      description: "A long free-form response. ".repeat(80),
      badge: "BOOK DEFAULT",
    }, {
      key: "other",
      label: "Another option",
      description: "Short detail.",
    }]);

    expect(layout.height).toBeLessThanOrEqual(14);
    expect(layout.height).toBeLessThan(32 - 5);
    expect(layout.detailHeight).toBe(6);
    expect(layout.selectHeight).toBe(2);
  });

  test("prints the BOOK DEFAULT label once for the book's own option", () => {
    const choice = questionChoice({
      label: "Top-down maze/exploration (Recommended)",
      description: "Explore a grid.",
      preview: "BOOK DEFAULT\n\nThe duckling walks a maze.",
    }, 0);
    expect(choice.badge).toBe("BOOK DEFAULT");
    const detail = tuiChoiceDetail(choice);
    expect(detail.match(/BOOK DEFAULT/g)?.length).toBe(1);
    expect(detail).toContain("The duckling walks a maze.");
    // A marker with nothing after it leaves no empty preview behind.
    expect(questionChoice({ label: "A", description: "B", preview: "BOOK DEFAULT" }, 1).preview).toBeUndefined();
  });

  test("sizes a result card for wrapped lines, so a long question keeps its answer (java r3 11.15)", () => {
    expect(wrappedRows("short", 40)).toBe(1);
    const question = "This directory matches your book's pattern (Maven, Java 17, JUnit 5, console-based apps like farmers-market-app). Should the finance app follow that same style?";
    expect(wrappedRows(question, 60)).toBe(3);
    expect(wrappedRows("x".repeat(25), 10)).toBe(3);
    // Every row of the card is accounted for, so the "→ answer" line below fits.
    const rows = answersSummary({ [question]: "Use book default" }).split("\n").reduce((total, line) => total + wrappedRows(line, 60), 0);
    expect(rows).toBe(4);
  });

  test("summarizes question answers in words, not JSON", () => {
    const summary = answersSummary({ "What style of gameplay should the duckling's search take?": "Top-down maze/exploration (Recommended)" });
    expect(summary).not.toContain("{");
    expect(summary).toContain("What style of gameplay should the duckling's search take?");
    expect(summary).toContain("Top-down maze/exploration (Recommended)");
  });

  test("cuts a long panel title to fit instead of leaving it blank", () => {
    const question = "What style of gameplay should the duckling's search for its family take, given the level layout you described?";
    const title = fitPanelTitle(question, 60);
    expect(Array.from(title).length).toBeLessThanOrEqual(60 - 4);
    expect(title.trim().endsWith("…")).toBe(true);
    expect(title.trim().startsWith("What style of gameplay")).toBe(true);
    expect(fitPanelTitle("Choose a chapter", 60)).toBe(" Choose a chapter ");
  });
});
