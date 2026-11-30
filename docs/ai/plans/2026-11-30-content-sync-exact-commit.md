---
feature_id: content-sync-exact-commit
date: 2026-11-30
kind: decision-note
shipped: false
---

# Decision note: the content-sync bot pins exact commits

This is a decision note, not a verbatim plan. It closes the follow-up left in
the [main-first release workflow note](2026-11-30-main-first-release-workflow.md).

## Problem

The content-sync workflow pinned `@aifirst/content` by tag
(`github:aifirstprogramming/aifirstcontent#v2.0.1`), while releases pin the
exact commit (`#834fab16...`) so a build cannot follow a moved tag. Every
release-prep pull request had to convert the bot's tag pin by hand, and the two
forms kept flipping between branches.

## Decision

- The workflow now runs `bun scripts/pin-content.ts "$TAG"`. The script asks
  `git ls-remote` for the tag and pins the commit it points to. For an
  annotated tag it uses the peeled `^{}` line, so the pin is the commit and not
  the tag object; a lightweight tag's own line is used directly.
- It refuses a tag the content repository does not have, and anything that is
  not a full 40-character commit hash, so a bad dispatch fails the run instead
  of writing a broken pin.
- The bot's commit message now names the new exact-commit pin and the tag it
  came from.
- The existing check that the installed content version matches the tag is
  unchanged, so a pin that resolves to the wrong release still fails the run.
- Release-prep pull requests no longer convert the pin; they bump `version`
  with content already pinned to an exact commit.

## Evidence

Observed on Linux:

| Run | Exit | Result |
| --- | --- | --- |
| New tests before the script existed | 1 | The test file could not load `scripts/pin-content.ts` |
| `test/pin-content.test.ts` after | 0 | 7 pass: annotated, lightweight and prefix-sharing tags, a missing tag, a short hash, the pin string, and the workflow calling the script |
| `bun scripts/pin-content.ts v2.0.1` against the real repository | 0 | Pinned `834fab16fd633c06d0745cfb6804b21d2261db6d`, the same commit `main` already pins |
| `bun run typecheck` | 0 | |

The workflow itself runs only on a content release, so its next real run is
the first end-to-end check.
