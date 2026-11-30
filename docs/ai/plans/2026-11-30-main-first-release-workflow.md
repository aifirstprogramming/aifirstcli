---
feature_id: main-first-release-workflow
date: 2026-11-30
kind: decision-note
shipped: false
---

# Decision note: land fixes on main and release from main

This is a decision note, not a verbatim plan. It records how changes and
releases flow between branches from v0.13.7 on.

## Problem

From v0.13.2 through v0.13.7, releases were cut from a long-lived
`release/v0.13.2` branch while `main` kept receiving its own pull requests and
the content-sync bot's commits. Fixes landed on whichever branch was being
worked on, so the two diverged in both directions:

- The multi-step Learn fix (#25) was on `main` but not on the release line,
  so v0.13.5 nearly shipped without it.
- Merging `main` into the release line (#30) hit real conflicts in
  `src/commands/run.ts`, `src/commands/replay.ts` and `src/learn/native.ts`,
  because both sides had changed the same code independently.
- Each release needed a second pull request only to bring the version bump
  back to `main` (#35 and #36, #38 and #39).
- The content pin flipped between the bot's tag form on `main` and the exact
  commit form used for releases.

## Decision

- **Fixes land on `main` first**, through a pull request, as they already do
  for the content-sync bot.
- **A release is one pull request plus a tag on `main`.** The release-prep
  pull request bumps `version` in `package.json` and pins `@aifirst/content` to
  its exact commit rather than a tag, as earlier release preparations did, so
  the build does not follow a moved tag. After it merges, an annotated tag
  `vX.Y.Z` ("AI First CLI vX.Y.Z") on the merged commit starts the Release
  workflow, which runs on any `v*` tag push and needs no change.
- **No long-lived release branch.** When a hotfix must ship while `main` holds
  unreleased work that should not go out, branch from the last tag, cherry-pick
  the fix, tag that branch, and delete it once the fix is also on `main`.
- **`release/v0.13.2` stays as history.** It is fully merged into `main`, and
  the tags `v0.13.2` through `v0.13.7` already record what shipped. It takes no
  new commits.

## Alternatives considered

- **Keep releasing from a long-lived release branch and merge back.** This
  suits a `main` that carries large unreleased work. Nothing like that existed
  here, and every release paid for two-way merges and conflicts.
- **Release from `main` but fast-forward a release branch before each tag.**
  This keeps a "what shipped" branch pointer, but the tags already do that.

## Consequences

- `main` must stay releasable. Every pull request already runs the full
  check on macOS, Ubuntu and Windows, plus the book walk.
- The content-sync bot still pins by tag on `main`; the release-prep pull
  request converts that to the exact commit. Having the bot pin exact commits
  would remove that step and is left as a follow-up.
