'use strict';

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
// WIN-POLICY-PATH-BAKED — `bun build` (the desktop main bundle) embeds this YAML at the require below but bakes `__dirname`
// as the build host's folder. The packaged app runs under Electron's Node (no `Bun`), so a file read from `__dirname` opened
// e.g. C:\\wsign\\src-0417\\graphs\\… on the person's PC → ENOENT → first-run detect stopped at «Checking this computer…»
// (12-17 Azure Win11 x64 · signed 0.4.17). A bundle always uses the policy it embedded — even when the baked folder exists on
// the machine running it. Unbundled = Node itself loaded this file: its module cache holds this very module record under
// `__filename` (a bundle's wrapper module is never in Node's cache — its baked `__filename` names a file Node did not load).
// Only plain, unbundled Node (repository · npm package postinstall) reads the file beside it.
function unbundledNode() {
  if (typeof Bun !== 'undefined' || typeof module !== 'object' || module === null) return false;
  const cached = typeof require === 'function' && require.cache ? require.cache[__filename] : undefined;
  return cached !== undefined && cached.exports === module.exports;
}
function getPolicy() {
  return policy ??= unbundledNode()
    ? require('yaml').parse(require('node:fs').readFileSync(resolve(__dirname, '../../graphs/policies/shell-profiles.yaml'), 'utf8'))
    : require('../../graphs/policies/shell-profiles.yaml');
}
// Same two forms for the pwsh runtime lock (WIN-PWSH7-CHILD-FIRST). Read raw here, not through win-pwsh-runtime.ts: that
// module imports this file (cycle) and Electron's Node cannot require TypeScript. win-pwsh-runtime.ts validates the same
// YAML · the paths and marker name below are pinned to its exports by src/platform/win-powershell-child.test.ts.
let runtimeLock;
function getRuntimeLock() {
  return runtimeLock ??= unbundledNode()
    ? require('yaml').parse(require('node:fs').readFileSync(resolve(__dirname, '../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'))
    : require('../../graphs/policies/win-pwsh-runtime.lock.yaml');
}
const RUNTIME_MARKER = '.elanous-runtime.json';

function legacyPowerShell(parent = process.env) {
  const { powershell_child, profiles } = getPolicy();
  const [location] = profiles.powershell.locations;
  const root = parent[location.root] || parent.SYSTEMROOT;
  return win32.join(root && win32.isAbsolute(root) ? root : powershell_child.system_root, location.path);
}

// WIN-PWSH7-BUNDLED-DOCTOR-VERIFY — the desktop bundle is used only where the doctor could also say «rejected». The doctor writes
// that flag in the user runtime folder. A folder it cannot write (or a flag that cannot be read) hides a rejection, so there the
// bundle is skipped and the user's own runtime, the system pwsh 7 or 5.1 answers instead.
const refusedBundles = new Set();
/** The doctor's last answer for this bundle, kept in this process: a rejection holds here even when the flag could not be written. */
function refuseBundledPowerShell(dir, refused = true) {
  const key = win32.normalize(dir).toLowerCase();
  if (refused) refusedBundles.add(key); else refusedBundles.delete(key);
}
const recordable = new Map();
function canRecordRejection(root) {
  if (process.platform !== 'win32') return true; // no Windows folder to try here
  if (!recordable.has(root)) {
    const fs = require('node:fs');
    const probe = win32.join(root, `.record-check-${process.pid}`);
    let ok = false;
    try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(probe, ''); ok = true; } catch { /* not writable */ }
    try { fs.rmSync(probe, { force: true }); } catch { /* an empty file stays behind */ }
    recordable.set(root, ok);
  }
  return recordable.get(root);
}
/** False only when the flag is known to be absent. existsSync alone also says «absent» for a folder this user may not read. */
function flagMayExist(fs, flag) {
  if (fs.existsSync(flag)) return true;
  if (!fs.statSync) return false;
  try { fs.statSync(flag); return true; } catch (error) { return error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR'; }
}

function resolvePowerShell(parent = process.env, options = {}) {
  const { powershell_child: config, profiles: shells } = getPolicy();
  // WIN-PWSH7-CHILD-FIRST — the Elanous-owned pwsh 7 first: desktop bundle (`bundled_env`) → user scope. A folder counts
  // only when its marker (written last, after the hash and Authenticode checks) names the lock's version · this machine's
  // arch · the lock's ZIP SHA256 and pwsh.exe is there; otherwise it is skipped. No probe and no signature check per spawn —
  // doctor re-verifies the folder (WINDOWS-PS-AUTOMATION §0.2).
  const lock = getRuntimeLock();
  const fs = options.fs ?? require('node:fs');
  const arch = (parent.PROCESSOR_ARCHITEW6432 || parent.PROCESSOR_ARCHITECTURE || '').toUpperCase() === 'ARM64' ? 'arm64' : 'x64';
  const zipSha256 = lock?.arch?.[arch]?.sha256;
  const userRoot = parent.LOCALAPPDATA && win32.isAbsolute(parent.LOCALAPPDATA) && lock?.dir
    ? win32.join(parent.LOCALAPPDATA, 'Elanous', 'runtime', lock.dir) : undefined;
  const bundle = config.bundled_env && parent[config.bundled_env];
  const rejected = bundle && (!userRoot || refusedBundles.has(win32.normalize(bundle).toLowerCase())
    || flagMayExist(fs, win32.join(userRoot, config.bundled_skip)) || !(options.canRecord ?? canRecordRejection)(userRoot));
  const own = typeof lock?.version === 'string' && typeof lock.dir === 'string' && typeof zipSha256 === 'string' ? [
    rejected ? undefined : bundle,
    userRoot && win32.join(userRoot, lock.version),
  ] : [];
  for (const dir of own) {
    if (!dir || !win32.isAbsolute(dir)) continue;
    let marker;
    try { marker = JSON.parse(fs.readFileSync(win32.join(dir, RUNTIME_MARKER), 'utf8')); } catch { continue; }
    if (marker?.schema !== 1 || marker.version !== lock.version || marker.arch !== arch || marker.zipSha256 !== zipSha256) continue;
    const file = win32.join(dir, 'pwsh.exe');
    if (fs.existsSync(file)) return { file, version: lock.version };
  }
  const probe = options.probe ?? spawnSync;
  const opts = { env: parent, windowsHide: true, encoding: 'utf8', timeout: Math.max(1, config.probe_timeout_ms) };
  const paths = shells.pwsh.locations.map(({ root, path }) =>
    parent[root] && win32.isAbsolute(parent[root]) ? win32.join(parent[root], path) : undefined);
  for (const file of new Set([...paths, options.discovered])) {
    if (!file || !win32.isAbsolute(file) || !/[\\/]pwsh\.exe$/i.test(file)) continue;
    if (rejected && win32.normalize(file).toLowerCase() === win32.join(bundle, 'pwsh.exe').toLowerCase()) continue;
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

module.exports = { spawnWindowsPowerShell, windowsPowerShellEnv, resolvePowerShell, legacyPowerShell, refuseBundledPowerShell };
