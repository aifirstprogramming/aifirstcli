# aifirst

The companion CLI for the AI First book series. It serves each book's exact
Python and Java examples, runs them in your per-book workspace, records your
progress, and installs the AI First skill into Claude Code, Codex, Antigravity
and VS Code.

```sh
npm install -g aifirst
aifirst            # open AI First Home
aifirst init       # add the book skill to your AI tools
```

Or run it without installing: `npx -y aifirst next`.

Needs Node.js 18 or later. npm installs the prebuilt binary for your platform
(`@aifirstprogramming/cli-<os>-<arch>`) as an optional dependency; this package
is a small launcher for it. Update with `npm install -g aifirst@latest`.

The standalone installer needs no Node.js:

- macOS, Linux or WSL: `curl -fsSL https://aifirstprogramming.com/install.sh | bash`
- Windows (PowerShell): `irm https://aifirstprogramming.com/install.ps1 | iex`

Source, issues and the privacy policy: https://github.com/aifirstprogramming/aifirstcli
