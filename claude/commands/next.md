---
description: Show my next unfinished AI First book exercise and coach me through it.
---

Run `aifirst next --format json`.

If it reports `"needsBookChoice": true`, ask me which book I'm reading and set it
with `aifirst book <tag>` before going further.

That only shows the exercise: it writes, runs and records nothing. Present the
exercise title and its first prompt. Let me attempt the prompt myself first — do not
reveal the book's answer until I ask or I've tried. When I'm ready to run it, run
`aifirst run <id> --format json` (or `aifirst next --run --format json`),
which writes the code, runs it, and records the exercise. Present the code, then the
exercise's `Explanation:`, then the real output it produced.

If `aifirst` is not found, or `aifirst compat 0.17.3` fails, use `npx -y aifirst@0.17.3` in its place.
