---
description: Run a specific AI First book exercise by id, with the book's exact code.
argument-hint: <exercise-id, e.g. py-2-06>
---

Run `aifirst run $ARGUMENTS --format json`.

That writes the book's code, executes it, and records the exercise only if it ran.
Present the code **verbatim** (no reformatting, no renaming, no added comments),
then the exercise's own `Explanation:` rather than one you write, then the
program's actual output. For a multi-step exercise, note that each step modifies
the previous result.

If it fails with `needs_interactive_run`, the exercise reads input: ask me to run
`!aifirst run $ARGUMENTS` myself so I can type the answers.

If `aifirst` is not found, or `aifirst compat 0.17.1` fails, use `npx -y aifirst@0.17.1` in its place.
