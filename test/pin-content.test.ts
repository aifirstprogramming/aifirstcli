import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commitForTag, contentPin } from "../scripts/pin-content";

const TAG_OBJECT = "3915c0ba3a83aeea6ddbc4e925a354850aea2ce8";
const COMMIT = "834fab16fd633c06d0745cfb6804b21d2261db6d";

describe("content pin", () => {
  test("uses the commit an annotated tag points to, not the tag object", () => {
    const output = `${TAG_OBJECT}\trefs/tags/v2.0.1\n${COMMIT}\trefs/tags/v2.0.1^{}\n`;
    expect(commitForTag(output, "v2.0.1")).toBe(COMMIT);
  });

  test("uses a lightweight tag's own commit", () => {
    expect(commitForTag(`${COMMIT}\trefs/tags/v2.0.2\n`, "v2.0.2")).toBe(COMMIT);
  });

  test("ignores other tags that share a prefix", () => {
    const output = `${TAG_OBJECT}\trefs/tags/v2.0.10^{}\n${COMMIT}\trefs/tags/v2.0.1\n`;
    expect(commitForTag(output, "v2.0.1")).toBe(COMMIT);
  });

  test("refuses a tag the content repository does not have", () => {
    expect(() => commitForTag(`${COMMIT}\trefs/tags/v2.0.1\n`, "v9.9.9")).toThrow("v9.9.9");
  });

  test("refuses anything that is not a full commit hash", () => {
    expect(() => commitForTag("834fab1\trefs/tags/v2.0.1\n", "v2.0.1")).toThrow();
  });

  test("writes the exact-commit dependency string", () => {
    expect(contentPin(COMMIT)).toBe(`github:aifirstprogramming/aifirstcontent#${COMMIT}`);
  });
});

describe("content sync workflow", () => {
  const workflow = readFileSync(join(import.meta.dir, "..", ".github", "workflows", "content-sync.yml"), "utf8");

  test("pins the released tag's exact commit through the script", () => {
    expect(workflow).toContain('bun scripts/pin-content.ts "$TAG"');
    expect(workflow).not.toContain("aifirstcontent#'+process.env.TAG");
  });
});
