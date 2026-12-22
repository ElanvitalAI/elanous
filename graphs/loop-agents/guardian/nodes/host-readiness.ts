/**
 * HOST-READINESS-GATE — GUARDIAN's readiness sweep as graph nodes (graphs/triggers/host-readiness.yaml).
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts sweep     # code: probe ⊕ judge ⊕ rows (src/kit/host-readiness · repair and re-probe)
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts verify    # judge: last.json written this run · at least one host answered
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts autopsy   # a failed run's class ⊕ lesson (GUARDIAN memory)
 * Report: {stateRoot}/host-readiness/last.json (also appended to sweep.jsonl). A host that newly became not-ready is
 * named to OP in one coord line per run (never one mail per host).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { elanousCliArgv } from '../../../../src/instance/cli-bin.js';
import { liveReadinessGate, loadReadinessPolicy } from '../../../../src/kit/host-readiness/index.js';
import { liveRoleCtx, originTipEpoch, liveSsh, liveWriteRows, sweepReadiness, sweepTargets, type SweepDeps, type SweepReport } from '../../../../src/kit/host-readiness/live.js';
import { liveAuthDoor } from '../../../../src/kit/host-readiness/auth-restore.js';
import { debug } from '../../../../src/debug/log.js';
import { bodyReady, bodyTransition, graceNotices, liveBrainEvidence, type BrainEvidence } from '../../../../src/kit/host-readiness/body-ready.js';
import { recordFailure } from '../../../../src/kit/failure-inbox/index.js';
import { liveApply } from '../../../../src/kit/host-readiness/normalize.js';
import { acquireLockAsync } from '../../../../src/storage/file-lock.js';
import { autopsyStep } from './organs.js';

const GRAPH = 'host-readiness';
const dir = (root: string) => join(root, 'host-readiness');

const unverifiedHosts = (rep: SweepReport) => rep.results.filter(r => r.actions?.includes('verification:failed')).map(r => r.host);

// GUARDIAN and the readiness trigger can wake together. Share the same successful wave.
export async function scheduledSweep(root: string, intervalMs: number, notify?: (body: string) => boolean) {
  mkdirSync(dir(root), { recursive: true });
  const lock = await acquireLockAsync(join(dir(root), 'sweep.lock'), { breakDeadHolder: true, retryBusyMs: 1000 });
  try {
    try {
      const report: SweepReport = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8'));
      const age = Date.now() - Math.min(Date.parse(report.at), ...report.results.map(r => Date.parse(r.measuredAt)));
      if (Number.isFinite(intervalMs) && age >= 0 && age < intervalMs && !report.writeFailed.length && report.measured && !unverifiedHosts(report).length)
        return { outcome: 'ok', skipped: true };
    } catch { /* Missing evidence requires a sweep. */ }
    return await sweepStep(root, { notify: notify ?? notifyGuardian });
  } finally { lock.release(); }
}

/** HEAL hears which hosts live on a login that never answered, before that stops being enough. One open incident per host. */
export function noticeGrace(root: string, hosts: SweepDeps['hosts'], brains: BrainEvidence, nowMs: number): string[] {
  const contract = liveReadinessGate(nowMs).contract;
  const due = graceNotices(sweepTargets(hosts), brains, nowMs, contract);
  for (const { host, bodies } of due) recordFailure('Only a login that has not answered keeps this host open. Ask its brain once and restore it if that fails.',
    { kind: 'host', ref: host, by: 'HEAL', evidence: `${bodies.join('+')} · grace ends ${new Date(contract!.bodies!.signedInPassesUntilMs).toISOString()}` }, root, nowMs);
  return due.map(d => d.host);
}

/** host-readiness/bodies.json = what each host can take now. A body that opened or closed since the last sweep is one event. */
export function recordBodies(root: string, hosts: SweepDeps['hosts'], brains: BrainEvidence, nowMs: number, emit = (e: Record<string, unknown>) => { debug.log('host-readiness', 'body-transition', e, { level: 'info' }); }): void {
  const contract = liveReadinessGate(nowMs).contract, file = join(dir(root), 'bodies.json');
  let before: Record<string, Record<string, { open: boolean }>> = {};
  try { before = JSON.parse(readFileSync(file, 'utf8')).hosts ?? {}; } catch { /* first run */ }
  const now = Object.fromEntries(sweepTargets(hosts).map(f => [f.host, Object.fromEntries([...contract?.bodies?.kinds.keys() ?? []].map(body => {
    const view = bodyReady(f, body, brains, nowMs, contract);
    const event = bodyTransition(f.host, before[f.host]?.[body]?.open, view);
    if (event) emit(event);
    return [body, view];
  }))]));
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ at: new Date(nowMs).toISOString(), hosts: now })}\n`);
}

export async function sweepStep(root: string, deps: Partial<SweepDeps> & { notify?: (body: string) => boolean; loadHosts?: () => SweepDeps['hosts'] } = {}): Promise<Record<string, unknown>> {
  const rf = require('../../../../src/kit/resource-facts/index.js') as typeof import('../../../../src/kit/resource-facts/index.js');
  // checklist ⑥: the registry unreadable → nothing is probed or written · the reason is the run's observation
  let hosts: SweepDeps['hosts'];
  try { hosts = deps.loadHosts ? deps.loadHosts() : (deps.hosts ?? rf.resourceFacts({ fresh: true }).hosts); }
  catch (e) {
    const why = `host registry unreadable — nothing probed or written: ${(e as Error).message.slice(0, 200)}`;
    mkdirSync(dir(root), { recursive: true });
    appendFileSync(join(dir(root), 'sweep.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), error: why })}\n`);
    return { outcome: 'error', error: why, written: 0 };
  }
  const gate = liveReadinessGate(deps.now?.().getTime(), hosts);
  const policy = deps.policy ?? gate.policy ?? loadReadinessPolicy();
  // Reserve a different first wave before any ssh. Even a hard timeout or an unreachable
  // prefix cannot keep the same tail waiting forever. A missing cursor starts at the head.
  const targets = sweepTargets(hosts);
  if (targets.length > policy.sweep.concurrency) {
    mkdirSync(dir(root), { recursive: true });
    const cursor = join(dir(root), 'next-host');
    let next = '';
    try { next = readFileSync(cursor, 'utf8'); } catch { /* first pass */ }
    const start = Math.max(0, targets.findIndex(h => h.host === next));
    hosts = [...targets.slice(start), ...targets.slice(0, start)];
    writeFileSync(cursor, hosts[policy.sweep.concurrency]!.host);
  }
  const rep: SweepReport = await sweepReadiness({
    tipEpoch: deps.tipEpoch === undefined ? originTipEpoch(policy) : deps.tipEpoch,
    role: deps.role ?? liveRoleCtx(),
    policy, done: deps.done !== undefined ? deps.done : gate.done,
    hosts, inboxRoot: root, tabRoots: deps.tabRoots ?? { root, seatRoot: (await import('../../../../src/loops/msg-wake.js')).resolveSeatStateRoot({}) },
    authDoor: deps.authDoor,
    apply: deps.apply ?? (deps.ssh || deps.hosts || deps.loadHosts ? undefined : liveApply(policy, liveSsh)),
    ssh: deps.ssh ?? liveSsh, now: deps.now ?? (() => new Date()),
    writeRows: deps.writeRows ?? (rows => liveWriteRows(rows)),
  });
  if (!deps.hosts && !deps.ssh && !deps.loadHosts && !deps.writeRows) {
    const { measuredTags } = await import('../../../../src/kit/host-readiness/capability.js');
    const saved = new Map(rf.resourceFacts({ fresh: true }).hosts.map(h => [h.host, h.tags]));
    const drift = rep.results.filter(r => {
      const tags = saved.get(r.host);
      return r.passed && (!tags || JSON.stringify([...tags].sort()) !== JSON.stringify(measuredTags(tags, r.passed)));
    });
    Object.assign(rep, { capabilityTagDrift: drift.length });
    const after = rf.resourceFacts({ fresh: true }).hosts, brains = liveBrainEvidence();
    recordBodies(root, after, brains, Date.now());
    noticeGrace(root, after, brains, Date.now());
  }
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(join(dir(root), 'last.json'), `${JSON.stringify({ ...rep, info: gate.info })}\n`);
  appendFileSync(join(dir(root), 'sweep.jsonl'), `${JSON.stringify({ at: rep.at, measured: rep.measured, written: rep.written, tscLocks: rep.tscLocks,
    hosts: rep.results.map(r => `${r.host}:${r.outcome}${r.failed.length ? `(${r.failed.join(',')})` : ''}`) })}\n`);
  // one coord line per run for the hosts whose row moved to not-ready (a standing verdict is not re-announced)
  const newlyHeld = rep.results.filter(r => r.outcome === 'not-ready' && rep.changed.includes(r.host));
  if (newlyHeld.length && deps.notify) {
    deps.notify(`[GUARDIAN · 준비 점검] 배치 후보에서 빠진 호스트 ${newlyHeld.length} — ${newlyHeld.map(r => `${r.host} ${r.outcome} (${r.why})`).join(' · ').slice(0, 600)} · 보고서 {stateRoot}/host-readiness/last.json`);
  }
  // a verdict row that could not be written is a failed run (an old ready row may still admit a host now not ready) — retried next sweep
  const unverified = unverifiedHosts(rep);
  return { unverified, info: gate.info, outcome: !unverified.length && (rep.measured > 0 || !rep.results.length) && !rep.writeFailed.length ? 'ok' : 'fail', measured: rep.measured, written: rep.written,
    ready: rep.results.filter(r => r.outcome === 'ready').map(r => r.host), held: rep.results.filter(r => r.outcome === 'not-ready').map(r => `${r.host}:${r.failed.join(',')}`),
    unreachable: rep.results.filter(r => r.outcome === 'unreachable').map(r => r.host), writeFailed: rep.writeFailed };
}

// Browser authentication has its own think-lane clock; the readiness reflex never waits for it.
export async function authStep(root: string, deps: Parameters<typeof sweepStep>[1] = {}) {
  let used = false;
  const door = deps.authDoor ?? liveAuthDoor;
  const result = await sweepStep(root, { ...deps, authDoor: (provider, host) => {
    if (used) return Promise.resolve({ result: 'deferred' });
    used = true;
    return door(provider, host);
  } });
  writeFileSync(join(dir(root), 'auth-last.json'), JSON.stringify(result) + '\n');
  return result;
}

export function verifyStep(root: string, sinceMs: number): Record<string, unknown> {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as SweepReport;
    if (!Number.isFinite(Date.parse(rep.at)) || Date.parse(rep.at) < sinceMs) return { outcome: 'fail', why: `last.json is from ${rep.at}` };
    if (unverifiedHosts(rep).length) return { outcome: 'fail', why: 'Repair unverified on ' + unverifiedHosts(rep).join(', ') };
    if (rep.writeFailed?.length) return { outcome: 'fail', why: `verdict rows not written: ${rep.writeFailed.join(' · ').slice(0, 300)}` };
    if (rep.results.length && !rep.measured) return { outcome: 'fail', why: `no host answered the probe (${rep.results.map(r => `${r.host}: ${r.why}`).join(' · ').slice(0, 300)})` };
    return { outcome: 'ok', measured: rep.measured, ready: rep.results.filter(r => r.outcome === 'ready').length };
  } catch (e) { return { outcome: 'fail', why: `no report (${(e as Error).message.slice(0, 120)})` }; }
}

export function autopsyCause(root: string): { cls: string; detail: string } {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as SweepReport;
    if (unverifiedHosts(rep).length) return { cls: 'repair-unverified', detail: unverifiedHosts(rep).join(', ') };
    if (rep.writeFailed?.length) return { cls: 'row-write-failed', detail: rep.writeFailed.join(' · ').slice(0, 200) };
    if (rep.results.length && !rep.measured) return { cls: 'probe-unreachable', detail: rep.results.map(r => `${r.host}: ${r.why}`).join(' · ').slice(0, 200) };
    return { cls: 'unknown', detail: 'the report shows no failure — the run failed outside the sweep (timeout · crash)' };
  } catch (e) { return { cls: 'no-report', detail: (e as Error).message.slice(0, 160) }; }
}

const notifyGuardian = (body: string): boolean => { const [cmd, ...pre] = elanousCliArgv(); const r = spawnSync(cmd!, [...pre, 'msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--body', body], { encoding: 'utf8', timeout: 30_000 }); return !r.error && r.status === 0; };
if (import.meta.main) {
  const root = effectiveInstanceRoot();
  const step = process.argv[2] ?? '';
  const run = async () => step === 'auth' ? authStep(root) : step === 'sweep' ? scheduledSweep(root, liveReadinessGate().policy?.sweepIntervalMs ?? 0) : step === 'verify' ? verifyStep(root, Date.now() - 20 * 60_000) : step === 'autopsy' ? autopsyStep(root, GRAPH, autopsyCause(root)) : { outcome: 'error', error: `unknown step ${step} (sweep · verify · autopsy)` };
  run().then(o => console.log(JSON.stringify(o)), e => console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })));
}
