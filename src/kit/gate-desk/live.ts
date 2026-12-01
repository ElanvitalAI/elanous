// kit/gate-desk live — the desk's IO: the kinds file, the guardian's room, the detached runner, and the two 2a executors
// (e4-evidence · sim-scene). Every heavy run goes to a remote host the desk picked from the guardian's room (gate-remote
// checkout · isolated test universe) — the HQ host only pushes the commit and reads the result (mshq runs no tests).
import type { SpawnSyncReturns } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnElanous, spawnElanousSync } from '../../instance/spawn-elanous.js';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, requeueBusy, type DeskStore, type DispatchReport, type Job, type JobKinds, type JobResult, type RoomHost } from './index.js';
import { decideCapacity, latestRoom, leasedRoom, parseCapacityPolicy, parseCapLedger, planScale, unanswered, type CapacityDecision, type CapacityPolicy, type CapRow, type LeaseCandidate, type ScalePlan, type ScaleState } from './capacity.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const jobKindsPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'job-kinds.yaml');
export const loadJobKinds = (path = jobKindsPath()): JobKinds => parseJobKinds(readFileSync(path, 'utf8'));
export const deskRoot = (stateRoot: string): string => join(stateRoot, 'gate-desk');
export const liveDeskStore = (stateRoot: string): DeskStore => fileDeskStore(deskRoot(stateRoot));

/** The guardian's room for one lane: route-purpose hosts × hostRoom (measured load · RES host-slot leases · scale_headroom). */
export function liveRoom(lane: string, nowMs = Date.now(), stateRoot?: string): RoomHost[] {
  try {
    const sl = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const si = require('../stage-slots/index.js') as typeof import('../stage-slots/index.js');
    const g = require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js');
    const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
    const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
    const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
    const headroom = g.gp('scale_headroom');
    // a host's room is also bounded by its gate-remote slot cap (flock slots ON the host · shared with the land / pregate runs)
    const base = sl.liveLaneHosts(lane, nowMs).map((h) => ({ host: h.host, free: Math.min(si.hostRoom(h, { slotsPerHost: null, headroom }), gr.gateRemoteHostCap(settings, h.host)) })).filter((h) => h.free > 0);
    // GATE-DESK 2b: active hosts the guardian leased for this lane (room row) that the stage-slots room does not list yet
    const known = new Set(sl.liveLaneHosts(lane, nowMs).map((h) => h.host));
    return [...base, ...leasedRoom(latestRoom(readCapRows(capacityLedgerPath(stateRoot ?? effectiveStateRoot()))), lane, known)];
  } catch { return []; }
}
const effectiveStateRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();

const cliEntry = (): string => process.argv[1] ?? join(repoRoot(), 'bin', 'elanous.mjs');

/** One desk pass in this process (the gate-desk trigger graph's node · `eln job dispatch`). Never waits on a run. */
export function liveDispatch(stateRoot: string, nowMs = Date.now()): DispatchReport {
  const store = liveDeskStore(stateRoot);
  const kinds = loadJobKinds();
  const report = dispatchOnce(store, kinds, {
    nowMs, runnerHost: hostname(),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    kill: (pid) => { process.kill(pid, 'SIGTERM'); },
    room: (lane) => liveRoom(lane, nowMs, stateRoot),
    registryHosts: () => {
      try {
        const h = require('../../nexus/host-registry/store.js') as typeof import('../../nexus/host-registry/store.js');
        const names = new Set<string>();
        for (const [key, r] of Object.entries(h.readHostLedgerStrict()?.hosts ?? {})) { names.add(key); names.add(r.host); for (const a of r.aliases ?? []) names.add(a); }
        return names;
      } catch { return new Set<string>(); }
    },
    launch: (job) => {
      const child = spawnElanous(['job', 'run', job.key], { bin: cliEntry(), detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_TRACK: job.by } });
      child.unref();
      return child.pid ?? null;
    },
  });
  mkdirSync(deskRoot(stateRoot), { recursive: true });
  const tmp = join(deskRoot(stateRoot), `last-dispatch.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(report)); renameSync(tmp, join(deskRoot(stateRoot), 'last-dispatch.json'));
  return report;
}

// ── executors ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type ExecOutcome = (JobResult & { failed?: boolean }) | { busy: string };
const tail = (s: string, n = 600) => s.trim().slice(-n);
const receiptPathOf = (stateRoot: string, key: string) => join(deskRoot(stateRoot), 'receipts', key, 'receipt.json');
const writeReceipt = (path: string, body: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(body, null, 1)); };

/** e4-evidence: the one evidence door (`release checklist evidence run <cell> --host <h>`) — it dispatches to the host over
 *  gate-remote, logs the receipt event and appends the E4 line to the cell (snapshot write). */
function execE4(job: Job, stateRoot: string, timeoutMs: number): ExecOutcome {
  const { cell, version } = job.params;
  if (!cell || !version) return { rc: null, why: 'params cell · version required', failed: true };
  const r = spawnElanousSync(['release', 'checklist', 'evidence', 'run', cell, '--version', version, '--host', job.host ?? '', '--json'],
    { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, ELANOUS_TRACK: job.by } }) as SpawnSyncReturns<string>;
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error && /ETIMEDOUT|timed out/u.test(String(r.error))) return { rc: null, why: `timeout ${Math.round(timeoutMs / 60_000)}m`, outTail: tail(out), failed: true };
  let parsed: Record<string, unknown> | null = null;
  for (const line of (r.stdout ?? '').trim().split('\n').reverse()) { try { parsed = JSON.parse(line) as Record<string, unknown>; break; } catch { /* next */ } }
  if (!parsed) return { rc: null, why: `no receipt (exit ${r.status ?? 'signal'})`, outTail: tail(out), failed: true };
  const path = receiptPathOf(stateRoot, job.key);
  writeReceipt(path, { kind: job.kind, key: job.key, attempt: job.attempt, params: job.params, ...parsed });
  return { rc: typeof parsed.rc === 'number' ? parsed.rc : (r.status ?? null), outTail: tail(out, 300), receiptPath: path };
}

const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** sim-scene: runNamedScene (every seed · build must carry #pr@head) with each seed run on the job's remote host at the
 *  build commit; the summary comes back to the local sim-evidence root so the judge reads it like before. */
function execScene(job: Job, timeoutMs: number): ExecOutcome {
  const { world, scene, pr, head } = job.params;
  if (!world || !scene || !pr || !head || !job.host) return { rc: null, why: 'params world · scene · pr · head and a host required', failed: true };
  const se = require('../requirement-judge/sim-evidence.js') as typeof import('../requirement-judge/sim-evidence.js');
  const sr = require('../requirement-judge/sim-run.js') as typeof import('../requirement-judge/sim-run.js');
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { installedBuildSha } = require('../../fed-observe/sources-live.js') as typeof import('../../fed-observe/sources-live.js');
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const policy = se.loadSimEvidencePolicy();
  const runRoot = se.simEvidenceRunRoot(policy);
  const git = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  const buildSha = installedBuildSha(repoRoot());
  const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
  const deadline = Date.now() + timeoutMs;
  let busy: string | null = null;
  const res = sr.runNamedScene({
    policy, git, runRoot, buildSha, exists: existsSync,
    fetchHead: (n) => { git(['fetch', '-q', 'origin', `pull/${n}/head`]); },
    read: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
    moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, existsSync(to) ? `${to}.${Date.now()}` : to); },
    write: (p, text) => { writeFileSync(p, text); },
    run: (argv) => {
      const runId = argv.includes('--run-id') ? argv[argv.indexOf('--run-id') + 1] ?? '' : '';
      const args = argv.filter((a) => !a.startsWith('--test')).map(shq).join(' ');
      const script = [
        'T="$(mktemp -d)/.elanous-test"',
        `bun bin/elanous.mjs "--test=$T" ${args}; rc=$?`,
        `f="$T/sim-world/${runId.replace(/[^A-Za-z0-9._-]/gu, '')}/summary.json"`,
        'echo __GATE_DESK_SUMMARY_BEGIN__; [ -f "$f" ] && cat "$f"; echo; echo __GATE_DESK_SUMMARY_END__',
        'rm -rf "$(dirname "$T")"; exit $rc',
      ].join('\n');
      const left = Math.max(30_000, deadline - Date.now()); // not-policy: floor of one remote call
      const o = gr.runOnRemote({ repo: HQ_REPO_DIR, host: job.host!, mirror: settings.mirror, commit: buildSha ?? undefined, argv: ['sh', '-c', script], hostCap: gr.gateRemoteHostCap(settings, job.host!), timeoutMs: left });
      if (o.kind === 'busy') { busy = `host ${job.host} busy (${o.occupied ?? '?'} slots)`; return { rc: 98, out: busy }; }
      if (o.kind === 'infra') return { rc: 1, out: `infra ${o.reason}${o.stage ? ` @${o.stage}` : ''}` };
      const stdout = o.stdout.toString('utf8');
      const m = /__GATE_DESK_SUMMARY_BEGIN__\n([\s\S]*?)\n?__GATE_DESK_SUMMARY_END__/u.exec(stdout);
      const summary = m?.[1]?.trim();
      if (runId && summary) { const dir = join(runRoot, 'sim-world', runId); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'summary.json'), summary); }
      return { rc: o.rc, out: `${stdout.replace(m?.[0] ?? '', '')}${o.stderr.toString('utf8')}` };
    },
  }, world, scene, Number(pr), head);
  if (busy) return { busy };
  return { rc: res.rc, outTail: tail(res.out, 400) };
}

/** `eln job run <key>` — the detached runner the desk launched: run the job once on its host, write the receipt, finish. */
export function runJobOnce(stateRoot: string, key: string, nowMs: () => number = Date.now): Job | null {
  const store = liveDeskStore(stateRoot);
  const job = store.read(key);
  if (!job || job.status !== 'running' || !job.host) return job;
  const kind = loadJobKinds().kinds.get(job.kind);
  if (!kind) { return finish(store, key, job.attempt, { rc: null, why: `kind ${job.kind} not declared`, failed: true }, nowMs()); }
  const timeoutMs = kind.timeoutMin * 60_000; // not-policy: unit conversion of job-kinds.yaml timeout_min
  let out: ExecOutcome;
  try {
    out = job.kind === 'e4-evidence' ? execE4(job, stateRoot, timeoutMs)
      : job.kind === 'sim-scene' ? execScene(job, timeoutMs)
      : { rc: null, why: `no executor for kind ${job.kind} (2a wires e4-evidence · sim-scene)`, failed: true };
  } catch (e) { out = { rc: null, why: `executor threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, failed: true }; }
  if ('busy' in out) { requeueBusy(store, key, job.attempt, out.busy, nowMs()); return store.read(key); }
  if (!out.receiptPath && !out.failed) {
    const path = receiptPathOf(stateRoot, key);
    writeReceipt(path, { kind: job.kind, key, attempt: job.attempt, params: job.params, host: job.host, rc: out.rc, outTail: out.outTail ?? '' });
    out = { ...out, receiptPath: path };
  }
  return finish(store, key, job.attempt, out, nowMs());
}

// ── GATE-DESK 2b: the scale contract (desk tick ⊕ guardian pulse) ──────────────────────────────────────────────────────────
export const capacityLedgerPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'capacity.jsonl');
export const loadCapacityPolicy = (path = jobKindsPath()): CapacityPolicy => parseCapacityPolicy(readFileSync(path, 'utf8'));
export function readCapRows(path: string): CapRow[] { try { return parseCapLedger(readFileSync(path, 'utf8')); } catch { return []; } }
function appendCapRows(stateRoot: string, rows: readonly CapRow[]): void {
  if (!rows.length) return;
  mkdirSync(deskRoot(stateRoot), { recursive: true });
  appendFileSync(capacityLedgerPath(stateRoot), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
const atomicJson = (path: string, v: unknown) => { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(v)); renameSync(tmp, path); };

export interface ScaleTickReport { readonly at: string; readonly lanes: ScalePlan['lanes']; readonly requested: Array<{ id: string; kind: string; lane: string; slots: number }>; readonly pending: number; readonly budget: { limitSec: number; usedSec: number } }
/** The gate-desk loop agent's main tick (node kind gate-desk.scale): demand → request rows only — never a lease, never a run. */
export function liveScaleTick(stateRoot: string, o: { nowMs?: number; tickBudgetSec?: number } = {}): ScaleTickReport {
  const t0 = Date.now(); const now = o.nowMs ?? t0;
  const kinds = loadJobKinds(); const policy = loadCapacityPolicy();
  const jobs = liveDeskStore(stateRoot).list();
  const rows = readCapRows(capacityLedgerPath(stateRoot));
  const lanes = [...new Set([...kinds.kinds.values()].map((k) => k.lane))];
  const room: Record<string, number> = {};
  for (const lane of lanes) room[lane] = liveRoom(lane, now, stateRoot).reduce((s, h) => s + h.free, 0);
  const statePath = join(deskRoot(stateRoot), 'scale-state.json');
  let state: ScaleState = { lanes: {} };
  try { state = JSON.parse(readFileSync(statePath, 'utf8')) as ScaleState; } catch { /* first tick */ }
  const plan = planScale({ jobs, kinds, policy, room, rows, state, nowMs: now });
  appendCapRows(stateRoot, plan.requests);
  atomicJson(statePath, plan.state);
  const report: ScaleTickReport = { at: new Date(now).toISOString(), lanes: plan.lanes, requested: plan.requests.map((r) => ({ id: r.id, kind: r.kind, lane: r.lane, slots: r.slots })),
    pending: unanswered([...rows, ...plan.requests]).filter((r) => Date.parse(r.expiresAt) > now).length, budget: { limitSec: o.tickBudgetSec ?? 0, usedSec: Math.round((Date.now() - t0) / 100) / 10 } };
  atomicJson(join(deskRoot(stateRoot), 'last-scale.json'), report);
  return report;
}

/** The guardian pulse's answer pass: every unanswered desk request → one response (signed plan · budget · flap cooldown · lease). */
export function liveGuardianCapacity(stateRoot: string, nowMs = Date.now()): CapacityDecision | null {
  const rows = readCapRows(capacityLedgerPath(stateRoot));
  if (!rows.length) return null;
  const policy = loadCapacityPolicy();
  const burst = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const cap = require('../../res-graphs/capacity.js') as typeof import('../../res-graphs/capacity.js');
  const spendKit = require('../../res-graphs/spend.js') as typeof import('../../res-graphs/spend.js');
  const route = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js');
  const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
  const root = burst.resRoot(seatStateRoot());
  const leases = burst.loadLeases(root);
  const lanes = [...new Set([...loadJobKinds().kinds.values()].map((k) => k.lane))];
  const catalog = cap.loadCatalog(root).filter((h) => h.kind === 'cloud' && h.leasable !== false);
  const paidFor = new Map(lanes.map((l) => [l, new Set(route.isRoutePurpose(l) ? route.paidHostsFor(l) : [])]));
  const candidates: LeaseCandidate[] = catalog.map((h) => ({ host: h.host, ratePerHourUsd: h.ratePerHourUsd, lanes: lanes.filter((l) => paidFor.get(l)?.has(h.host)) })).filter((c) => c.lanes.length);
  const ready = burst.loadReady(root);
  const failures = [...leases.filter((l) => l.state === 'failed').map((l) => ({ host: l.host, at: l.stoppedAt ?? l.startedAt ?? l.requestedAt })),
    ...Object.values(ready).filter((r) => r.state === 'failed').map((r) => ({ host: r.host, at: r.verifiedAt }))];
  const budget = spendKit.readResBudget();
  const month = spendKit.monthSpend(leases, new Date(nowMs), budget);
  let planCapSlots: number | null = null;
  try {
    const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const opi = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
    const { active, rows: prow } = op.liveActive(stateRoot, nowMs, { write: false });
    const plan = opi.signedResourcePlan(prow);
    const v = plan?.plans[active.phase]?.['GATE-DESK']?.scale_slots_max;
    planCapSlots = typeof v === 'number' ? v : null;
  } catch { planCapSlots = null; }
  const decision = decideCapacity({ rows, policy, nowMs, candidates, failures, planCapSlots,
    leases: leases.map((l) => ({ id: l.id, host: l.host, state: l.state, at: l.stoppedAt ?? l.startedAt ?? l.requestedAt, endsAt: l.endsAt ?? null })),
    spend: { estKrw: month.estKrw, capKrw: month.capKrw, usdKrw: month.usdKrw } }, {
    requestLease: (host, ttlMin, reason) => burst.requestLease(root, { host, ttlMin, reason, requester: 'GATE-DESK', ratePerHourUsd: catalog.find((h) => h.host === host)?.ratePerHourUsd ?? null }, new Date(nowMs)).id,
    releaseLease: (id) => { burst.markRequesterDone(root, id, new Date(nowMs)); },
    card: (key, detail) => (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).raiseCard(stateRoot, key, 'OP', 'GUARDIAN', detail, new Date(nowMs)),
  });
  // the room row only when it changed (the pulse runs every minute)
  const prev = latestRoom(rows);
  const keep = decision.rows.filter((r) => r.type !== 'room' || JSON.stringify(r.lanes) !== JSON.stringify(prev?.lanes ?? {}));
  appendCapRows(stateRoot, keep);
  return decision;
}
