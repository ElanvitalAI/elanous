// WIN-DOCTOR-NODE-NATIVE — win32 seam simulation of clean Windows native (no WSL · non-admin):
//   1. Clean Windows → doctor --onboarding Node.js row (en/ko) is fixable · doctor-readiness harness-tools is fixable
//   2. doctor --fix --yes → HTTPS SHASUMS256 (+ optional .sig) verified user-space zip install into %LOCALAPPDATA%\elanous\tools\node
//      + deduped User PATH + WM_SETTINGCHANGE broadcast → new shell / Codex resolves node -v (policy Active LTS) & npx -v
//   3. Re-run --fix --yes → idempotent (0 downloads · 0 PATH duplicates · row ok)
//   4. Checksum mismatch / download failure / signature failure → install 0 · PATH untouched · row stays fixable · one-line next action
//   5. Existing system Node & nvm-windows → reported as installed/ok (en/ko source) · untouched (0 downloads · 0 writes)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCodexMcpServer, undoCodexMcpServer } from '../../../kit/compute-grant/codex-mcp-setup.js';
import { shellChildEnv } from '../../../shell-runner/child-env.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { buildOnboardingReport, formatOnboardingReport, type OnboardingDeps, type OnboardingReport } from '../../../cli/doctor-onboarding.js';
import { applyDoctorFixes, planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { checkReadiness } from '../../../cli/doctor-readiness.js';
import {
  defaultInstallExtractedDir,
  ensureWinUserPathDir,
  installWinNativeNode,
  loadWinNativeNodePolicy,
  normalizeWinPathKey,
  type WinNodeInstallDeps,
} from '../../../platform/win-node-install.js';
import type { SimWorldScenario } from '../types.js';

const EXPECTED_POLICY_VERSION = loadWinNativeNodePolicy().version;
const EXPECTED_INSTALL_DIR = 'C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node';
const EXPECTED_SHASUMS_URL = `https://nodejs.org/dist/${EXPECTED_POLICY_VERSION}/SHASUMS256.txt`;
const EXPECTED_ZIP_URL = `https://nodejs.org/dist/${EXPECTED_POLICY_VERSION}/node-${EXPECTED_POLICY_VERSION}-win-x64.zip`;

interface SyntheticWindowsHost {
  env: NodeJS.ProcessEnv;
  files: Map<string, string>;
  userPath: string;
  downloads: string[];
  cleaned: string[];
  pathWrites: string[];
  broadcasts: number;
  machineWrites: number;
  adminCalls: number;
  wslCalls: number;
  zipBytes: Uint8Array;
  shasumsText: string;
  sigBytes: Uint8Array;
  failShasums?: boolean;
  failZip?: boolean;
  verifySig?: boolean | null;
}

function createEmptyWindowsHost(opts: {
  zipPayload?: string;
  shasumsOverride?: string;
  failShasums?: boolean;
  failZip?: boolean;
  verifySig?: boolean | null;
  initialUserPath?: string;
  extraEnv?: Record<string, string>;
  initialFiles?: Record<string, string>;
} = {}): SyntheticWindowsHost {
  const zipBytes = new TextEncoder().encode(opts.zipPayload ?? EXPECTED_POLICY_VERSION);
  const digest = createHash('sha256').update(zipBytes).digest('hex');
  const shasumsText = opts.shasumsOverride ?? `${digest}  node-${EXPECTED_POLICY_VERSION}-win-x64.zip\n`;
  return {
    // Keep the synthetic environment isolated, without injecting Next.js process defaults.
    env: {
      LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
      APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
      USERPROFILE: 'C:\\Users\\student',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      PATH: 'C:\\Windows\\System32;C:\\Windows',
      PROCESSOR_ARCHITECTURE: 'AMD64',
      ...(opts.extraEnv ?? {}),
    } as Record<string, string> as NodeJS.ProcessEnv,
    files: new Map<string, string>(Object.entries(opts.initialFiles ?? {})),
    userPath: opts.initialUserPath ?? '',
    downloads: [],
    cleaned: [],
    pathWrites: [],
    broadcasts: 0,
    machineWrites: 0,
    adminCalls: 0,
    wslCalls: 0,
    zipBytes,
    shasumsText,
    sigBytes: new TextEncoder().encode('synthetic-pgp-signature'),
    failShasums: opts.failShasums,
    failZip: opts.failZip,
    verifySig: opts.verifySig,
  };
}

// #46982 hands PowerShell children the resolved absolute powershell.exe path, not the bare name.
const isPowerShell = (cmd: string) => /(?:^|[\\/])powershell(?:\.exe)?$/i.test(cmd);

function resolveOnPath(host: SyntheticWindowsHost, cmdName: string, pathString: string): string | null {
  const candidates = cmdName.includes('.') ? [cmdName] : [`${cmdName}.exe`, `${cmdName}.cmd`, cmdName];
  for (const rawDir of pathString.split(';')) {
    const dir = rawDir.trim().replace(/[\\/]+$/, '');
    if (!dir) continue;
    for (const file of candidates) {
      const full = win32.join(dir, file);
      for (const existing of host.files.keys()) {
        if (normalizeWinPathKey(existing) === normalizeWinPathKey(full)) return existing;
      }
    }
  }
  return null;
}

function hostExists(host: SyntheticWindowsHost, target: string): boolean {
  const key = normalizeWinPathKey(target);
  for (const existing of host.files.keys()) {
    if (normalizeWinPathKey(existing) === key) return true;
  }
  return false;
}

function hostFileVersion(host: SyntheticWindowsHost, target: string): string | null {
  const key = normalizeWinPathKey(target);
  for (const [existing, ver] of host.files.entries()) {
    if (normalizeWinPathKey(existing) === key) return ver;
  }
  return null;
}

function makeWinNodeDeps(host: SyntheticWindowsHost, opts: { locale?: 'en' | 'ko' } = {}): WinNodeInstallDeps {
  const stagedFiles = new Map<string, string>();
  return {
    platform: 'win32',
    arch: 'x64',
    env: host.env,
    locale: opts.locale,
    exists: (p) => hostExists(host, p) || stagedFiles.has(p),
    getUserPath: () => host.userPath,
    setUserPath: (next) => {
      host.userPath = next;
      host.pathWrites.push(next);
      return true;
    },
    broadcastEnvChange: () => {
      host.broadcasts += 1;
      return true;
    },
    fetchText: (url) => {
      host.downloads.push(url);
      if (host.failShasums) return { ok: false, error: 'network unreachable' };
      if (url === EXPECTED_SHASUMS_URL) return { ok: true, text: host.shasumsText };
      return { ok: false, error: `unexpected URL ${url}` };
    },
    fetchBytes: (url) => {
      host.downloads.push(url);
      if (url.endsWith('.sig')) return { ok: true, bytes: host.sigBytes };
      if (host.failZip) return { ok: false, error: 'connection reset' };
      if (url === EXPECTED_ZIP_URL) return { ok: true, bytes: host.zipBytes };
      return { ok: false, error: `unexpected URL ${url}` };
    },
    ...(host.verifySig !== undefined ? { verifySignature: () => host.verifySig! } : {}),
    mkdtemp: prefix => prefix + 'sim',
    writeFile: (p, data) => { stagedFiles.set(p, typeof data === 'string' ? data : new TextDecoder().decode(data)); },
    extractZip: (zipPath, destDir) => {
      const inner = win32.join(destDir, win32.basename(zipPath, '.zip'));
      const payload = stagedFiles.get(zipPath);
      if (!payload) return { ok: false };
      stagedFiles.set(win32.join(inner, 'node.exe'), payload);
      stagedFiles.set(win32.join(inner, 'npm.cmd'), '11.2.0');
      stagedFiles.set(win32.join(inner, 'npx.cmd'), '11.2.0');
      return { ok: true };
    },
    installExtractedDir: (src, dest) => defaultInstallExtractedDir(src, dest, (from, to) => {
      if (!win32.normalize(from).startsWith(win32.dirname(dest) + '\\')) {
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      }
      for (const file of ['node.exe', 'npm.cmd', 'npx.cmd']) {
        const contents = stagedFiles.get(win32.join(from, file));
        if (!contents) throw new Error('missing staged ' + file);
        host.files.set(win32.join(to, file), contents);
      }
    }),
    removeTree: path => { host.cleaned.push(path); stagedFiles.clear(); },
    renameDir: (from, to) => {
      const prefix = normalizeWinPathKey(from) + '\\';
      const moves = [...host.files.entries()].filter(([k]) => normalizeWinPathKey(k).startsWith(prefix));
      if (!moves.length) throw Object.assign(new Error('ENOENT ' + from), { code: 'ENOENT' });
      for (const [k, v] of moves) { host.files.delete(k); host.files.set(win32.join(to, k.slice(from.length + 1)), v); }
    },
    now: () => Date.UTC(2026, 11, 17, 9, 0, 0),
    run: (cmd, args, env) => {
      if (isPowerShell(cmd) && /Machine|LocalMachine/.test(args.join(' '))) {
        if (/SetValue|SetEnvironmentVariable/.test(args.join(' '))) host.machineWrites++;
        if (args.join(' ').includes("GetEnvironmentVariable('Path','Machine')")) {
          return { code: 0, stdout: [host.env.PATH, host.userPath].filter(Boolean).join(';') };
        }
      }
      if (cmd === 'wsl.exe') { host.wslCalls += 1; return { code: 1, stdout: '' }; }
      if (cmd === 'where' && args[0]) {
        const name = args[0];
        const hits = (env?.PATH ?? host.env.PATH ?? '').split(';').map(dir => resolveOnPath(host, name, dir)).filter(Boolean);
        return hits.length ? { code: 0, stdout: hits.join('\r\n') } : { code: 1, stdout: '' };
      }
      if (cmd === 'cmd' && args[0] === '/d' && args[1] === '/c' && args[2] && args[3] === '-v') {
        const ver = hostFileVersion(host, resolveOnPath(host, args[2], env?.PATH ?? '') ?? args[2]);
        return ver ? { code: 0, stdout: `${ver}\r\n` } : { code: 1, stdout: '' };
      }
      if (args[0] === '-v') {
        const ver = hostFileVersion(host, cmd);
        return ver ? { code: 0, stdout: `${ver}\r\n` } : { code: 1, stdout: '' };
      }
      if (isPowerShell(cmd) && args.join(' ').includes('RunAs')) {
        host.adminCalls += 1;
        return { code: 1, stdout: '' };
      }
      return null;
    },
  };
}

function makeOnboardingDeps(host: SyntheticWindowsHost, opts: { newShell?: boolean; locale?: 'en' | 'ko' } = {}): OnboardingDeps {
  const effectivePath = opts.newShell
    ? [host.env.PATH, host.userPath].filter(Boolean).join(';')
    : host.env.PATH;
  return {
    platform: 'win32',
    env: { ...host.env, PATH: effectivePath },
    home: host.env.USERPROFILE!,
    locale: opts.locale,
    exists: (p) => hostExists(host, p),
    run: (cmd, args, env) => {
      if (cmd === 'cmd' && args[1] === 'ver') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.26200.10248]' };
      if (cmd === 'wsl.exe') return { code: 1, stdout: '' };
      if (isPowerShell(cmd) && args.join(' ').includes("DoNotExpandEnvironmentNames")) return { code: 0, stdout: host.userPath };
      return makeWinNodeDeps(host).run!(cmd, args, env ?? { PATH: effectivePath });

    },
  };
}

/** Simulate a brand-new Windows shell (or Codex Desktop / Codex CLI child) inheriting Machine + User PATH. */
function runInNewShell(host: SyntheticWindowsHost, command: 'node' | 'npm' | 'npx', arg: string): { code: number; stdout: string; resolved: string | null } {
  const newShellPath = [host.env.PATH, host.userPath].filter(Boolean).join(';');
  const resolved = resolveOnPath(host, command, newShellPath);
  if (!resolved) return { code: 1, stdout: '', resolved: null };
  const ver = hostFileVersion(host, resolved);
  if (arg === '-v' && ver) return { code: 0, stdout: ver, resolved };
  return { code: 1, stdout: '', resolved };
}

async function runOnboardingDoctorCli(deps: OnboardingDeps): Promise<OnboardingReport> {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    out: { log: async (v: string) => { lines.push(v); } },
    err: { error: () => {} },
    setExitCode: () => {},
    onboardingDeps: deps,
  } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--json']);
  return JSON.parse(lines.join('\n')) as OnboardingReport;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-DOCTOR-NODE',
    title: 'Windows native (no WSL · non-admin): doctor --onboarding Node row + --fix Active LTS install + idempotency + edges',
    async run(ctx) {
      // 0. Policy YAML single source of truth (no hardcoded version literal in runtime modules).
      const policy = loadWinNativeNodePolicy();
      const supported = `v${policy.version.slice(1).split('.')[0]}.0.0`;
      assert.equal(policy.distBaseUrl, 'https://nodejs.org/dist');
      assert.equal(policy.installRelDir, 'elanous\\tools\\node');

      // 1. Clean Windows native (no WSL · no admin · no Node) → onboarding Node row fixable (en & ko) + readiness fixable.
      const host = createEmptyWindowsHost({ verifySig: true });
      const beforeEn = await runOnboardingDoctorCli(makeOnboardingDeps(host, { locale: 'en' }));
      assert.equal(beforeEn.side, 'native');
      const nodeBefore = beforeEn.tools.find((t) => t.tool === 'node');
      assert.ok(nodeBefore, 'doctor --onboarding must include a Node.js row on Windows native');
      assert.equal(nodeBefore.installed, false);
      assert.equal(nodeBefore.status, 'fixable');
      assert.equal(nodeBefore.fix, 'elanous doctor --fix --yes');
      assert.match(formatOnboardingReport(beforeEn, { locale: 'en' }).join('\n'), /✗ fix Node\.js: not installed/);
      assert.match(formatOnboardingReport(beforeEn, { locale: 'ko' }).join('\n'), /✗ fix Node\.js: 없음/);

      const readinessBefore = checkReadiness({ platform: 'win32', rgOnPath: true, codexOnPath: true, nodeOnPath: false });
      const harnessBefore = readinessBefore.items.find((i) => i.id === 'harness-tools');
      assert.equal(harnessBefore?.status, 'fixable');
      assert.equal(harnessBefore?.remedy, 'elanous doctor --fix --yes');

      // 2. Real doctor --fix plan & apply (win32 seam) → SHASUMS256 + .sig verified install + User PATH + WM_SETTINGCHANGE.
      const winNodeDeps = makeWinNodeDeps(host);
      const fixDeps = {
        env: host.env,
        home: host.env.USERPROFILE!,
        arch: 'x64',
        readiness: { platform: 'win32' as const, rgOnPath: true, codexOnPath: true, nodeOnPath: false },
        winNode: winNodeDeps,
      } satisfies DoctorFixDeps;
      const plan1 = planDoctorFixes(fixDeps);
      const winNodePlan = plan1.items.find((i) => i.id === 'win-node');
      assert.ok(winNodePlan && winNodePlan.status === 'fixable', 'planDoctorFixes must schedule win-node');
      assert.equal(winNodePlan.path, EXPECTED_INSTALL_DIR);
      assert.ok(winNodePlan.action.includes(EXPECTED_POLICY_VERSION));
      assert.match(winNodePlan.action, /SHASUMS256/);

      const applied1 = applyDoctorFixes(fixDeps, true, new Set(['win-node']));
      assert.equal(applied1.exitCode, 0, JSON.stringify(applied1.items));
      assert.equal(applied1.items.find((i) => i.id === 'win-node')?.result, 'fixed');
      assert.equal(host.adminCalls, 0, 'zero administrator calls');
      assert.equal(host.wslCalls, 0, 'zero WSL calls');
      assert.ok(host.downloads.includes(EXPECTED_SHASUMS_URL), 'downloaded SHASUMS256.txt');
      assert.ok(host.downloads.includes(EXPECTED_ZIP_URL), 'downloaded policy LTS zip');
      assert.deepEqual(host.cleaned, [win32.join(win32.dirname(EXPECTED_INSTALL_DIR), '.node-staging-sim')]);
      assert.equal(host.broadcasts, 1, 'WM_SETTINGCHANGE broadcast once');
      assert.equal(host.pathWrites.length, 1, 'User PATH written once');
      assert.equal(host.userPath, EXPECTED_INSTALL_DIR);

      // 3. New shell (and Codex Desktop / Codex CLI) sees node -v = policy version & npx -v exit 0.
      const newNode = runInNewShell(host, 'node', '-v');
      assert.equal(newNode.code, 0);
      assert.equal(newNode.stdout, EXPECTED_POLICY_VERSION);
      assert.equal(newNode.resolved, win32.join(EXPECTED_INSTALL_DIR, 'node.exe'));
      const newNpx = runInNewShell(host, 'npx', '-v');
      assert.equal(newNpx.code, 0);
      assert.equal(newNpx.stdout, '11.2.0');
      const newNpm = runInNewShell(host, 'npm', '-v');
      assert.equal(newNpm.code, 0);

      const afterNewShell = await runOnboardingDoctorCli(makeOnboardingDeps(host, { newShell: true, locale: 'en' }));
      const nodeAfter = afterNewShell.tools.find((t) => t.tool === 'node');
      assert.ok(nodeAfter);
      assert.equal(nodeAfter.installed, true);
      assert.equal(nodeAfter.status, 'ok');
      assert.equal(nodeAfter.version, EXPECTED_POLICY_VERSION);
      assert.equal(nodeAfter.source, 'elanous');
      assert.equal(nodeAfter.onPath, true);
      assert.equal(nodeAfter.fix, undefined);
      assert.ok(formatOnboardingReport(afterNewShell, { locale: 'en' }).join('\n').includes(`✓ Node.js: ${EXPECTED_POLICY_VERSION} · elanous-managed`));
      assert.ok(formatOnboardingReport(afterNewShell, { locale: 'ko' }).join('\n').includes(`✓ Node.js: ${EXPECTED_POLICY_VERSION} · elanous 관리`));

      // 4. Idempotent re-run: 0 downloads, 0 PATH duplicates, clean row.
      const downloadsAfterFirst = host.downloads.length;
      const plan2 = planDoctorFixes(fixDeps);
      assert.equal(plan2.items.find((i) => i.id === 'win-node'), undefined, 're-plan produces no win-node item');
      const rerun = installWinNativeNode(winNodeDeps, policy);
      assert.equal(rerun.ok, true);
      assert.equal(rerun.status, 'already-present');
      assert.equal(rerun.downloaded, false);
      assert.equal(rerun.pathUpdated, false);
      assert.equal(rerun.pathBroadcast, false);
      assert.equal(host.downloads.length, downloadsAfterFirst, '0 downloads on re-run');
      assert.equal(host.userPath.split(';').filter((e) => normalizeWinPathKey(e) === normalizeWinPathKey(EXPECTED_INSTALL_DIR)).length, 1, '0 PATH duplicates');

      host.files.set(win32.join(EXPECTED_INSTALL_DIR, 'npx.cmd'), '');
      // WIN-NODE-VERIFY-FAIL-SELF-HEAL: a broken managed npx is moved aside and re-downloaded (no dead-end verify-failed).
      const broken = applyDoctorFixes(fixDeps, true, new Set(['win-node']));
      assert.equal(broken.items.find(i => i.id === 'win-node')?.result, 'fixed');
      assert.ok(host.downloads.length > downloadsAfterFirst, 'broken managed install is re-downloaded');
      assert.equal(hostFileVersion(host, EXPECTED_INSTALL_DIR + '.broken-20261217090000\\npx.cmd'), '', 'broken copy kept aside');
      assert.equal(host.pathWrites.length, 1);

      // User PATH deduplication check for trailing slash / casing variant.
      const dedup = ensureWinUserPathDir(EXPECTED_INSTALL_DIR, {
        getUserPath: () => `${EXPECTED_INSTALL_DIR.toLowerCase()}\\;C:\\Tools`,
        setUserPath: () => { throw new Error('must not rewrite User PATH when already present'); },
        broadcastEnvChange: () => { throw new Error('must not broadcast when already present'); },
      }, policy);
      assert.equal(dedup.ok, true);
      assert.equal(dedup.alreadyPresent, true);
      assert.equal(dedup.updated, false);

      // 5. Edge: Checksum mismatch → install 0 · User PATH untouched · row stays fixable · one-line next action.
      const badSumHost = createEmptyWindowsHost({
        zipPayload: 'tampered-zip-payload',
        shasumsOverride: `${'0'.repeat(64)}  node-${EXPECTED_POLICY_VERSION}-win-x64.zip\n`,
      });
      const badSumRes = applyDoctorFixes({
        env: badSumHost.env,
        home: badSumHost.env.USERPROFILE!,
        arch: 'x64',
        readiness: { platform: 'win32', rgOnPath: true, codexOnPath: true, nodeOnPath: false },
        winNode: makeWinNodeDeps(badSumHost),
      }, true, new Set(['win-node']));
      assert.equal(badSumRes.exitCode, 1);
      const badSumItem = badSumRes.items.find((i) => i.id === 'win-node');
      assert.equal(badSumItem?.result, 'failed');
      assert.match(badSumItem?.reason ?? '', /SHA-256 mismatch.*elanous doctor --fix --yes/);
      assert.equal(badSumHost.files.size, 0, 'checksum mismatch installs 0 files');
      assert.equal(badSumHost.pathWrites.length, 0, 'checksum mismatch touches PATH 0 times');
      assert.equal(badSumHost.broadcasts, 0, 'checksum mismatch does not broadcast');
      const badSumRow = (await runOnboardingDoctorCli(makeOnboardingDeps(badSumHost))).tools.find((t) => t.tool === 'node');
      assert.equal(badSumRow?.status, 'fixable');
      assert.equal(badSumRow?.installed, false);

      // 6. Edge: Download failure & signature failure → install 0 · row stays fixable · one-line next action.
      const dlFailHost = createEmptyWindowsHost({ failZip: true });
      const dlFail = installWinNativeNode(makeWinNodeDeps(dlFailHost, { locale: 'ko' }), policy);
      assert.equal(dlFail.ok, false);
      assert.equal(dlFail.reason, 'download-failed');
      assert.ok(dlFail.nextAction && /elanous doctor --fix --yes/.test(dlFail.nextAction));
      assert.equal(dlFailHost.files.size, 0);
      assert.equal(dlFailHost.pathWrites.length, 0);
      assert.equal((await runOnboardingDoctorCli(makeOnboardingDeps(dlFailHost))).tools.find((t) => t.tool === 'node')?.status, 'fixable');

      const sigFailHost = createEmptyWindowsHost({ verifySig: false });
      const sigFail = installWinNativeNode(makeWinNodeDeps(sigFailHost), policy);
      assert.equal(sigFail.ok, false);
      assert.equal(sigFail.reason, 'signature-failed');
      assert.equal(sigFail.signatureVerified, false);
      assert.equal(sigFailHost.files.size, 0);
      assert.equal(sigFailHost.pathWrites.length, 0);

      const wrong = createEmptyWindowsHost({ zipPayload: 'v20.0.0' });
      const mismatch = installWinNativeNode(makeWinNodeDeps(wrong), policy);
      assert.equal(mismatch.checksumVerified, true);
      assert.equal(mismatch.reason, 'verify-failed');
      assert.match(mismatch.detail, /v20\.0\.0/);
      assert.equal(wrong.pathWrites.length, 0);

      for (const oldDir of ['C:\\Program Files\\nodejs', 'C:\\nvm4w\\nodejs']) {
        const oldExe = win32.join(oldDir, 'node.exe');
        const oldPath = oldDir + ';%USERPROFILE%\\bin';
        const low = createEmptyWindowsHost({ initialUserPath: oldPath, initialFiles: { [oldExe]: 'v20.0.0' } });
        const report = await runOnboardingDoctorCli(makeOnboardingDeps(low, { newShell: true }));
        assert.equal(report.tools.find(t => t.tool === 'node')?.status, 'fixable');
        assert.ok(formatOnboardingReport(report, { locale: 'ko' }).join('\n').includes(`있음 · 낮음(v20.0.0 → ${policy.minMajor} 필요)`));
        assert.ok(formatOnboardingReport(report, { locale: 'en' }).join('\n').includes('installed · too old'));
        const lowDeps = { ...fixDeps, env: { ...low.env, PATH: low.env.PATH + ';' + oldPath },
          readiness: { ...fixDeps.readiness, nodeOnPath: true }, winNode: makeWinNodeDeps(low) };
        lowDeps.winNode.env = lowDeps.env;
        const applied = applyDoctorFixes(lowDeps, true, new Set(['win-node']));
        assert.equal(applied.items.find(i => i.id === 'win-node')?.result, 'fixed');
        assert.equal(low.files.get(oldExe), 'v20.0.0');
        assert.equal(low.userPath, EXPECTED_INSTALL_DIR + ';' + oldPath);
        assert.equal(runInNewShell(low, 'node', '-v').stdout, policy.version);
        const downloads = low.downloads.length;
        assert.equal(installWinNativeNode(lowDeps.winNode, policy).status, 'already-present');
        assert.equal(low.downloads.length, downloads);
        assert.equal(low.pathWrites.length, 1);
      }

      // 7. Edge: System Node present → reported as ok (system / 시스템) · untouched (0 downloads · 0 writes).
      const sysNodePath = 'C:\\Program Files\\nodejs\\node.exe';
      const absent = createEmptyWindowsHost();
      const registry = makeWinNodeDeps(absent);
      const run = registry.run!;
      delete registry.getUserPath;
      delete registry.setUserPath;
      registry.run = (cmd, args, env) => {
        const script = args.join(' ');
        if (isPowerShell(cmd) && script.includes('DoNotExpandEnvironmentNames')) {
          return { code: absent.userPath || script.includes('$null -eq $value') ? 0 : 1, stdout: absent.userPath };
        }
        if (isPowerShell(cmd) && script.includes('SetValue') && script.includes("'ExpandString'")) {
          absent.userPath = env!.ELANOUS_WIN_NODE_USER_PATH!;
          return { code: 0, stdout: '' };
        }
        return run(cmd, args, env);
      };
      const created = installWinNativeNode(registry, policy);
      assert.equal(created.ok, true);
      assert.equal(created.reason, undefined);
      assert.equal(absent.userPath, EXPECTED_INSTALL_DIR);

      const profile = mkdtempSync(join(tmpdir(), 'node-mcp-'));
      try {
        const config = join(profile, 'config.toml');
        const user = String.raw`model = "keep"
[mcp_servers.personal]
command = "npx"
env = { KEEP = "yes", PATH = 'C:\Tools' } # personal`;
        writeFileSync(config, user);
        const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
        const register = () => applyCodexMcpServer('exercise',
          { command: 'npx', args: [], env: { KEEP: 'yes' } }, setup, 'desktop');
        assert.equal(register().ok, true);
        const machine = 'C:\\Windows\\System32;C:\\Program Files\\nodejs';
        const low = createEmptyWindowsHost({ extraEnv: { PATH: machine, SystemRoot: 'C:\\Windows', CODEX_HOME: profile },
          initialFiles: { [sysNodePath]: 'v20.0.0' } });
        const deps = { ...fixDeps, env: low.env, winNode: makeWinNodeDeps(low) };
        const applied = applyDoctorFixes(deps, true, new Set(['win-node']));
        assert.equal(applied.items.find(i => i.id === 'win-node')?.result, 'fixed');
        assert.equal(runInNewShell(low, 'node', '-v').resolved, sysNodePath);
        assert.equal(low.env.PATH, machine);
        assert.equal(low.machineWrites, 0);
        const onboarding = makeOnboardingDeps(low, { newShell: true });
        // A stale parent can put managed Node first. Fresh-shell lookup must ignore it.
        onboarding.env = { ...low.env, PATH: EXPECTED_INSTALL_DIR + ';' + machine };
        const report = await runOnboardingDoctorCli(onboarding);
        const row = report.tools.find(t => t.tool === 'node');
        assert.equal(row?.status, 'ok', 'Machine Node 20 must not mask verified practice paths');
        assert.equal(row?.path, sysNodePath);
        const text = readFileSync(config, 'utf8');
        assert.equal(text.slice(0, user.length), user);
        const state = JSON.parse(readFileSync(join(profile, '.eln-mcp-exercise.json'), 'utf8'));
        assert.equal(state.written, createHash('sha256').update(text).digest('hex'));
        const parsed = Bun.TOML.parse(text) as { mcp_servers: Record<string, {env: Record<string, string>}> };
        const exercise = parsed.mcp_servers.exercise!.env;
        assert.equal(exercise.KEEP, 'yes');
        assert.equal(Object.hasOwn(exercise, 'PATH'), false);
        assert.ok(formatOnboardingReport(report, { locale: 'ko' }).join('\n').includes('사용자 MCP 서버 1개는 시스템 Node 사용'));
        assert.ok(formatOnboardingReport(report, { locale: 'en' }).join('\n').includes('System Node 20 (too old)'));
        const shell = shellChildEnv(low.env, { Path: machine + ';' + EXPECTED_INSTALL_DIR }, 'win32',
          p => hostExists(low, p), deps.winNode.run);
        assert.equal(shell.Path, undefined);
        assert.equal(shell.PATH, EXPECTED_INSTALL_DIR + ';' + machine);
        const inherited = { ...shell, ...exercise };
        assert.equal(hostFileVersion(low, resolveOnPath(low, 'node', inherited.PATH!)!), policy.version);
        assert.equal(planDoctorFixes(deps).items.find(i => i.id === 'win-node'), undefined);
        assert.equal(undoCodexMcpServer('exercise', setup, 'desktop').restored, true);
        assert.equal(readFileSync(config, 'utf8'), user);
        assert.equal(installWinNativeNode(deps.winNode, policy).status, 'already-present');
        assert.equal(readFileSync(config, 'utf8'), user);
        writeFileSync(config, '');
        const empty = buildOnboardingReport(makeOnboardingDeps(low, { newShell: true }));
        assert.equal(empty.tools.find(t => t.tool === 'node')?.status, 'ok');
        assert.ok(formatOnboardingReport(empty, { locale: 'ko' }).join('\n').includes(
          `시스템 Node 20 (낮음) · 실습은 ${policy.minMajor}`));
        assert.equal(applyCodexMcpServer('exercise',
          { command: 'npx', args: [], env: { PATH: machine } }, setup, 'desktop').ok, true);
        assert.equal(buildOnboardingReport(makeOnboardingDeps(low, { newShell: true })).tools.find(t => t.tool === 'node')?.status, 'fixable');
        const downloads = low.downloads.length;
        const repaired = applyDoctorFixes(deps, true, new Set(['win-node']));
        assert.equal(repaired.items.find(i => i.id === 'win-node')?.result, 'fixed');
        const repairedConfig = Bun.TOML.parse(readFileSync(config, 'utf8')) as typeof parsed;
        assert.equal(repairedConfig.mcp_servers.exercise!.env.PATH, EXPECTED_INSTALL_DIR + ';' + machine);
        assert.equal(low.downloads.length, downloads);
        assert.equal(low.pathWrites.length, 1);
        assert.equal(low.machineWrites, 0);
        assert.equal(planDoctorFixes(deps).items.find(i => i.id === 'win-node'), undefined);
        // WIN-NODE-MCP-ENV-SUBTABLE: the person rewrites our env as a `[mcp_servers.exercise.env]` sub-table with a
        // Machine-only PATH. doctor --fix must prepend managed Node exactly once in place, keep their comment and keys,
        // and a second --fix is a no-op (0 bytes changed).
        const inlineText = readFileSync(config, 'utf8');
        // The person's own server table sits in front again and must come out byte-identical.
        const subtableText = user + '\n\n' + inlineText.replace(/^env = .*$/m,
          `[mcp_servers.exercise.env]\n# hand-edited\nKEEP = "yes"\nPATH = '${machine}' # mine`);
        assert.notEqual(subtableText, inlineText);
        writeFileSync(config, subtableText);
        assert.equal(buildOnboardingReport(makeOnboardingDeps(low, { newShell: true })).tools.find(t => t.tool === 'node')?.status, 'fixable');
        const subFixed = applyDoctorFixes(deps, true, new Set(['win-node']));
        assert.equal(subFixed.items.find(i => i.id === 'win-node')?.result, 'fixed');
        const subText = readFileSync(config, 'utf8');
        assert.ok(subText.includes('[mcp_servers.exercise.env]') && subText.includes('# hand-edited') && subText.includes('# mine'));
        assert.ok(subText.startsWith(user + '\n\n'), 'user MCP table untouched');
        const subEnv = (Bun.TOML.parse(subText) as typeof parsed).mcp_servers.exercise!.env;
        assert.equal(subEnv.PATH, EXPECTED_INSTALL_DIR + ';' + machine);
        assert.equal(subEnv.PATH!.split(';').filter(e => e.toLowerCase() === EXPECTED_INSTALL_DIR.toLowerCase()).length, 1);
        assert.equal(subEnv.KEEP, 'yes');
        assert.equal(low.downloads.length, downloads);
        assert.equal(low.machineWrites, 0);
        assert.equal(planDoctorFixes(deps).items.find(i => i.id === 'win-node'), undefined);
        assert.equal(installWinNativeNode(deps.winNode, policy).status, 'already-present');
        assert.equal(readFileSync(config, 'utf8'), subText, 're-run must not touch the repaired sub-table');
        const exe = win32.join(EXPECTED_INSTALL_DIR, 'node.exe');
        low.files.set(exe, 'broken');
        assert.equal(shellChildEnv(low.env, {}, 'win32', deps.winNode.exists, deps.winNode.run).PATH, machine);
        assert.equal(buildOnboardingReport(makeOnboardingDeps(low, { newShell: true })).tools.find(t => t.tool === 'node')?.status, 'fixable');
        low.files.set(exe, policy.version);
        const invalid = '[mcp_servers.invalid';
        writeFileSync(config, invalid);
        assert.equal(installWinNativeNode(deps.winNode, policy).reason, 'verify-failed');
        assert.equal(readFileSync(config, 'utf8'), invalid);
      } finally { rmSync(profile, { recursive: true, force: true }); }

      const sysHost = createEmptyWindowsHost({
        extraEnv: { PATH: 'C:\\Windows\\System32;C:\\Program Files\\nodejs' },
        initialFiles: { [sysNodePath]: supported },
      });
      const sysReport = await runOnboardingDoctorCli(makeOnboardingDeps(sysHost));
      const sysRow = sysReport.tools.find((t) => t.tool === 'node');
      assert.ok(sysRow);
      assert.equal(sysRow.installed, true);
      assert.equal(sysRow.status, 'ok');
      assert.equal(sysRow.version, supported);
      assert.equal(sysRow.source, 'system');
      assert.equal(sysRow.fix, undefined);
      assert.ok(formatOnboardingReport(sysReport, { locale: 'en' }).join('\n').includes(`✓ Node.js: ${supported} · system`));
      assert.ok(formatOnboardingReport(sysReport, { locale: 'ko' }).join('\n').includes(`✓ Node.js: ${supported} · 시스템`));
      const sysPlan = planDoctorFixes({
        env: sysHost.env,
        home: sysHost.env.USERPROFILE!,
        arch: 'x64',
        readiness: { platform: 'win32', rgOnPath: true, codexOnPath: true, nodeOnPath: true },
        winNode: makeWinNodeDeps(sysHost),
      });
      assert.equal(sysPlan.items.find((i) => i.id === 'win-node'), undefined);
      const sysDirect = installWinNativeNode(makeWinNodeDeps(sysHost), policy);
      assert.equal(sysDirect.ok, true);
      assert.equal(sysDirect.status, 'already-present');
      assert.equal(sysDirect.source, 'system');
      assert.equal(sysDirect.downloaded, false);
      assert.equal(sysHost.downloads.length, 0);
      assert.equal(sysHost.pathWrites.length, 0);
      assert.equal(sysHost.files.size, 1);
      sysHost.files.set(win32.join(EXPECTED_INSTALL_DIR, 'node.exe'), policy.version);
      const healthy = makeWinNodeDeps(sysHost);
      assert.equal(shellChildEnv(sysHost.env, {}, 'win32', healthy.exists, healthy.run).PATH, sysHost.env.PATH);

      // 8. Edge: nvm-windows present → reported as ok (nvm-windows) · untouched (0 downloads · 0 writes).
      const nvmNodePath = 'C:\\nvm4w\\nodejs\\node.exe';
      const nvmHost = createEmptyWindowsHost({
        extraEnv: { NVM_SYMLINK: 'C:\\nvm4w\\nodejs', PATH: 'C:\\Windows\\System32;C:\\nvm4w\\nodejs' },
        initialFiles: { [nvmNodePath]: supported },
      });
      const nvmReport = await runOnboardingDoctorCli(makeOnboardingDeps(nvmHost));
      const nvmRow = nvmReport.tools.find((t) => t.tool === 'node');
      assert.ok(nvmRow);
      assert.equal(nvmRow.installed, true);
      assert.equal(nvmRow.status, 'ok');
      assert.equal(nvmRow.version, supported);
      assert.equal(nvmRow.source, 'nvm-windows');
      assert.equal(nvmRow.fix, undefined);
      assert.ok(formatOnboardingReport(nvmReport, { locale: 'en' }).join('\n').includes(`✓ Node.js: ${supported} · nvm-windows`));
      assert.ok(formatOnboardingReport(nvmReport, { locale: 'ko' }).join('\n').includes(`✓ Node.js: ${supported} · nvm-windows`));
      const nvmDirect = installWinNativeNode(makeWinNodeDeps(nvmHost), policy);
      assert.equal(nvmDirect.ok, true);
      assert.equal(nvmDirect.status, 'already-present');
      assert.equal(nvmDirect.source, 'nvm-windows');
      assert.equal(nvmDirect.downloaded, false);
      assert.equal(nvmHost.downloads.length, 0);
      assert.equal(nvmHost.pathWrites.length, 0);

      // 9. Regression guard: macOS & Linux onboarding/readiness unchanged.
      const macReport = buildOnboardingReport({
        platform: 'darwin',
        env: { PATH: '/usr/bin:/bin' },
        home: '/Users/student',
        exists: () => false,
        run: () => ({ code: 1, stdout: '' }),
      });
      assert.equal(macReport.tools.find((t) => t.tool === 'node'), undefined);
      const debianReadiness = checkReadiness({ platform: 'linux', distro: 'debian', rgOnPath: true, codexOnPath: true, nodeOnPath: false });
      assert.match(debianReadiness.items.find((i) => i.id === 'harness-tools')?.remedy ?? '', /nodesource\.com\/setup_lts\.x/);

      ctx.recorder.event('win.doctor.node', {
        version: newNode.stdout,
        downloads: host.downloads.length,
        broadcasts: host.broadcasts,
        sysSource: sysRow.source,
        nvmSource: nvmRow.source,
      });
      return { ok: true };
    },
  },
];
