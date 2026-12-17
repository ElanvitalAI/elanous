// WIN-NODE-VERIFY-FAIL-SELF-HEAL — a managed Node that fails `node -v` / `npx -v` verification must not be a dead end.
//   1. Fresh install whose npx is broken (antivirus strips npx-cli.js) → doctor --fix row fails with a clear next step,
//      the broken copy is moved aside (renamed, not deleted), and %LOCALAPPDATA%\elanous\tools\node is left empty.
//   2. Second `doctor --fix --yes` on a healthy network → fresh download, new folder verified, moved-aside copy kept.
//   3. A broken copy already sitting in the install folder (left by the #46888 code) → one run moves it aside and repairs.
//   4. Re-verification fails while a previous working Node was installed → previous one restored in place.
//   5. Edges: npx is probed with the install folder first on PATH · feed-row locale is LC_ALL → LC_MESSAGES → LANG.
// Nothing here returns the expected value directly: node.exe / npx.cmd / npm.cmd are real files on disk, run as real
// processes (/bin/sh), and the scene reads their stdout/exit code. Windows paths map onto a temp directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { applyDoctorFixes, planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { feedDownloadLine } from '../../../cli/doctor-onboarding.js';
import { defaultInstallExtractedDir, type WinNodeInstallDeps } from '../../../platform/win-node-install.js';
import type { SimWorldScenario } from '../types.js';

// Independent literals — not read back from the policy module.
const POLICY_VERSION = 'v26.15.0';
const OLDER_WORKING = 'v26.10.0';
const NPX_VERSION = '11.6.2';
const LOCAL = 'C:\\Users\\student\\AppData\\Local';
const INSTALL_DIR = 'C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node';
const TOOLS_DIR = 'C:\\Users\\student\\AppData\\Local\\elanous\\tools';
const SHASUMS_URL = 'https://nodejs.org/dist/v26.15.0/SHASUMS256.txt';
const ZIP_URL = 'https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip';
const FIXED_NOW = Date.UTC(2026, 11, 17, 9, 30, 0);

interface Host {
  root: string;
  env: Record<string, string>;
  userPath: string;
  pathWrites: number;
  downloads: string[];
  /** Antivirus strips node_modules\npm\bin\npx-cli.js right after extraction. */
  antivirusStripsNpx: boolean;
  processes: string[];
  /** cmd.exe's current directory — searched before PATH for a bare command name. */
  cwd?: string;
  /** Rename EPERM (a file in the folder held open) for renames out of this folder. */
  lockedDir?: string;
  /** Renames out of lockedDir that still succeed before the lock bites (the previous copy moves aside first). */
  lockSkip?: number;
}

const real = (host: Host, winPath: string) => join(host.root, ...win32.normalize(winPath).replace(':', '').split('\\').filter(Boolean));

function writeExe(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** Lay out a Node folder the way the official zip does: node.exe, npm.cmd, npx.cmd and the npm package. */
function layNodeFolder(host: Host, winDir: string, version: string, opts: { npxCli: boolean; home?: string }) {
  const d = real(host, winDir);
  writeExe(join(d, 'node.exe'), `echo "${version}"`);
  writeExe(join(d, 'npm.cmd'), `echo "${NPX_VERSION}"`);
  writeExe(join(d, 'npx.cmd'), npxShim(opts.home ?? winDir));
  if (opts.npxCli) {
    mkdirSync(join(d, 'node_modules', 'npm', 'bin'), { recursive: true });
    writeFileSync(join(d, 'node_modules', 'npm', 'bin', 'npx-cli.js'), '// npx\n');
  }
}

function createHost(): Host {
  const root = mkdtempSync(join(tmpdir(), 'win-node-heal-'));
  return {
    root,
    env: {
      LOCALAPPDATA: LOCAL,
      APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
      USERPROFILE: 'C:\\Users\\student',
      SystemRoot: 'C:\\Windows',
      PATH: 'C:\\Windows\\System32;C:\\Windows',
    },
    userPath: '',
    pathWrites: 0,
    downloads: [],
    antivirusStripsNpx: false,
    processes: [],
  };
}

function resolveAllOnPath(host: Host, name: string, path: string): string[] {
  const hits: string[] = [];
  for (const entry of path.split(';').filter(Boolean)) {
    // Like Windows: a relative PATH entry resolves against the current directory.
    const dir = win32.isAbsolute(entry) ? entry : host.cwd ? win32.join(host.cwd, entry) : entry;
    for (const file of name.includes('.') ? [name] : [`${name}.exe`, `${name}.cmd`]) {
      const candidate = win32.join(dir, file);
      if (existsSync(real(host, candidate))) { hits.push(candidate); break; }
    }
  }
  return hits;
}

function resolveOnPath(host: Host, name: string, path: string): string | null {
  return resolveAllOnPath(host, name, path)[0] ?? null;
}

/** Run a Windows "executable" from the mapped disk as a real child process. */
function exec(host: Host, winExe: string, args: readonly string[], path: string) {
  host.processes.push(`${winExe} ${args.join(' ')}`);
  const r = spawnSync('/bin/sh', [real(host, winExe), ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SIM_WIN_PATH: path } as Record<string, string> as NodeJS.ProcessEnv,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const isPowerShell = (cmd: string) => /(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/i.test(cmd);

function zipBytes() { return new TextEncoder().encode(`official node ${POLICY_VERSION} win-x64 zip`); }

function winNodeDeps(host: Host): WinNodeInstallDeps {
  return {
    platform: 'win32',
    arch: 'x64',
    env: host.env,
    locale: 'en',
    exists: p => existsSync(real(host, p)),
    getUserPath: () => host.userPath,
    setUserPath: next => { host.userPath = next; host.pathWrites++; return true; },
    broadcastEnvChange: () => true,
    fetchText: url => {
      host.downloads.push(url);
      const digest = createHash('sha256').update(zipBytes()).digest('hex');
      return url === SHASUMS_URL ? { ok: true, text: `${digest}  node-v26.15.0-win-x64.zip\n` } : { ok: false, error: `unexpected ${url}` };
    },
    fetchBytes: url => {
      host.downloads.push(url);
      return url === ZIP_URL ? { ok: true, bytes: zipBytes() } : { ok: false, error: `unexpected ${url}` };
    },
    mkdtemp: prefix => { const dir = prefix + 'sim'; mkdirSync(real(host, dir), { recursive: true }); return dir; },
    writeFile: (p, data) => { mkdirSync(dirname(real(host, p)), { recursive: true }); writeFileSync(real(host, p), data); },
    extractZip: (_zip, dest) => {
      const inner = win32.join(dest, `node-${POLICY_VERSION}-win-x64`);
      // The staged npx shim names its final home (the real cmd shim resolves %~dp0 at run time).
      layNodeFolder(host, inner, POLICY_VERSION, { npxCli: true, home: INSTALL_DIR });
      if (host.antivirusStripsNpx) rmSync(join(real(host, inner), 'node_modules', 'npm', 'bin', 'npx-cli.js'));
      return { ok: true };
    },
    installExtractedDir: (src, dest) => defaultInstallExtractedDir(src, dest, (from, to) => {
      mkdirSync(dirname(real(host, to)), { recursive: true });
      renameSync(real(host, from), real(host, to));
    }),
    removeTree: p => rmSync(real(host, p), { recursive: true, force: true }),
    renameDir: (from, to) => {
      if (host.lockedDir && win32.normalize(from).toLowerCase() === win32.normalize(host.lockedDir).toLowerCase()
        && (host.lockSkip = (host.lockSkip ?? 0) - 1) < 0) {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), { code: 'EPERM' });
      }
      renameSync(real(host, from), real(host, to));
    },
    now: () => FIXED_NOW,
    run: (cmd, args, env) => {
      const path = env?.PATH ?? host.env.PATH!;
      if (isPowerShell(cmd)) {
        const script = args.join(' ');
        if (script.includes("GetEnvironmentVariable('Path','Machine')")) {
          return { code: 0, stdout: [host.env.PATH, host.userPath].filter(Boolean).join(';') };
        }
        return null;
      }
      if (cmd === 'where' && args[0]) {
        // Like where.exe: the current directory is listed before the PATH matches.
        // where.exe lists every match: the current directory first, then each PATH entry in order.
        const hits = [...(host.cwd ? resolveAllOnPath(host, args[0], host.cwd) : []), ...resolveAllOnPath(host, args[0], path)];
        return hits.length ? { code: 0, stdout: hits.map(h => `${h}\r\n`).join('') } : { code: 1, stdout: '' };
      }
      if (cmd === 'cmd' && args[0] === '/d' && args[1] === '/c' && args[2]) {
        const target = win32.isAbsolute(args[2]) ? args[2] : resolveOnPath(host, args[2], host.cwd ? `${host.cwd};${path}` : path);
        if (!target || !existsSync(real(host, target))) return { code: 1, stdout: '', stderr: 'not recognized' };
        return exec(host, target, args.slice(3), path);
      }
      if (win32.isAbsolute(cmd) && existsSync(real(host, cmd))) return exec(host, cmd, args, path);
      return null;
    },
  };
}

/** Like npx.cmd: needs `node` of its own folder first on PATH and npm's npx-cli.js beside it. */
function npxShim(winDir: string): string {
  return [
    `self='${winDir}'`,
    'case "$SIM_WIN_PATH" in "$self"|"$self;"*) ;; *) echo "\'node\' is not recognized as an internal or external command" >&2; exit 9 ;; esac',
    `[ -f "$(dirname "$0")/node_modules/npm/bin/npx-cli.js" ] || { echo "Error: Cannot find module npx-cli.js" >&2; exit 1; }`,
    `echo "${NPX_VERSION}"`,
  ].join('\n');
}

function doctorDeps(host: Host) {
  return {
    // Synthetic Windows env: no Next.js process defaults injected.
    env: host.env as Record<string, string> as NodeJS.ProcessEnv,
    home: host.env.USERPROFILE!,
    arch: 'x64',
    readiness: { platform: 'win32' as const, rgOnPath: true, codexOnPath: true, nodeOnPath: false },
    winNode: winNodeDeps(host),
  } satisfies DoctorFixDeps;
}

function doctorFixRow(host: Host) {
  const applied = applyDoctorFixes(doctorDeps(host), true, new Set(['win-node']));
  return applied.items.find(i => i.id === 'win-node');
}

function doctorFix(host: Host) {
  const row = doctorFixRow(host);
  assert.ok(row, 'doctor --fix produced a win-node row');
  return row;
}

function siblings(host: Host, tag: string): string[] {
  const dir = real(host, TOOLS_DIR);
  return existsSync(dir) ? readdirSync(dir).filter(n => n.startsWith(`node.${tag}-`)).sort() : [];
}

/** Independent observation: run the installed files ourselves, the way a new terminal would. */
function observe(host: Host, winDir: string) {
  const path = `${winDir};${host.env.PATH}`;
  const node = exec(host, win32.join(winDir, 'node.exe'), ['-v'], path);
  const npx = exec(host, win32.join(winDir, 'npx.cmd'), ['-v'], path);
  return { node: node.code === 0 ? node.stdout.trim() : null, npx: npx.code === 0 ? npx.stdout.trim() : null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NODE-VERIFY-HEAL',
    title: 'Windows native doctor --fix: broken managed Node is moved aside and repaired on the next run (previous working Node restored)',
    async run(ctx) {
      const hosts: Host[] = [];
      try {
        // 1. Fresh install, antivirus strips npx-cli.js → failed row, broken copy moved aside, install folder empty.
        const host = createHost(); hosts.push(host);
        host.antivirusStripsNpx = true;
        const first = doctorFix(host);
        assert.equal(first.result, 'failed');
        assert.match(first.reason ?? '', /installed npx -v exited 1/);
        assert.match(first.reason ?? '', /failed copy moved aside to C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node\.broken-20261217093000/);
        assert.match(first.reason ?? '', /run `elanous doctor --fix --yes` again for a fresh download/);
        assert.equal(existsSync(real(host, INSTALL_DIR)), false, 'broken copy is not left in the install folder');
        assert.deepEqual(siblings(host, 'broken'), ['node.broken-20261217093000']);
        assert.equal(observe(host, `${INSTALL_DIR}.broken-20261217093000`).node, POLICY_VERSION, 'moved aside, not deleted');
        assert.equal(host.pathWrites, 0, 'User PATH untouched when verification fails');

        // 2. Second run on a clean machine → fresh download, verified by running the files, broken copy still kept.
        host.antivirusStripsNpx = false;
        const downloadsBefore = host.downloads.length;
        const second = doctorFix(host);
        assert.equal(second.result, 'fixed', second.reason);
        assert.ok(host.downloads.length > downloadsBefore, 'second run downloads again');
        assert.deepEqual(observe(host, INSTALL_DIR), { node: POLICY_VERSION, npx: NPX_VERSION });
        assert.deepEqual(siblings(host, 'broken'), ['node.broken-20261217093000']);
        assert.equal(host.userPath, INSTALL_DIR);

        // 3. A broken copy already in the install folder (policy version, npx-cli.js missing) → one run repairs it.
        const legacy = createHost(); hosts.push(legacy);
        layNodeFolder(legacy, INSTALL_DIR, POLICY_VERSION, { npxCli: false });
        legacy.userPath = INSTALL_DIR;
        assert.deepEqual(observe(legacy, INSTALL_DIR), { node: POLICY_VERSION, npx: null }, 'precondition: npx broken');
        const healed = doctorFix(legacy);
        assert.equal(healed.result, 'fixed', healed.reason);
        assert.match(healed.reason ?? '', /repaired broken install \(npx -v exited 1/);
        assert.deepEqual(observe(legacy, INSTALL_DIR), { node: POLICY_VERSION, npx: NPX_VERSION });
        assert.deepEqual(siblings(legacy, 'broken'), ['node.broken-20261217093000']);
        assert.ok(legacy.downloads.includes(ZIP_URL));

        // 3b. A working node.exe/npx.cmd in cmd's current directory must not pass for the broken managed install.
        const shadow = createHost(); hosts.push(shadow);
        layNodeFolder(shadow, INSTALL_DIR, POLICY_VERSION, { npxCli: false });
        shadow.userPath = INSTALL_DIR;
        shadow.cwd = 'C:\\Users\\student\\project';
        writeExe(join(real(shadow, shadow.cwd), 'node.exe'), `echo "${POLICY_VERSION}"`);
        writeExe(join(real(shadow, shadow.cwd), 'npx.cmd'), `echo "${NPX_VERSION}"`);
        const notFooled = doctorFix(shadow);
        assert.equal(notFooled.result, 'fixed', `current-directory node must not mask the broken install: ${notFooled.reason}`);
        assert.match(notFooled.reason ?? '', /repaired broken install \(npx -v exited 1/);
        assert.deepEqual(observe(shadow, INSTALL_DIR), { node: POLICY_VERSION, npx: NPX_VERSION });
        assert.ok(!shadow.processes.some(p => p.startsWith(shadow.cwd!)), 'the current-directory copies never ran');

        // 3c. Relative PATH entries are ignored on purpose (cwd hijack): a Node reachable only through `bin` (= <cwd>\bin) is not
        //     trusted as external Node → the managed install is used, and the row says relative entries were ignored.
        const rel = createHost(); hosts.push(rel);
        rel.cwd = 'C:\\Users\\student\\project';
        rel.env.PATH = `bin;${rel.env.PATH}`;
        writeExe(join(real(rel, `${rel.cwd}\\bin`), 'node.exe'), `echo "${POLICY_VERSION}"`);
        writeExe(join(real(rel, `${rel.cwd}\\bin`), 'npx.cmd'), `echo "${NPX_VERSION}"`);
        const relPlan = planDoctorFixes(doctorDeps(rel)).items.find(i => i.id === 'win-node');
        assert.match(relPlan?.action ?? '', /relative PATH entries are ignored \(상대 경로 PATH 항목은 무시합니다: bin\)/);
        const relRow = doctorFix(rel);
        assert.equal(relRow.result, 'fixed', relRow.reason);
        assert.ok(rel.downloads.includes(ZIP_URL), 'managed install downloaded');
        assert.deepEqual(observe(rel, INSTALL_DIR), { node: POLICY_VERSION, npx: NPX_VERSION });
        // 3e. PATH=`.` resolves against the doctor process's own cwd (win32.resolve) — a node.exe there must not count as
        //     external Node nor mask the broken managed install (r1d must 1 · fail-open when relative entries were resolved).
        const dot = createHost(); hosts.push(dot);
        layNodeFolder(dot, INSTALL_DIR, POLICY_VERSION, { npxCli: false });
        dot.userPath = INSTALL_DIR;
        dot.cwd = win32.resolve('.');
        dot.env.PATH = `.;${dot.env.PATH}`;
        writeExe(join(real(dot, dot.cwd), 'node.exe'), `echo "${POLICY_VERSION}"`);
        writeExe(join(real(dot, dot.cwd), 'npx.cmd'), `echo "${NPX_VERSION}"`);
        const dotRow = doctorFix(dot);
        assert.equal(dotRow.result, 'fixed', `PATH=. node must not pass for external or managed Node: ${dotRow.reason}`);
        assert.match(dotRow.reason ?? '', /repaired broken install \(npx -v exited 1/);
        assert.deepEqual(observe(dot, INSTALL_DIR), { node: POLICY_VERSION, npx: NPX_VERSION });
        assert.ok(!dot.processes.some(p => p.startsWith(dot.cwd!)), 'the PATH=. copies never ran');
        // 3d. The same Node on an absolute PATH entry is a usable external Node → nothing to fix, nothing downloaded.
        const abs = createHost(); hosts.push(abs);
        abs.env.PATH = `C:\\Tools\\node;${abs.env.PATH}`;
        writeExe(join(real(abs, 'C:\\Tools\\node'), 'node.exe'), `echo "${POLICY_VERSION}"`);
        writeExe(join(real(abs, 'C:\\Tools\\node'), 'npx.cmd'), `echo "${NPX_VERSION}"`);
        assert.equal(doctorFixRow(abs), undefined, 'absolute-PATH external Node is used as is');
        assert.equal(abs.downloads.length, 0);

        // 4. Previous working Node + new copy fails verification → new copy moved aside, previous restored in place.
        const upgrade = createHost(); hosts.push(upgrade);
        layNodeFolder(upgrade, INSTALL_DIR, OLDER_WORKING, { npxCli: true });
        upgrade.userPath = INSTALL_DIR;
        upgrade.antivirusStripsNpx = true;
        const kept = doctorFix(upgrade);
        assert.equal(kept.result, 'failed');
        assert.match(kept.reason ?? '', /previous working Node\.js v26\.10\.0 restored at C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node/);
        assert.match(kept.reason ?? '', /your previous working Node\.js was restored/);
        assert.deepEqual(observe(upgrade, INSTALL_DIR), { node: OLDER_WORKING, npx: NPX_VERSION });
        assert.deepEqual(siblings(upgrade, 'broken'), ['node.broken-20261217093000']);
        assert.deepEqual(siblings(upgrade, 'previous'), [], 'previous copy is back in place, not left aside');

        // 4b. Moving the failed copy aside fails (EPERM) → the hint does not claim a move; the previous copy's real place is named.
        const locked = createHost(); hosts.push(locked);
        layNodeFolder(locked, INSTALL_DIR, OLDER_WORKING, { npxCli: true });
        locked.userPath = INSTALL_DIR;
        locked.antivirusStripsNpx = true;
        locked.lockedDir = INSTALL_DIR;
        locked.lockSkip = 1;
        const stuck = doctorFix(locked);
        assert.equal(stuck.result, 'failed');
        assert.match(stuck.reason ?? '', /failed copy left in C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node \(move aside failed: EPERM/);
        assert.match(stuck.reason ?? '', /previous working Node\.js kept at C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node\.previous-20261217093000/);
        assert.doesNotMatch(stuck.reason ?? '', /moved aside \(not deleted\)|was moved aside|restored at/);
        assert.match(stuck.reason ?? '', /Installed Node failed verification/);
        assert.equal(observe(locked, `${INSTALL_DIR}.previous-20261217093000`).node, OLDER_WORKING, 'previous copy intact');

        // 5a. npx is probed with the install folder first on PATH: the shim exits 9 otherwise, so step 2 would fail.
        assert.ok(host.processes.filter(p => p.endsWith('npx.cmd -v')).length >= 2, 'npx ran as a real process');
        // 5b. Feed-row locale: LC_ALL → LC_MESSAGES → LANG.
        const feed = { pointer: 'https://updates.example.invalid/feed/pointer.json', channel: 'stable', maxAgeDays: 7 };
        const run = () => ({ code: 0, stdout: JSON.stringify({ test_only: true, published_at: '2026-12-17T00:00:00Z' }) });
        assert.match(feedDownloadLine(feed, 'win32', { run, env: { LC_MESSAGES: 'ko_KR.UTF-8', LANG: 'en_US.UTF-8' } }), /^업데이트 피드 준비 중/);
        assert.match(feedDownloadLine(feed, 'win32', { run, env: { LC_ALL: 'en_US.UTF-8', LC_MESSAGES: 'ko_KR.UTF-8' } }), /^update feed in preparation/);
        assert.match(feedDownloadLine(feed, 'win32', { run, env: { LANG: 'ko_KR.UTF-8' } }), /^업데이트 피드 준비 중/);

        ctx.recorder.event('win.node.verify.heal');
        return { ok: true };
      } finally {
        for (const h of hosts) rmSync(h.root, { recursive: true, force: true });
      }
    },
  },
];
