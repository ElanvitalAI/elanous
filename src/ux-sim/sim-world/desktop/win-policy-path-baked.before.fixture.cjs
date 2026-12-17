'use strict';
// FIXTURE (WIN-POLICY-PATH-BAKED red proof): src/platform/win-powershell-child.cjs as of 0.4.17 cut 258c1fe5 — do not import.

// Shared by the shell adapter, plain Node postinstall and desktop signing.
// Let 5.1 rebuild its own defaults, including redirected Documents. Windows
// environment names are case-insensitive even when a JS object holds aliases.
function windowsPowerShellEnv(file, parent = process.env) {
  // A cmd /c fix line can also start with a quoted absolute executable.
  const executable = /^\s*(?:"([^"]+)"|(\S+))/.exec(file);
  const name = executable?.[1] ?? executable?.[2];
  const legacy = /(?:^|[\\/])powershell(?:\.exe)?$/i;
  if (!legacy.test(file) && !legacy.test(name)) return parent;
  const env = { ...parent };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key];
  }
  return env;
}

const { win32, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
let policy;
function getPolicy() {
  // Bun embeds YAML. Plain Node (npm postinstall) reads the same policy.
  return policy ??= typeof Bun !== 'undefined' ? require('../../graphs/policies/shell-profiles.yaml')
    : require('yaml').parse(require('node:fs').readFileSync(resolve(__dirname, '../../graphs/policies/shell-profiles.yaml'), 'utf8'));
}

function legacyPowerShell(parent = process.env) {
  const { powershell_child, profiles } = getPolicy();
  const [location] = profiles.powershell.locations;
  const root = parent[location.root] || parent.SYSTEMROOT;
  return win32.join(root && win32.isAbsolute(root) ? root : powershell_child.system_root, location.path);
}

function resolvePowerShell(parent = process.env, options = {}) {
  const { powershell_child: config, profiles: shells } = getPolicy();
  const probe = options.probe ?? spawnSync;
  const opts = { env: parent, windowsHide: true, encoding: 'utf8', timeout: Math.max(1, config.probe_timeout_ms) };
  const paths = shells.pwsh.locations.map(({ root, path }) =>
    parent[root] && win32.isAbsolute(parent[root]) ? win32.join(parent[root], path) : undefined);
  for (const file of new Set([options.runtime ?? config.runtime, ...paths, options.discovered])) {
    if (!file || !win32.isAbsolute(file) || !/[\\/]pwsh\.exe$/i.test(file)) continue;
    const result = probe(file, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], opts);
    const version = result?.stdout?.trim();
    if (result?.status === 0 && /^7\.\d+\.\d+(?:[-+].*)?$/.test(version)) return { file, version };
  }
  return { file: legacyPowerShell(parent), version: null };
}

// Keep each caller's sync/async transport, timeouts, redirection and error contract.
function spawnWindowsPowerShell(run, args, parent = process.env, file, options) {
  if (!file || /^powershell(?:\.exe)?$/i.test(file)) file = resolvePowerShell(parent, options).file;
  const argv = typeof args === 'string' ? ['-Command', args] : args;
  const flags = argv.some(arg => /^-noprofile$/i.test(arg)) ? argv : ['-NoProfile', ...argv];
  return run(file, flags, windowsPowerShellEnv(file, parent));
}

module.exports = { spawnWindowsPowerShell, windowsPowerShellEnv, resolvePowerShell, legacyPowerShell };
