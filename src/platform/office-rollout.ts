import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, realpathSync, existsSync, lstatSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { resolvePowerShell, windowsPowerShellEnv } from './win-powershell-child.cjs';

export type Target = { id: string; host: string };
type Plan = { version: string; publisher: string; configurationName: string; targets: Target[] };
type Artifact = { url: string; sha512: string; version: string };
export type InstallResult = { status: 'installed' | 'failed' | 'needs-human'; reason: string };
export type Screen = { opened: boolean; version: string };
export type Row = { id: string; status: 'verified' | 'failed' | 'needs-human'; reason: string; version: string | null };
export type Receipt = { schema: 1; planDigest: string; rows: Row[] };
export type RolloutPorts = {
  artifact(version: string): Promise<Artifact>;
  install(target: Target, plan: Plan, artifact: Artifact, timeoutMs: number): Promise<InstallResult>;
  screen(target: Target): Promise<Screen | null>;
  doctor?(target: Target, plan: Plan, timeoutMs: number): Promise<InstallResult>;
  // The shipped install operation also performs doctor in its remote session.
  installIncludesDoctor?: boolean;
  // A null probe means the remote outcome cannot be established safely.
  probeInstall?(target: Target, plan: Plan): Promise<'installed' | 'not-installed' | null>;
};
export function rolloutPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'office-rollout.yaml'), 'utf8'));
  const bounded = (key: string, lo: number, hi: number) => {
    if (!Number.isFinite(p[key])) throw new Error('Invalid rollout policy');
    return Math.max(lo, Math.min(hi, Math.floor(p[key])));
  };
  return { throttleLimit: bounded('throttleLimit', 1, 16), maxTargets: bounded('maxTargets', 1, 1000),
    maxInputBytes: bounded('maxInputBytes', 1024, 1048576), timeoutMs: bounded('timeoutMs', 1000, 3600000) };
}
function readPlan(file: string): Plan {
  const raw = readFileSync(file);
  if (raw.length > rolloutPolicy().maxInputBytes) throw new Error('Rollout input too large');
  const p = JSON.parse(raw.toString());
  if (!p || Object.keys(p).some(k => !['version', 'publisher', 'configurationName', 'targets'].includes(k)) ||
      typeof p.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.version) ||
      typeof p.publisher !== 'string' || !p.publisher.trim() || /[\r\n]/.test(p.publisher) ||
      typeof p.configurationName !== 'string' || !/^[\w.-]+$/.test(p.configurationName) ||
      !Array.isArray(p.targets) || !p.targets.length || p.targets.length > rolloutPolicy().maxTargets ||
      !p.targets.every((t: Target) => t && Object.keys(t).every(k => ['id', 'host'].includes(k)) &&
        typeof t.id === 'string' && /^[\w-]+$/.test(t.id) && typeof t.host === 'string' && /^[a-z0-9][a-z0-9.-]*$/i.test(t.host)) ||
      new Set(p.targets.map((t: Target) => t.id)).size !== p.targets.length ||
      new Set(p.targets.map((t: Target) => t.host.toLowerCase())).size !== p.targets.length) throw new Error('Invalid rollout input');
  return p;
}
async function officialArtifact(version: string): Promise<Artifact> {
  const feed = parse(readFileSync(join(policiesDir(), 'desktop-update-feed.yaml'), 'utf8'));
  const base = new URL(feed.windows_stable_path, feed.public_feed_base);
  const response = await fetch(new URL(feed.windows_manifest, base), { redirect: 'error', signal: AbortSignal.timeout(feed.verify.request_timeout_ms) });
  if (!response.ok) throw new Error('Feed unavailable');
  const manifest = parse(await response.text());
  const file = manifest.files?.find((f: { url: string }) => typeof f.url === 'string' && f.url.endsWith('.exe'));
  const url = new URL(file?.url ?? '', base);
  if (base.protocol !== 'https:' || manifest.version !== version || !file ||
      url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password || url.search || url.hash ||
      typeof file.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) throw new Error('Feed artifact refused');
  return { url: url.href, sha512: file.sha512, version };
}
const reasons = new Set(['uac-required', 'install-failed', 'doctor-unavailable', 'doctor-failed', 'signature-refused', 'clock-skew', 'installed']);
export function decodeInstallResult(stdout: string): InstallResult {
  try {
    const { status, reason, win32 } = JSON.parse(stdout);
    if (!['installed', 'failed', 'needs-human'].includes(status) || !reasons.has(reason)) throw new Error();
    if (status === 'failed' && reason === 'install-failed') {
      // ERROR_DISK_FULL / ERROR_HANDLE_DISK_FULL and ERROR_VIRUS_INFECTED / ERROR_VIRUS_DELETED.
      if (win32 === 112 || win32 === 39) return { status, reason: 'install-disk' };
      if (win32 === 225 || win32 === 226) return { status: 'needs-human', reason: 'av-blocked' };
    }
    return { status, reason };
  } catch { return { status: 'needs-human', reason: 'remote-outcome-unknown' }; }
}
export type RolloutSystem = { platform: string; shell(): string };
const here: RolloutSystem = { platform: process.platform, shell: () => resolvePowerShell().file };
const production = (system: RolloutSystem): RolloutPorts => ({
  artifact: officialArtifact,
  installIncludesDoctor: true,
  install: (target, plan, artifact, timeoutMs) => remote(system, target, plan, artifact, timeoutMs, 'install'),
  doctor: (target, plan, timeoutMs) => remote(system, target, plan, undefined, timeoutMs, 'doctor'),
  // A remoting session cannot prove an interactive desktop opened. Never infer success from an installer exit.
  screen: async () => null,
});
function remote(system: RolloutSystem, target: Target, plan: Plan, artifact: Artifact | undefined, timeoutMs: number, stage: 'install' | 'doctor'): Promise<InstallResult> {
  return new Promise(resolveResult => {
    if (system.platform !== 'win32') return resolveResult({ status: 'failed', reason: 'windows-required' });
    const shell = system.shell();
    const child = execFile(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
      resolve(import.meta.dir, '../../scripts/office-rollout.ps1')],
    { env: windowsPowerShellEnv(shell, process.env), timeout: timeoutMs, maxBuffer: 65536, windowsHide: true }, (error, stdout) => {
      if (error) return resolveResult({ status: 'needs-human', reason: 'remote-outcome-unknown' });
      resolveResult(decodeInstallResult(stdout));
    });
    // No target, publisher, credentials or codes in process argv or diagnostic logs.
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ target, configurationName: plan.configurationName, publisher: plan.publisher, artifact, stage }));
  });
}

/** Real entry point shared by the administrative CLI and synthetic transport scenes. */
export async function runOfficeRollout(options: { root?: string; retry?: boolean; ports?: RolloutPorts; system?: RolloutSystem } = {}): Promise<Receipt> {
  const root = options.root ?? getElanousConfigDir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // User inventories and receipts must never be placed inside any checkout, including linked worktrees.
  for (let dir = realpathSync(root); ; dir = dirname(dir)) {
    // A scratch directory may contain an empty .git placeholder. Linked worktrees use a file.
    const marker = join(dir, '.git');
    if (existsSync(marker) && (!lstatSync(marker).isDirectory() || existsSync(join(marker, 'HEAD')))) {
      throw new Error('Rollout storage must be outside git');
    }
    if (dirname(dir) === dir) break;
  }
  const dir = join(root, 'office-rollout');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of [dir, join(dir, 'targets.json'), join(dir, 'receipt.json'), join(dir, 'receipt.json.tmp')]) {
    if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Rollout storage must not use symlinks');
  }
  const lock = join(dir, 'active');
  try { mkdirSync(lock); } catch { throw new Error('Rollout active; inspect before retrying'); }
  const receiptPath = join(dir, 'receipt.json');
  const ports = options.ports ?? production(options.system ?? here);
  try {
    const plan = readPlan(join(dir, 'targets.json'));
    const planDigest = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    if (!options.retry && existsSync(receiptPath)) {
      throw new Error('Existing rollout receipt found; pass --retry or archive it before starting a new rollout');
    }
    const previous: Receipt | undefined = options.retry ? JSON.parse(readFileSync(receiptPath, 'utf8')) : undefined;
    if (previous && previous.planDigest !== planDigest) throw new Error('Rollout plan changed; start a new rollout');
    const receipt: Receipt = { schema: 1, planDigest, rows: plan.targets.map(t =>
      previous?.rows.find(r => r.id === t.id) ?? { id: t.id, status: 'needs-human', reason: 'not-started', version: null }) };
    const save = () => {
      // ps1-encoding: not-ps1 staged rollout receipt is JSON
    writeFileSync(receiptPath + '.tmp', JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
      renameSync(receiptPath + '.tmp', receiptPath);
    };
    save();
    let artifact: Artifact;
    try { artifact = await ports.artifact(plan.version); if (artifact.version !== plan.version) throw new Error(); }
    catch { receipt.rows.forEach(r => { if (r.status !== 'verified' && r.reason === 'not-started') { r.status = 'failed'; r.reason = 'feed-unavailable-or-refused'; } }); save(); return receipt; }
    let cursor = 0;
    let workerError: unknown;
    const workers = Array.from({ length: Math.min(rolloutPolicy().throttleLimit, plan.targets.length) }, async () => {
      while (!workerError && cursor < plan.targets.length) {
        const index = cursor++, target = plan.targets[index]!, row = receipt.rows[index]!;
        if (row.status === 'verified') continue;
        try {
          const checkpoint = () => { try { save(); } catch (error) { workerError ??= error; throw error; } };
          try {
            // Persist the boundary before each remote operation. A lost install response
            // must never be interpreted as permission to install again.
            let stage: 'install' | 'doctor' | 'screen' =
              ['doctor-failed', 'doctor-unavailable', 'doctor-outcome-unknown'].includes(row.reason) ? 'doctor' :
              ['skydive-check-required', 'first-screen-mismatch', 'screen-outcome-unknown'].includes(row.reason) ? 'screen' : 'install';
            if (row.reason === 'remote-outcome-unknown') {
              const observed = await ports.probeInstall?.(target, plan) ?? null;
              if (observed === null) { row.status = 'needs-human'; checkpoint(); continue; }
              stage = observed === 'installed' ? 'doctor' : 'install';
            }
            if (stage === 'install') {
              row.status = 'needs-human'; row.reason = 'remote-outcome-unknown'; checkpoint();
              const installed = await ports.install(target, plan, artifact, rolloutPolicy().timeoutMs);
              if (installed.status !== 'installed') { row.status = installed.status; row.reason = installed.reason; checkpoint(); continue; }
              stage = ports.installIncludesDoctor ? 'screen' : 'doctor';
            }
            if (stage === 'doctor') {
              row.status = 'needs-human'; row.reason = 'doctor-outcome-unknown'; checkpoint();
              const result = await ports.doctor?.(target, plan, rolloutPolicy().timeoutMs);
              if (result && result.status !== 'installed') { row.status = result.status; row.reason = result.reason === 'remote-outcome-unknown' ? 'doctor-outcome-unknown' : result.reason; checkpoint(); continue; }
            }
            row.status = 'needs-human'; row.reason = 'screen-outcome-unknown'; checkpoint();
            const screen = await ports.screen(target);
            row.version = screen?.version ?? null;
            row.status = screen === null ? 'needs-human' : screen.opened && screen.version === plan.version ? 'verified' : 'failed';
            row.reason = screen === null ? 'skydive-check-required' : row.status === 'verified' ? 'first-screen-verified' : 'first-screen-mismatch';
          } catch (error) { if (workerError) throw error; row.status = 'needs-human'; }
          save();
        } catch (error) {
          workerError ??= error;
          throw error;
        }
      }
    });
    const settled = await Promise.allSettled(workers);
    const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected) throw rejected.reason;
    return receipt;
  } finally { rmSync(lock, { recursive: true }); }
}
