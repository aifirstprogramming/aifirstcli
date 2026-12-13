import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  beginPlanning,
  continuePlanning,
  finishPlanningInterlude,
  planningToolCancelled,
  planningToolResult,
  repeatPlanning,
  type PlanningSession,
} from "../src/bookmode/planning";
import { respond } from "../src/bookmode/responder";
import { resolveContent } from "../src/content";
import type { ReplayStep } from "../src/content/types";
import { emptyLog } from "../src/log/progress";

const content = resolveContent().content;
const duckling = content.steps.find((step) => step.id === "py-9-01")! as ReplayStep;
const editor = content.steps.find((step) => step.id === "py-10-01")! as ReplayStep;
const pocketCfo = content.steps.find((step) => step.id === "java-11-01")! as ReplayStep;
const TOOLS = [
  { name: "AskUserQuestion", input_schema: { properties: { questions: { type: "array" } } } },
  { name: "Write", input_schema: { properties: { file_path: { type: "string" }, content: { type: "string" } } } },
  { name: "Bash", input_schema: { properties: { command: { type: "string" } } } },
];

function state(): PlanningSession {
  return { answers: {} };
}

function reply(outcome: ReturnType<typeof beginPlanning>) {
  expect(outcome.kind).toBe("reply");
  if (outcome.kind !== "reply") throw new Error("expected planning reply");
  return outcome.reply;
}

describe("model-free planning workflow", () => {
  test("offers Restart questions only when questions were asked (py 10.17)", () => {
    const undo = content.steps.find((step) => step.id === "py-10-02")! as ReplayStep;
    expect(undo.replay!.workflow!.questions).toHaveLength(0);
    const approval = reply(beginPlanning(undo, state(), TOOLS));
    expect(JSON.stringify(approval.toolUse?.input)).toContain("Approve and build");
    expect(JSON.stringify(approval.toolUse?.input)).not.toContain("Restart questions");
    expect(JSON.stringify(reply(beginPlanning(duckling, state(), TOOLS)).toolUse?.input ?? {})).not.toContain("Approve and build");
  });

  test("groups captured questions without rewriting source options", () => {
    const planning = state();
    const first = reply(beginPlanning(duckling, planning, TOOLS));
    expect(first.toolUse?.name).toBe("AskUserQuestion");
    expect(first.text).toBe("");
    expect(JSON.stringify(first.toolUse?.input)).toContain("Top-down maze/exploration (Recommended)");
    expect(JSON.stringify(first.toolUse?.input)).toContain("What should make the search challenging");
    expect(JSON.stringify(first.toolUse?.input)).toContain("What visual style");
    expect(first.toolUse?.name).not.toBe("Write");

    const assets = reply(continuePlanning(duckling, planning, TOOLS, JSON.stringify({ answers: {
      game_style: "Top-down maze/exploration (Book Recommended)",
      challenge: "Collect siblings (Book Recommended)",
      art_style: "Simple sprite images (Book Recommended)",
    } })));
    expect(assets.text).toBe("");
    expect(JSON.stringify(assets.toolUse?.input)).toContain("How should the duckling/mother/sibling/background sprites be sourced");

    const interlude = continuePlanning(duckling, planning, TOOLS, "Generate simple PNG sprites programmatically (Book Recommended)");
    expect(interlude.kind).toBe("interlude");
    if (interlude.kind !== "interlude") throw new Error("expected planning interlude");
    expect(interlude.events.some((event) => event.type === "operation" && event.operation.type === "command")).toBe(true);
    const approval = reply(finishPlanningInterlude(duckling, planning, TOOLS, "sprite_source"));
    expect(approval.text).toContain("## Proposed plan");
    expect(approval.text).toContain("No files have been changed yet.");
    expect(approval.toolUse?.name).toBe("AskUserQuestion");
    expect(JSON.stringify(approval.toolUse?.input)).toContain("Approve and build");

    const run = continuePlanning(duckling, planning, TOOLS, "Approve and build");
    expect(run.kind).toBe("run");
    if (run.kind === "run") {
      expect(run.active.kind).toBe("canonical");
      expect(run.active.replay.operations).toHaveLength(duckling.replay!.operations.length);
    }
  });

  test("preserves captured option ordering", () => {
    const candidate = structuredClone(duckling);
    const question = candidate.replay!.workflow!.questions[0]!;
    const canonical = candidate.replay!.workflow!.canonicalAnswers[question.id];
    question.options.sort((left, right) => Number(left.id === canonical) - Number(right.id === canonical));
    const expected = question.options.map((option) => option.label);

    const first = reply(beginPlanning(candidate, state(), TOOLS));
    const nativeQuestion = (first.toolUse?.input.questions as Array<{ options: Array<{ label: string }> }>)[0]!;
    expect(nativeQuestion.options.map((option) => option.label)).toEqual(expected);
  });

  test("shows an immutable PocketCFO book default before exact source options", () => {
    const first = reply(beginPlanning(pocketCfo, state(), TOOLS));
    const nativeQuestions = first.toolUse?.input.questions as Array<{
      options: Array<{ label: string; description: string; preview?: string }>;
    }>;
    const appDefault = pocketCfo.replay!.workflow!.questions[0]!.bookDefault!.text;

    expect(nativeQuestions[0]?.options[0]).toEqual({
      label: "Use book default",
      description: appDefault,
      preview: appDefault,
    });
    expect(nativeQuestions[0]?.options.slice(1).map((option) => option.label)).toEqual([
      "Console CLI (matches book chapters)",
      "Desktop GUI (JavaFx)",
      "Not sure yet — recommend one",
    ]);
    expect(nativeQuestions[1]?.options[0]?.label).toBe("Use book default");
    expect(pocketCfo.replay?.playback?.mode).toBe("compact");
  });

  test("does not let free-form Other text replace a replay book default", () => {
    const planning = state();
    beginPlanning(pocketCfo, planning, TOOLS);
    const original = pocketCfo.replay!.workflow!.questions[0]!.bookDefault!.text;
    const fallback = reply(continuePlanning(pocketCfo, planning, TOOLS, "Use a different GUI design"));

    expect(fallback.text).toContain("book default is fixed in replay mode");
    expect(planning.answers.interface).toBeUndefined();
    expect(pocketCfo.replay!.workflow!.questions[0]!.bookDefault!.text).toBe(original);
  });

  test("selects the fixed PocketCFO book defaults without copying or editing their text", () => {
    const planning = state();
    beginPlanning(pocketCfo, planning, TOOLS);
    const approval = reply(continuePlanning(pocketCfo, planning, TOOLS, {
      interface: "Use book default",
      data_storage: "Use book default",
      budget_cycle: "Calendar month",
      scope: "MVP first (Recommended)",
    }));

    expect(planning.answers).toEqual(pocketCfo.replay!.workflow!.canonicalAnswers);
    expect(approval.text).toContain("Interface — Book default");
    expect(approval.text).toContain(pocketCfo.replay!.workflow!.questions[0]!.bookDefault!.text);
    expect(approval.toolUse?.input).toEqual(expect.objectContaining({ questions: expect.any(Array) }));
  });

  test("takes Desktop GUI (JavaFx), the option the book's answer names, as the book default (book run 7, java 11.22)", () => {
    for (const choice of ["Desktop GUI (JavaFx)", "desktop gui (JavaFX)", "Desktop GUI", "desktop_gui_javafx"]) {
      const planning = state();
      beginPlanning(pocketCfo, planning, TOOLS);
      const approval = reply(continuePlanning(pocketCfo, planning, TOOLS, {
        interface: choice,
        data_storage: "Use book default",
        budget_cycle: "Calendar month",
        scope: "MVP first (Recommended)",
      }));
      expect(approval.text).not.toContain("needs an LLM");
      expect(planning.answers).toEqual(pocketCfo.replay!.workflow!.canonicalAnswers);
      expect(approval.text).toContain("## Proposed plan");
    }
    // Another option still needs an LLM.
    const planning = state();
    beginPlanning(pocketCfo, planning, TOOLS);
    const fallback = reply(continuePlanning(pocketCfo, planning, TOOLS, "Console CLI (matches book chapters)"));
    expect(fallback.text).toContain("This choice needs an LLM");
    expect(fallback.text).not.toContain("cannot edit or replace");
  });

  test("prints the full book default in the text-only picker fallback", () => {
    const result = reply(beginPlanning(pocketCfo, state(), []));
    expect(result.text).toContain("[BOOK DEFAULT] Use book default");
    expect(result.text).toContain(pocketCfo.replay!.workflow!.questions[0]!.bookDefault!.text);
  });

  test("compacts a large replay into one trusted execution command", () => {
    const candidateContent = structuredClone(content);
    const candidate = candidateContent.steps.find((step) => step.id === "py-9-01")! as ReplayStep;
    candidate.replay!.playback = {
      mode: "compact",
      phases: ["Create the project.", "Verify the final build."],
    };
    const planning: PlanningSession = { answers: {}, replayMode: "captured" };
    const questions = reply(beginPlanning(candidate, planning, TOOLS));
    const answers = Object.fromEntries(candidate.replay!.workflow!.questions.slice(0, 3).map((question) => [
      question.id,
      question.options.find((option) => option.id === candidate.replay!.workflow!.canonicalAnswers[question.id])!.label,
    ]));
    const next = continuePlanning(candidate, planning, TOOLS, answers);
    expect(next.kind).toBe("reply");

    // Skip the remaining question/interlude details; the compact behavior begins
    // after an approved canonical path has been selected.
    planning.answers = { ...candidate.replay!.workflow!.canonicalAnswers };
    planning.awaiting = { kind: "approval" };
    planning.expectedToolId = questions.toolUse?.id;
    const result = respond({
      messages: [{ role: "user", content: [{
        type: "tool_result",
        tool_use_id: questions.toolUse?.id,
        content: '{"answers":{"Plan":"Approve and build"}}',
      }] }],
      tools: TOOLS,
    }, candidateContent, emptyLog(), { planning });

    expect(result.toolUse?.input.command).toContain("aifirst replay execute py-9-01 --format json");
    expect(result.text).toContain("Create the project.");
    expect(result.text).toContain("running verification once");
  });

  test("guides an unsupported choice back to the book path", () => {
    const planning = state();
    beginPlanning(duckling, planning, TOOLS);
    const fallback = reply(continuePlanning(duckling, planning, TOOLS, "Side-scrolling platformer"));
    expect(fallback.text).toContain("needs an LLM");
    expect(JSON.stringify(fallback.toolUse?.input)).toContain("Use book-recommended answer");

    const resumed = reply(continuePlanning(duckling, planning, TOOLS, "Use book-recommended answer"));
    expect(planning.answers.game_style).toBe("top_down_maze_exploration");
    expect(JSON.stringify(resumed.toolUse?.input)).toContain("What should make the search challenging");
  });

  test("native sequential planning gives unsupported-choice feedback immediately", () => {
    const planning: PlanningSession = { answers: {}, questionMode: "sequential" };
    const first = reply(beginPlanning(duckling, planning, TOOLS));
    const firstInput = JSON.stringify(first.toolUse?.input);
    expect(firstInput).toContain("What style of gameplay");
    expect(firstInput).not.toContain("What should make the search challenging");
    expect(firstInput).not.toContain("What visual style");

    const fallback = reply(continuePlanning(duckling, planning, TOOLS, "Side-scrolling platformer"));
    expect(fallback.text).toContain("This choice needs an LLM");
    expect(JSON.stringify(fallback.toolUse?.input)).toContain("Use book-recommended answer");

    const resumed = reply(continuePlanning(duckling, planning, TOOLS, "Use book-recommended answer"));
    expect(JSON.stringify(resumed.toolUse?.input)).toContain("What should make the search challenging");
    expect(JSON.stringify(resumed.toolUse?.input)).not.toContain("What visual style");
  });

  test("can restart or exit without producing replay operations", () => {
    const planning = state();
    const first = reply(beginPlanning(duckling, planning, TOOLS));
    const firstId = first.toolUse?.id;
    const repeated = reply(repeatPlanning(duckling, planning, TOOLS));
    expect(repeated.toolUse?.id).toBe(firstId);

    const fallback = reply(continuePlanning(duckling, planning, TOOLS, "Multi-level progression"));
    expect(fallback.toolUse?.id).not.toBe(firstId);
    const restarted = reply(continuePlanning(duckling, planning, TOOLS, "Restart planning"));
    expect(planning.answers).toEqual({});
    expect(JSON.stringify(restarted.toolUse?.input)).toContain("What style of gameplay");
    expect(restarted.toolUse?.id).not.toBe(firstId);
    expect(restarted.toolUse?.id).not.toBe(fallback.toolUse?.id);

    continuePlanning(duckling, planning, TOOLS, "Side-scrolling platformer");
    const exited = reply(continuePlanning(duckling, planning, TOOLS, "Exit local learning"));
    expect(exited.text).toContain("AI First Home");
    expect(planning.stepId).toBeUndefined();
    expect("expectedToolId" in planning).toBe(false);
  });

  test("selects an explicitly authored deterministic variant", () => {
    const candidate = structuredClone(duckling);
    candidate.replay!.workflow!.variants = [{
      id: "side_scroller",
      answers: {
        game_style: "side_scrolling_platformer",
        challenge: "collect_siblings",
        art_style: "simple_sprite_images",
      },
      plan: "Build the authored side-scrolling version.",
      operations: [{ type: "write", path: "variant.txt", content: "side scroller\n" }],
    }];
    const planning = state();
    beginPlanning(candidate, planning, TOOLS);
    continuePlanning(candidate, planning, TOOLS, "Side-scrolling platformer");
    continuePlanning(candidate, planning, TOOLS, "Collect siblings (Book Recommended)");
    const approval = continuePlanning(candidate, planning, TOOLS, "Simple sprite images (Book Recommended)");
    expect(approval.kind === "reply" ? approval.reply.text : "").toContain("authored side-scrolling version");
    const run = continuePlanning(candidate, planning, TOOLS, "Approve and build");
    expect(run.kind).toBe("run");
    if (run.kind === "run") {
      expect(run.active.kind).toBe("authored");
      expect(run.active.variantId).toBe("side_scroller");
      expect(run.active.replay.operations[0]).toEqual({ type: "write", path: "variant.txt", content: "side scroller\n" });
    }
  });

  test("parses native AskUserQuestion tool results", () => {
    expect(planningToolResult([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay",
      content: '{"answers":{"Gameplay":"Top-down maze/exploration (Book Recommended)"}}',
    }] }])).toBe("Top-down maze/exploration (Book Recommended)");
    expect(planningToolResult([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay",
      content: 'Your questions have been answered: "What style?"="Top-down maze/exploration (Book Recommended)".',
    }] }])).toBe("Top-down maze/exploration (Book Recommended)");
    expect(planningToolResult([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay+challenge+visual_style",
      content: "User answered Claude's questions:\n· What style? → Top-down\n· What challenge? → Collect siblings\n· What visuals? → Simple sprites",
    }] }])).toEqual({
      "What style?": "Top-down",
      "What challenge?": "Collect siblings",
      "What visuals?": "Simple sprites",
    });
    expect(planningToolResult([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay+challenge+visual_style",
      content: 'User has answered: "Gameplay"="Top-down", "Challenge"="Collect siblings", "Visuals"="Simple sprites".',
    }] }])).toEqual({
      Gameplay: "Top-down",
      Challenge: "Collect siblings",
      Visuals: "Simple sprites",
    });
    expect(planningToolCancelled([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay",
      is_error: true,
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    }] }])).toBe(true);
    expect(planningToolCancelled([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay",
      content: "(no content)",
    }] }])).toBe(true);
    expect(planningToolCancelled([{ role: "user", content: [{
      type: "tool_result",
      tool_use_id: "aifirst_plan_py-9-01_question_gameplay",
      content: '{"answers":{"Gameplay":"Top-down maze/exploration (Book Recommended)"}}',
    }] }])).toBe(false);
  });
});

describe("responder planning integration", () => {
  test("preserves a text-only pre-plan preamble before the first question", () => {
    const candidateContent = structuredClone(content);
    const candidate = candidateContent.steps.find(
      (step) => step.id === "py-9-01",
    )! as ReplayStep;
    candidate.replay!.prePlanEvents = [
      { type: "text", text: "I will clarify the design before planning." },
    ];
    const planning = state();
    const result = respond(
      { messages: [{ role: "user", content: candidate.prompt }], tools: TOOLS },
      candidateContent,
      emptyLog(),
      { planning },
    );
    expect(result.text).toBe("I will clarify the design before planning.");
    expect(result.toolUse?.id).toContain("question_game_style+challenge+art_style");
  });

  test("an exact workflow prompt runs captured read-only preflight before planning", () => {
    const planning = state();
    const first = respond({ messages: [{ role: "user", content: duckling.prompt }], tools: TOOLS }, content, emptyLog(), { planning });
    expect(first.toolUse?.name).toBe("Bash");
    expect(first.toolUse?.id).toBe("aifirst_preplan_py-9-01_0");
    const second = respond({ messages: [{ role: "user", content: [{
      type: "tool_result", tool_use_id: "aifirst_preplan_py-9-01_0", content: "empty", is_error: false,
    }] }], tools: TOOLS }, content, emptyLog(), { planning });
    expect(second.toolUse?.id).toBe("aifirst_preplan_py-9-01_1");
    const result = respond({ messages: [{ role: "user", content: [{
      type: "tool_result", tool_use_id: "aifirst_preplan_py-9-01_1", content: "Python 3.11.9", is_error: false,
    }] }], tools: TOOLS }, content, emptyLog(), { planning });
    expect(result.toolUse?.name).toBe("AskUserQuestion");
    expect(result.toolUse?.id).toContain("question_game_style+challenge+art_style");
    expect(result.nativeBlocks).toContainEqual({
      kind: "text",
      text: expect.stringContaining("greenfield build"),
    });
    expect(planning.stepId).toBe("py-9-01");
  });

  test("a partial duckling prompt confirms before planning", () => {
    const planning = state();
    const confirmation: { stepId?: string; confirmationToolId?: string } = {};
    const first = respond({ messages: [{ role: "user", content: "baby duckling who is trying to find its mother" }], tools: TOOLS }, content, emptyLog(), { planning, confirmation });
    expect(first.toolUse?.name).toBe("AskUserQuestion");
    expect(first.toolUse?.id).toStartWith("aifirst_confirm_");
    expect(confirmation.confirmationToolId).toBe(first.toolUse?.id);
    expect(planning.stepId).toBeUndefined();

    const second = respond({
      messages: [{ role: "user", content: [{
        type: "tool_result",
        tool_use_id: first.toolUse?.id,
        content: '{"answers":{"AI First":"Run this replay"}}',
      }] }],
      tools: TOOLS,
    }, content, emptyLog(), { planning, confirmation });
    expect(second.toolUse?.id).toBe("aifirst_preplan_py-9-01_0");
    expect(planning.stepId).toBeUndefined();
  });

  test("re-presents the active planning question for a stale-only result", () => {
    const planning = state();
    const questions = reply(beginPlanning(editor, planning, TOOLS));
    const stateBeforeStaleResult = structuredClone(planning);
    const repeated = respond({
      messages: [{ role: "user", content: [{
        type: "tool_result",
        tool_use_id: "aifirst_plan_py-10-01_question_stale",
        content: "(no content)",
      }] }],
      tools: TOOLS,
    }, content, emptyLog(), { planning });

    expect(repeated.toolUse?.id).toBe(questions.toolUse?.id);
    expect(planning).toEqual(stateBeforeStaleResult);
  });

  test("uses the active approval when an older planning result is also present", () => {
    const workspace = mkdtempSync(join(tmpdir(), "aifirst-planning-transaction-"));
    const originalCwd = process.cwd();
    process.chdir(workspace);
    try {
      const planning: PlanningSession = { answers: {}, replayMode: "standalone" };
      const questions = reply(beginPlanning(editor, planning, TOOLS));
      const afterQuestions = continuePlanning(editor, planning, TOOLS, JSON.stringify({ answers: {
        level_format: "JSON files (Book Recommended)",
        editor_ui: "Standalone script (Book Recommended)",
        feature_scope: "Core grid placement (Book Recommended)",
      } }));
      expect(afterQuestions.kind).toBe("interlude");
      if (afterQuestions.kind !== "interlude") throw new Error("expected planning interlude");
      const approval = reply(finishPlanningInterlude(editor, planning, TOOLS, afterQuestions.questionId));

      const build = respond({
        messages: [{ role: "user", content: [
          {
            type: "tool_result",
            tool_use_id: questions.toolUse?.id,
            content: JSON.stringify({ answers: { level_format: "JSON files (Book Recommended)" } }),
          },
          {
            type: "tool_result",
            tool_use_id: approval.toolUse?.id,
            content: '{"answers":{"Plan":"Approve and build"}}',
          },
        ] }],
        tools: TOOLS,
      }, content, emptyLog(), { planning });

      expect(build.toolUse?.name).toBe("Write");
      expect(build.toolUse?.id).toBe("aifirst_replay_standalone_py-10-01_0");
      expect(build.text).not.toContain("Approve this plan?");
      expect("expectedToolId" in planning).toBe(false);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("routes a new exercise prompt after the planning question is rejected", () => {
    const planning = state();
    const confirmation: { stepId?: string; stepIds?: string[] } = {};
    const questions = reply(beginPlanning(editor, planning, TOOLS));
    const fallback = respond({
      messages: [{ role: "user", content: [{
        type: "tool_result",
        tool_use_id: questions.toolUse?.id,
        content: JSON.stringify({ answers: {
          level_format: "JSON files (Book Recommended)",
          editor_ui: "In-game edit mode",
          feature_scope: "Fox patrol editing",
        } }),
      }] }],
      tools: TOOLS,
    }, content, emptyLog(), { planning, confirmation });
    expect(fallback.text).toContain("This choice needs an LLM");

    const restarted = respond({
      messages: [{ role: "user", content: [
        {
          type: "tool_result",
          tool_use_id: fallback.toolUse?.id,
          is_error: true,
          content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
        },
        { type: "text", text: "duckling" },
      ] }],
      tools: TOOLS,
    }, content, emptyLog(), { planning, confirmation });
    expect(restarted.text).toContain("Several AI First exercises may match this prompt");
    expect(restarted.text).not.toContain("This choice needs an LLM");
    expect(restarted.toolUse?.id).toStartWith("aifirst_choose_replay_");
    expect(planning.stepId).toBeUndefined();
  });

  test("ends planning cleanly when a native question returns no content", () => {
    const planning = state();
    const questions = reply(beginPlanning(editor, planning, TOOLS));
    const cancelled = respond({
      messages: [{ role: "user", content: [{
        type: "tool_result",
        tool_use_id: questions.toolUse?.id,
        content: "(no content)",
      }] }],
      tools: TOOLS,
    }, content, emptyLog(), { planning });
    expect(cancelled.text).toBe("Planning cancelled. No files were changed and no progress was recorded.");
    expect(cancelled.toolUse).toBeUndefined();
    expect(planning.stepId).toBeUndefined();
  });

  test("session-title requests do not start or reset planning", () => {
    const planning = state();
    const result = respond({
      messages: [{
        role: "user",
        content: `<session>\n${duckling.prompt}\n</session>\n\nWrite the title in the predominant language of the session.`,
      }],
      tools: TOOLS,
    }, content, emptyLog(), { planning });
    expect(result.text).toBe("Save the Duckling");
    expect(result.stopReason).toBe("end_turn");
    expect(planning.stepId).toBeUndefined();
  });
});
