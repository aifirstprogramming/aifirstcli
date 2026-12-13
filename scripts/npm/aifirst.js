#!/usr/bin/env node
// AI First npm wrapper. npm installed the prebuilt binary for this machine as
// an optional dependency (@aifirstprogramming/cli-<platform>-<arch>); this runs
// it and passes the exit code and signals through. No dependencies and no
// install scripts: runs under Node 18+ and Bun.
'use strict';

const { spawn } = require('child_process');
const { chmodSync, existsSync, statSync } = require('fs');
const path = require('path');

const SCOPE = '@aifirstprogramming';
const SUPPORTED = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];
const INSTALLERS = [
  'Or install the standalone CLI instead:',
  '  macOS, Linux, WSL:   curl -fsSL https://aifirstprogramming.com/install.sh | bash',
  '  Windows PowerShell:  irm https://aifirstprogramming.com/install.ps1 | iex',
];

function fail(lines) {
  process.stderr.write(lines.map((l) => 'aifirst: ' + l).join('\n') + '\n');
  process.exit(3);
}

const key = process.platform + '-' + process.arch;
const name = SCOPE + '/cli-' + key;
let pkgDir;
try {
  pkgDir = path.dirname(require.resolve(name + '/package.json'));
} catch {
  fail([
    SUPPORTED.includes(key)
      ? 'the binary package ' + name + ' is not installed.'
      : 'there is no prebuilt binary for ' + key + ' (supported: ' + SUPPORTED.join(', ') + ').',
    'npm installs it as an optional dependency; installs with --omit=optional or',
    '--no-optional skip it. Reinstall without that flag: npm install -g aifirst',
  ].concat(INSTALLERS));
}

const binary = path.join(pkgDir, 'bin', process.platform === 'win32' ? 'aifirst.exe' : 'aifirst');
if (!existsSync(binary)) fail(['the binary is missing from ' + pkgDir + '. Reinstall: npm install -g aifirst'].concat(INSTALLERS));
if (process.platform !== 'win32') {
  try {
    // Some package managers drop the executable bit.
    if ((statSync(binary).mode & 0o111) === 0) chmodSync(binary, 0o755);
  } catch {
    /* spawn reports it if the binary still can't run */
  }
}

// Tell the CLI npm started it, so `aifirst update` leaves upgrades to npm (or
// to the plugin that pins this version) instead of overwriting the binary.
const env = Object.assign({}, process.env);
if (!env.AIFIRST_LAUNCHER) {
  const own = require(path.join(__dirname, '..', 'package.json')).version;
  const viaNpx = /[\\/]_npx[\\/]/.test(__dirname);
  env.AIFIRST_LAUNCHER = (viaNpx ? 'npx:' : 'npm:') + own;
}

const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit', env });
const forward = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const relay = {};
for (const signal of forward) {
  relay[signal] = () => {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  };
  try {
    process.on(signal, relay[signal]);
  } catch {
    /* not supported on this platform */
  }
}
child.on('error', (e) => fail(['could not run ' + binary + ': ' + e.message].concat(INSTALLERS)));
child.on('exit', (code, signal) => {
  for (const s of forward) process.removeListener(s, relay[s]);
  if (signal) process.kill(process.pid, signal);
  else process.exit(code === null ? 1 : code);
});
