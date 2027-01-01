/**
 * HOST-READINESS-GATE — GUARDIAN's readiness sweep as graph nodes (graphs/triggers/host-readiness.yaml).
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts sweep     # code: probe ⊕ judge ⊕ rows (src/kit/host-readiness · repair and re-probe)
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts verify    # judge: last.json written this run · at least one host answered
 *   bun graphs/loop-agents/guardian/nodes/host-readiness.ts autopsy   # a failed run's class ⊕ lesson (GUARDIAN memory)
 * Report: {stateRoot}/host-readiness/last.json (also appended to sweep.jsonl). A host that newly became not-ready is
 * named to OP in one coord line per run (never one mail per host).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { elanousCliArgv } from '../../../../src/instance/cli-bin.js';
import { liveReadinessGate, loadReadinessPolicy } from '../../../../src/kit/host-readiness/index.js';
import { liveServerAddresses } from '../../../../src/kit/host-readiness/server-address.js';
import { liveRoleCtx, originTipEpoch, liveSsh, liveWriteRows, sweepReadiness, sweepTargets, type SweepDeps, type SweepReport } from '../../../../src/kit/host-readiness/live.js';
import { liveAuthDoor } from '../../../../src/kit/host-readiness/auth-restore.js';
import { debug } from '../../../../src/debug/log.js';
import { bodyReady, bodyTransition, graceNotices, liveBrainEvidence, type BrainEvidence } from '../../../../src/kit/host-readiness/body-ready.js';
import { recordFailure } from '../../../../src/kit/failure-inbox/index.js';
import { liveApply } from '../../../../src/kit/host-readiness/normalize.js';
import { clearReadiness, holdReadiness, sweepEnded, sweepStarted } from '../../../../src/kit/host-readiness/inflight.js';
import { acquireLockAsync } from '../../../../src/storage/file-lock.js';
import { autopsyStep } from './organs.js';
import { autopsyCause, unverifiedHosts, verifyStep } from './host-readiness-report.js';
export { autopsyCause, verifyStep } from './host-readiness-report.js';

const PROCESS_BEGAN = Date.now() - process.uptime() * 1000;
const GRAPH = 'host-readiness';
const dir = (root: string) => join(root, 'host-readiness');

/** The baseline is created once even when the first rounds never finish. The exclusive marker
 * serializes simultaneous waiters without depending on the sweep lock they are monitoring. */
export function alarmReadiness(root: string, policy: ReturnType<typeof loadReadinessPolicy>, now = Date.now()): number {
  const ages = [...(policy.lifecycle?.values() ?? [])].map(x => x.verdictMaxAgeS)
    .concat([...(policy.capabilityAge?.values() ?? [])], policy.office ? [policy.office.maxAgeS] : [])
    .filter(x => Number.isFinite(x) && x > 0);
  if (!ages.length || !policy.sweep.alarmFile) return Infinity;
  mkdirSync(dir(root), { recursive: true });
  const baseline = join(dir(root), 'alarm-baseline');
  try { const fd = openSync(baseline, 'wx'); try { writeFileSync(fd, String(now)); } finally { closeSync(fd); } } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  let last = Number(readFileSync(baseline, 'utf8'));
  try { const at = Date.parse(JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')).at); if (Number.isFinite(at)) last = at; } catch { /* no finished report */ }
  const due = last + Math.min(...ages) * 500;
  if (now > due) {
    const marker = join(dir(root), `alarmed-${last}`);
    try {
      const fd = openSync(marker, 'wx'); closeSync(fd);
      try {
        const file = join(root, policy.sweep.alarmFile);
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), since: new Date(last).toISOString(), message: 'No readiness round has finished; placement answers are aging.' })}\n`);
      } catch (e) { unlinkSync(marker); throw e; }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
  return Math.max(1, due - now + 1);
}



// GUARDIAN and the readiness trigger can wake together. Share the same successful wave. Half an interval is «together»: with a whole one the
// 5-minute trigger found its own last sweep a few seconds too young and skipped every other turn (12-23: servers were read every 10 minutes).
export async function scheduledSweep(root: string, intervalMs: number, notify?: (body: string) => boolean, options: Partial<SweepDeps> & { loadHosts?: () => SweepDeps['hosts']; afterReport?: () => Promise<void> } = {}) {
  mkdirSync(dir(root), { recursive: true });
  const policy = options.policy ?? loadReadinessPolicy();
  const began = options.began ?? PROCESS_BEGAN;
  let alarm: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    try {
      const dueIn = alarmReadiness(root, policy);
      if (Number.isFinite(dueIn)) alarm = setTimeout(watch, Math.min(Math.max(dueIn, 1000), 2147483647));
    } catch (e) { console.error('readiness alarm failed', e); }
  };
  watch();
  try {
  const remaining = Math.min(policy.sweep.startWithinS, policy.sweep.endsWithinS) * 1000 - (Date.now() - began);
  if (remaining <= 0) return { outcome: 'error', error: 'not started: no time left' };
  let lock: Awaited<ReturnType<typeof acquireLockAsync>>;
  try {
    const retry = Math.min(100, remaining);
    lock = await acquireLockAsync(join(dir(root), 'sweep.lock'), { breakDeadHolder: true, retryBusyMs: retry, maxTries: Math.max(1, Math.ceil(remaining / retry)) });
  } catch (e) {
    if (String(e).includes('timed out')) return { outcome: 'error', error: 'not started: lock busy' };
    throw e;
  }
  try {
    try {
      const report: SweepReport = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8'));
      const age = Date.now() - Math.min(Date.parse(report.at), ...report.results.map(r => Date.parse(r.measuredAt)));
      if (Number.isFinite(intervalMs) && age >= 0 && age < intervalMs / 2 && !report.writeFailed.length && report.measured && !unverifiedHosts(report).length)
        return { outcome: 'ok', skipped: true };
    } catch { /* Missing evidence requires a sweep. */ }
    return await sweepStep(root, { ...options, policy, began, notify: notify ?? notifyGuardian });
  } finally { lock.release(); }
  } finally { if (alarm) clearTimeout(alarm); }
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

export async function sweepStep(root: string, deps: Partial<SweepDeps> & { notify?: (body: string) => boolean; loadHosts?: () => SweepDeps['hosts']; afterReport?: () => Promise<void>; holds?: boolean } = {}): Promise<Record<string, unknown>> {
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
  const injected = Boolean(deps.policy || deps.hosts || deps.ssh || deps.loadHosts || deps.writeRows);
  const gate = injected ? { info: [], policy: null, done: null } : liveReadinessGate(deps.now?.().getTime(), hosts);
  const policy = deps.policy ?? gate.policy ?? loadReadinessPolicy();
  if (Date.now() - (deps.began ?? Date.now()) >= Math.min(policy.sweep.startWithinS, policy.sweep.endsWithinS) * 1000)
    return { outcome: 'error', error: 'not started: no time left' };
  // Reserve a different first wave before any ssh. Even a hard timeout or an unreachable
  // prefix cannot keep the same tail waiting forever. A missing cursor starts at the head.
  const targets = sweepTargets(hosts);
  let nextCursor: string | undefined;
  if (targets.length > policy.sweep.concurrency) {
    mkdirSync(dir(root), { recursive: true });
    const cursor = join(dir(root), 'next-host');
    let next = '';
    try { next = readFileSync(cursor, 'utf8'); } catch { /* first pass */ }
    const start = Math.max(0, targets.findIndex(h => h.host === next));
    hosts = [...targets.slice(start), ...targets.slice(0, start)];
    nextCursor = hosts[policy.sweep.concurrency]!.host;
  }
  let first: readonly string[] = [];
  try { first = (JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as SweepReport).left ?? []; } catch { /* first pass */ }
  // A server is held only for its own lost verdict, for one sweep (policy sweep.verdict_hold_s): the hold is written when its first
  // probe starts (a sweep killed mid-way leaves it, and it ends by itself) and cleared when its verdict is written. Others go on.
  // While this sweep is alive its own probe holds do not count: a server keeps its last good verdict until its new one is written
  // (cleared at once) — one slow server never holds the others. Only a sweep that died leaves holds that count.
  const live = !deps.hosts && !deps.ssh && !deps.loadHosts && !deps.writeRows;
  const holds = deps.holds ?? live;
  const holdS = policy.sweep.verdictHoldS ?? loadReadinessPolicy().sweep.verdictHoldS!;
  const sweepId = { pid: process.pid, startedAtMs: Date.now() };
  if (holds) { try { sweepStarted(root, sweepId); } catch { /* without the marker, holds count at once: one sweep at most */ } }
  const started = new Set<string>();
  const probeSsh: SweepDeps['ssh'] = (host, script, timeoutMs, input) => {
    if (holds && !started.has(host)) {
      started.add(host);
      try { holdReadiness(root, [host], 'probe-cut-off', Date.now(), holdS, sweepId); } catch { /* an unwritable hold never stops the probe */ }
    }
    return (deps.ssh ?? liveSsh)(host, script, timeoutMs, input);
  };
  const innerWrite = deps.writeRows ?? (rows => liveWriteRows(rows));
  const writeRows: SweepDeps['writeRows'] = rows => {
    const n = innerWrite(rows);
    if (holds && n > 0) { try { clearReadiness(root, rows.map(r => r.host), Date.now()); } catch { /* the end of the sweep clears it too */ } }
    return n;
  };
  const rep: SweepReport = await sweepReadiness({
    first, began: deps.began,
    onStart: () => {
      if (nextCursor) {
        writeFileSync(join(dir(root), 'next-host'), nextCursor);
        nextCursor = undefined;
      }
    },
    report: rep => {
      if (!rep.started && rep.left?.length) return;
      mkdirSync(dir(root), { recursive: true });
      writeFileSync(join(dir(root), 'last.json'), `${JSON.stringify({ ...rep, info: gate.info })}\n`);
      appendFileSync(join(dir(root), 'sweep.jsonl'), `${JSON.stringify({ at: rep.at, measured: rep.measured, written: rep.written, tscLocks: rep.tscLocks, left: rep.left,
        hosts: rep.results.map(r => `${r.host}:${r.outcome}${r.failed.length ? `(${r.failed.join(',')})` : ''}`) })}\n`);
    },
    tipEpoch: deps.tipEpoch === undefined ? (deps.ssh || deps.hosts || deps.loadHosts ? null : originTipEpoch(policy)) : deps.tipEpoch,
    // Injected hosts or transport must not contact the live HQ arbiter; missing role evidence stays unmeasured.
    role: deps.role ?? (deps.ssh || deps.hosts || deps.loadHosts ? undefined : liveRoleCtx()),
    addresses: deps.addresses ?? (deps.ssh || deps.hosts || deps.loadHosts ? undefined : liveServerAddresses()),
    policy, done: deps.done !== undefined ? deps.done : gate.done,
    hosts, inboxRoot: root, tabRoots: deps.tabRoots ?? (live ? { root, seatRoot: (await import('../../../../src/loops/msg-wake.js')).resolveSeatStateRoot({}) } : undefined),
    authDoor: deps.authDoor,
    apply: deps.apply ?? (deps.ssh || deps.hosts || deps.loadHosts ? undefined : liveApply(policy, liveSsh, undefined, root)),
    again: deps.again ?? (deps.ssh ? undefined : { afterS: policy.sweep.askAgainAfterS, wait: ms => new Promise(r => { setTimeout(r, ms); }) }),
    ssh: probeSsh, now: deps.now ?? (() => new Date()),
    writeRows,
  });
  if (holds) {
    const failed = new Set(rep.writeFailed.map(s => s.split(':')[0]!));
    try {
      clearReadiness(root, rep.results.filter(r => !failed.has(r.host)).map(r => r.host), Date.now());
      holdReadiness(root, [...failed], 'verdict-write-failed', Date.now(), holdS);
    } catch { /* an unwritable hold file never stops the sweep; readers then hold nobody and say so */ }
    try { sweepEnded(root, sweepId); } catch { /* a stale marker names a dead pid: its holds count */ }
  }
  if (!rep.started && rep.left?.length) return { outcome: 'error', error: 'not started: no time left', left: rep.left };
  if (deps.afterReport) await deps.afterReport();
  if (live) {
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
  // READINESS-ONE-SERVER-IS-NOT-THE-ROUND: this node ended at «failed … without a reason» 105 times in a day (12-30). The reason is in the result:
  // which server's repair could not be confirmed, which row was not written, or that no server answered. Server names and check ids only, never a value.
  if (result.outcome !== 'fail') return result;
  const names = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  const unverified = names(result.unverified), notWritten = names(result.writeFailed);
  const why = [unverified.length && `repair not confirmed on ${unverified.join(', ')}`, notWritten.length && `rows not written: ${notWritten.join(' · ')}`,
    !result.measured && 'no server answered'].filter(Boolean).join(' · ').slice(0, 300);
  return { ...result, why: why || 'the sweep reported a failure without naming it' };
}

const notifyGuardian = (body: string): boolean => { const [cmd, ...pre] = elanousCliArgv(); const r = spawnSync(cmd!, [...pre, 'msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--body', body], { encoding: 'utf8', timeout: 30_000 }); return !r.error && r.status === 0; };
if (import.meta.main) {
  const root = effectiveInstanceRoot();
  const step = process.argv[2] ?? '';
  const run = async () => step === 'auth' ? authStep(root) : step === 'sweep' ? scheduledSweep(root, liveReadinessGate().policy?.sweepIntervalMs ?? 0) : step === 'verify' ? verifyStep(root, Date.now() - 20 * 60_000) : step === 'autopsy' ? autopsyStep(root, GRAPH, autopsyCause(root)) : { outcome: 'error', error: `unknown step ${step} (sweep · verify · autopsy)` };
  run().then(o => console.log(JSON.stringify(o)), e => console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })));
}
