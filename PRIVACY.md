# Privacy

This policy covers the `aifirst` CLI and the AI First plugin packages for Claude
Code, Codex and other coding agents.

## What is collected

Nothing. There is no telemetry, no account, and no AI First server that
receives data. The CLI and plugins never send source code, project contents,
learner progress or personal information to AI First Programming.

## What stays on your machine

- **Learner progress:** a plain JSON file under `~/.aifirst/` (`%LOCALAPPDATA%\aifirst` on Windows), which
  you can read, edit or delete. `aifirst reset --all` clears it.
- **Exercise files:** written to your per-book workspace, `~/aifirst/py` or
  `~/aifirst/java` by default.
- **Agent integration:** when you run `aifirst init` or `aifirst skill install`,
  the skill, slash commands and optional command permissions are written into
  the selected agents' own configuration folders. `aifirst skill remove` takes
  them out again.

## Network access

Network access happens only when you ask for something that needs it:

- installing or updating the CLI downloads published files from
  aifirstprogramming.com and GitHub Releases, or from the npm registry when you
  install through npm or a plugin falls back to `npx`;
- installing an exercise's dependencies runs your language's package manager,
  after you confirm, against the package sources already configured on your
  system;
- local learning and replay use an `aifirst` service on the loopback interface
  only; and
- commands that start an AI tool you have installed let that tool contact its
  own provider, under that tool's own settings and privacy policy.

The CLI never handles or forwards your AI provider credentials.

## Questions

Open an issue at https://github.com/aifirstprogramming/aifirstcli/issues.
