// BROWSER-SCENE-A-ARM64-PARALLELS: Scene A arm64 Parallels auxiliary rehearsal → one real-device receipt.
// Observation: redacted rehearsal card + restore status + 1 receipt row in browser-device-lane/attempts.jsonl.
// Decision: ledger-selected arch:arm64 Parallels host + withSnapshot + guest isolation + Scene A policy bounds.
// Recovery/handoff: missing/busy host, unverified isolation, or failed snapshot restore writes NO receipt and reports reason.
import { appendFileSync } from 'node:fs';
import { prlTransportOptions, runnerPolicy } from '../land-graph/win-receipt-runner-policy.js';
import {
  baseSnapshot, carrierSh, guest, prlRun, prlTarget, prlUnstick, prlVmLock, withSnapshot,
  type CarrierSh, type PrlRun, type PrlTarget, type PrlUnstick,
} from '../land-graph/win-scenario-prlctl-transport.js';
import { selectExperimentVmHost, type SelectedVmHost } from '../rtcu/cross-os-one-mac.js';

export type GuestSceneAOutcome = {
  state: { packaged?: unknown; version?: unknown; platform?: unknown; arch?: unknown; launch?: unknown; device?: unknown };
  metrics: { completed?: unknown; canaries?: unknown; seconds?: unknown; taps?: unknown; handleVerified?: unknown };
};

export interface ParallelsRehearsalDeps {
  ledgerPath?: string;
  connect?: (host: string) => { run: PrlRun; sh: CarrierSh; unstick?: PrlUnstick };
  runGuestSceneA?: (ctx: { target: PrlTarget; run: PrlRun; timeoutMs: number }) => Promise<GuestSceneAOutcome>;
}

type Row = Record<string, unknown>;

const tagValue = (h: SelectedVmHost, axis: string): string | undefined => {
  const values = h.tags.filter(t => t.startsWith(axis + ':'));
  return values.length === 1 ? values[0]!.slice(axis.length + 1) : undefined;
};

const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;

async function defaultGuestSceneA(ctx: { target: PrlTarget; run: PrlRun; timeoutMs: number }, pwsh: string): Promise<GuestSceneAOutcome> {
  // Run the packaged Elanous Browser Scene A rehearsal probe inside the guest user session.
  const cmd = `$ErrorActionPreference='Stop'; ` +
    `$p = elanous browser device-lane state --json; ` +
    `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ` +
    `$m = elanous browser scene-a --json; ` +
    `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ` +
    `Write-Output ($p + '::SCENE_A::' + $m)`;
  const r = ctx.run(['exec', ctx.target.vm, '--current-user', pwsh, '-NoProfile', '-NonInteractive', '-Command', cmd], ctx.timeoutMs);
  if (!r.timedOut && r.status !== 0 && /unknown command ['"]scene-a['"]/i.test(`${r.stdout}\n${r.stderr ?? ''}`)) {
    throw Error('Windows guest does not support browser scene-a');
  }
  if (r.timedOut || r.status !== 0) throw Error('Guest rehearsal failed');
  const [stateRaw, metricsRaw] = r.stdout.trim().split('::SCENE_A::');
  if (!stateRaw || !metricsRaw) throw Error('Invalid guest rehearsal output');
  return { state: JSON.parse(stateRaw), metrics: JSON.parse(metricsRaw) };
}

export async function runParallelsSceneARehearsal(opts: {
  ledgerFile: string;
  signatureVerified: boolean;
  recording?: string;
  validateReceipt: (r: Row) => void;
  receiptFailure: (r: Row) => string | null;
  lastAt: (ledger: string, platform: unknown) => number;
  recordingHash: (path: string) => Promise<string>;
}, deps: ParallelsRehearsalDeps = {}) {
  const policy = runnerPolicy();
  const p = policy.prl;
  const host = selectExperimentVmHost({
    ledgerPath: deps.ledgerPath,
    eligible: h => tagValue(h, 'arch') === 'arm64' && !!tagValue(h, p.vm_tag) && !!tagValue(h, p.snapshot_tag),
  });
  if (!host) return { ok: false as const, reason: 'No eligible arm64 Parallels host in ledger' };

  const target = prlTarget({ prlHost: host.host, prlVm: tagValue(host, p.vm_tag), prlSnapshot: tagValue(host, p.snapshot_tag) });
  const conn = deps.connect?.(target.host) ?? { run: prlRun(target.host), sh: carrierSh(target.host), unstick: prlUnstick(target.host) };
  const lock = prlVmLock(target, { run: conn.run, sh: conn.sh, dir: p.lock_dir, ttlSec: p.lock_ttl_sec });
  if ('reason' in lock) return { ok: false as const, reason: `Parallels VM unavailable (${lock.reason})` };

  try {
    const base = baseSnapshot(conn.run, target.vm, target.snapshot);
    if ('reason' in base) return { ok: false as const, reason: `Base snapshot unavailable (${base.reason})` };
    const snapTarget: PrlTarget = { host: target.host, vm: target.vm, snapshot: base.id };
    const { retry, settle, denyGuestPaths } = prlTransportOptions(policy);
    const timeoutMs = policy.timeout_sec * 1000;

    const snap = await withSnapshot(snapTarget, conn.run, async () => {
      const g = guest(conn.run, snapTarget.vm, timeoutMs, undefined, { retry, settle });
      await g.ready();
      const exposed = denyGuestPaths.map(path => `(Test-Path -LiteralPath '${path}' -ErrorAction Stop)`).join(' -or ');
      const probe = conn.run(['exec', snapTarget.vm, '--current-user', p.pwsh, '-NoProfile', '-NonInteractive',
        '-Command', `if (${exposed}) { 'shared' } else { 'isolated' }`], timeoutMs);
      if (probe.timedOut || probe.status !== 0 || probe.stdout.trim() !== 'isolated') throw Error('Isolation unverified');
      const runGuest = deps.runGuestSceneA ?? (c => defaultGuestSceneA(c, p.pwsh));
      return runGuest({ target: snapTarget, run: conn.run, timeoutMs });
    }, conn.unstick, undefined, conn.sh);

    if (!snap.restore.ok) {
      return { ok: false as const, reason: 'Snapshot restore failed; inspect Parallels VM', restore: snap.restore };
    }
    if ('error' in snap || !snap.value) {
      const reason = 'error' in snap && snap.error === 'Windows guest does not support browser scene-a'
        ? snap.error : 'Scene A guest rehearsal unavailable';
      return { ok: false as const, reason, restore: snap.restore };
    }

    const { state, metrics } = snap.value;
    const row: Row = {
      packaged: state.packaged, version: state.version, platform: state.platform, arch: state.arch,
      auxiliary: 'parallels', launch: state.launch, device: state.device, at: Date.now(),
      scene: 'A', signatureVerified: opts.signatureVerified, completed: metrics.completed === true,
      handleVerified: metrics.handleVerified === true,
    };
    for (const key of ['canaries', 'seconds', 'taps'] as const) {
      if (count(metrics[key])) row[key] = metrics[key];
    }
    opts.validateReceipt(row);
    const reason = opts.receiptFailure(row);
    if (reason) return { ok: false as const, reason, restore: snap.restore };
    if (opts.recording) row.recording = await opts.recordingHash(opts.recording);
    row.at = Math.max(Number(row.at), opts.lastAt(opts.ledgerFile, row.platform) + 1);
    appendFileSync(opts.ledgerFile, JSON.stringify(row) + '\n', { mode: 0o600 });
    return {
      ok: true as const, scene: 'A', platform: row.platform, arch: row.arch, auxiliary: 'parallels',
      restore: snap.restore, receipt: { at: row.at, version: row.version, seconds: row.seconds, recording: row.recording },
    };
  } catch {
    return { ok: false as const, reason: 'Parallels Scene A rehearsal failed. Check host ledger, VM isolation and metrics.' };
  } finally {
    lock.unlock();
  }
}
