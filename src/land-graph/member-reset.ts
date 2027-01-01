import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runnerPolicy } from './win-receipt-runner-policy.js';
import { baseSnapshot, carrierSh, guest, prlTarget, prlVmLock, restorePrlSnapshot, vmUuid } from './win-scenario-prlctl-transport.js';
import type { OfficeDeps, OfficeMember } from './win-office.js';
import { psQuote } from '../platform/ps-quote.js';
import { setOfficeResetHold } from '../resource-ledger/host-registry.js';

type ResetMember = OfficeMember & { resetHold?: string };
type Journal = { carrier: string; base: string; members: ResetMember[]; readyCount?: number };
type Observation = { empty: boolean; markerGone: boolean; bootTime: string };
type Attempt = { observation: Observation | 'not measured'; baselineBootTime: string | 'not measured'; error?: string };
type MemberReceipt = { name: string; ok: boolean; elapsedMs: number | 'not measured'; attempts: Attempt[]; excluded: boolean };
export type ResetDeps = {
  office: OfficeDeps;
  memberLock(vm: string): { unlock(): void };
  hold(name: string, reason: string, held: boolean): void;
  workDir: string;
  now(): number;
};

export function liveResetDeps(carrier: string, office: OfficeDeps): ResetDeps {
  const p = runnerPolicy(), sh = carrierSh(carrier);
  return { office, workDir: p.remote_root, now: () => performance.now(),
    hold: (name, reason, held) => setOfficeResetHold(name, office.policy.actor, reason, held),
    memberLock(vm) {
      const lock = prlVmLock({ vm }, { run: office.run, sh, dir: p.prl.lock_dir, ttlSec: p.prl.lock_ttl_sec });
      if ('reason' in lock) throw Error(lock.reason);
      return lock;
    } };
}

function observe(d: ResetDeps, uuid: string, marker: string): Observation {
  const g = guest(d.office.run, uuid, d.office.policy.timeout_ms);
  g.mkdir();
  const r = g.exec(`$ErrorActionPreference='Stop'; $p=${psQuote(d.workDir)}; if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'Work folder missing' }; $b=(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime; if (-not $b) { throw 'Boot time missing' }; @{empty=(@(Get-ChildItem -Force -LiteralPath $p -ErrorAction Stop).Count -eq 0); markerGone=(-not (Test-Path -LiteralPath (Join-Path $env:TEMP '${marker}'))); bootTime=$b.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress`);
  const v = JSON.parse(r.stdout) as Partial<Observation>;
  if (typeof v.empty !== 'boolean' || typeof v.markerGone !== 'boolean' || typeof v.bootTime !== 'string' || !Number.isFinite(Date.parse(v.bootTime))) throw Error('Invalid Windows observations');
  return v as Observation;
}

async function start(d: ResetDeps, carrier: string, uuid: string, snapshot: string) {
  const p = d.office.policy;
  const result = restorePrlSnapshot({ host: carrier, vm: uuid, snapshot }, d.office.run);
  if (!result.ok) throw Error(`Snapshot restore failed: ${result.state}`);
  const r = d.office.run([result.state === 'stopped' ? 'start' : 'resume', uuid], p.timeout_ms);
  if (r.status !== 0 || r.timedOut) throw Error('Windows start failed');
  await guest(d.office.run, uuid, p.timeout_ms).ready(p.ready_ms);
}

/** Reset only a UUID proven to be a prepared clone in the locked office journal. */
export async function resetOfficeMembers(carrier: string, selection: string, d: ResetDeps): Promise<{ members: MemberReceipt[] }> {
  const o = d.office;
  prlTarget({ prlHost: carrier, prlVm: o.base, prlSnapshot: o.policy.snapshot });
  if (!/^[A-Za-z]:(?:\/[\w-]+)+$/.test(d.workDir)) throw Error('Invalid work folder');
  const officeLock = o.lock();
  try {
    const path = join(o.root, carrier + '.json');
    const j = JSON.parse(readFileSync(path, 'utf8')) as Journal;
    if (j.carrier !== carrier || j.base !== o.base || !Array.isArray(j.members)) throw Error('Invalid office journal');
    if (new Set(j.members.map(m => m.name)).size !== j.members.length) throw Error('Duplicate office member');
    const ids = j.members.flatMap(m => m.uuid ? [m.uuid.toLowerCase()] : []);
    if (new Set(ids).size !== ids.length) throw Error('Duplicate office member UUID');
    const save = () => {
      j.readyCount = j.members.filter(row => row.phase === 'prepared' && !row.error).length;
      writeFileSync(path + '.next', JSON.stringify(j), { mode: 0o600, flush: true });
      renameSync(path + '.next', path);
    };
    const canReset = (m: ResetMember) => (!m.error && !m.resetHold) || (m.error === 'Reset interrupted or in progress' && /^Office reset [a-f0-9-]{36}$/.test(m.resetHold ?? ''));
    const selected = selection === 'all' ? j.members.filter(m => m.phase === 'prepared' && canReset(m)) : j.members.filter(m => m.name === selection);
    if (!selected.length) throw Error('Member not owned by office');
    const receipts: MemberReceipt[] = [];
    for (const m of selected) {
      if (m.phase !== 'prepared' || !canReset(m) || !m.uuid || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(m.uuid) || m.name === o.base) throw Error(`Member not available: ${m.name}`);
      const started = d.now(), attempts: Attempt[] = [];
      const receipt: MemberReceipt = { name: m.name, ok: false, elapsedMs: 'not measured', attempts, excluded: false };
      const lock = d.memberLock(m.name);
      try {
        const baseId = vmUuid(o.run, o.base);
        if (!baseId || vmUuid(o.run, m.name) !== m.uuid || baseId === m.uuid) throw Error('Member identity mismatch');
        const holdReason = m.resetHold ?? `Office reset ${randomUUID()}`;
        // Persist the intent first: a process cut cannot leave an unclean member
        // eligible for another reset. The registry hold protects placement.
        m.error = 'Reset interrupted or in progress';
        m.resetHold = holdReason;
        save();
        d.hold(m.name, holdReason, true);
        for (let n = 0; n < 2 && !receipt.ok; n++) {
          const attempt: Attempt = { observation: 'not measured', baselineBootTime: 'not measured' }; attempts.push(attempt);
          try {
            const snap = baseSnapshot(o.run, m.uuid, o.policy.snapshot);
            if ('reason' in snap) throw Error(snap.reason);
            const state = o.run(['status', m.uuid], o.policy.timeout_ms);
            if (state.status !== 0 || state.timedOut) throw Error('Member state unknown');
            const current = state.stdout.trim().split(/\s+/).at(-1);
            if (current === 'stopped' || current === 'suspended') {
              const boot = o.run([current === 'stopped' ? 'start' : 'resume', m.uuid], o.policy.timeout_ms);
              if (boot.status !== 0 || boot.timedOut) throw Error('Windows start failed');
            } else if (current !== 'running') throw Error('Member state unknown');
            const marker = `eln-reset-${randomUUID()}`;
            const g = guest(o.run, m.uuid, o.policy.timeout_ms);
            await g.ready(o.policy.ready_ms); g.mkdir();
            const wrote = g.exec(`$ErrorActionPreference='Stop'; $m=Join-Path $env:TEMP '${marker}'; Set-Content -LiteralPath $m -Value 'reset marker'; if (-not (Test-Path -LiteralPath $m)) { throw 'Marker not written' }; 'marker-written'`);
            if (wrote.stdout.trim() !== 'marker-written') throw Error('Marker write not observed');
            await start(d, carrier, m.uuid, snap.id);
            const baseline = observe(d, m.uuid, marker);
            attempt.baselineBootTime = baseline.bootTime;
            await start(d, carrier, m.uuid, snap.id);
            attempt.observation = observe(d, m.uuid, marker);
            receipt.ok = baseline.empty && baseline.markerGone && attempt.observation.empty && attempt.observation.markerGone && attempt.observation.bootTime === baseline.bootTime;
            if (!receipt.ok) attempt.error = `Expected empty work folder, absent marker and matching snapshot boot times; observed baseline ${JSON.stringify(baseline)}, after restore ${JSON.stringify(attempt.observation)}`;
          } catch (e) { attempt.error = e instanceof Error ? e.message : String(e); }
        }
        if (!receipt.ok) {
          m.error = 'Reset failed after two attempts';
          save();
          receipt.excluded = true;
        } else {
          d.hold(m.name, holdReason, false);
          delete m.resetHold;
          delete m.error;
          save();
        }
      } finally {
        lock.unlock();
        const elapsed = d.now() - started;
        if (Number.isFinite(elapsed) && elapsed >= 0) receipt.elapsedMs = elapsed;
      }
      receipts.push(receipt);
    }
    return { members: receipts };
  } finally { officeLock.unlock(); }
}
