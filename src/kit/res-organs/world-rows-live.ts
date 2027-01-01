// kit/res-organs/world-rows-live — the live readers and the door executor for ./world-rows.ts (GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL).
// Every family is read once per pulse; a reader that throws becomes `{ unobservable: why }` (the pure side turns it into an incident).
// The guardian's own ledgers here: host-seen.json (last probe that reached each host) ·
// clamp-watch.json (what a clamp was cut from) · world-actions.jsonl (acts ⊕ outcomes).
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import { spawnSync } from 'node:child_process';
import { killTree } from '../../platform/process-tree.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  dueOutcomes, hypothesesFor, parseWorldRowsPolicy, runDoor, runSuspect,
  type AccountsView, type ActRow, type BodiesView, type ClampView, type DeskAsk, type DeskView, type DoorExec, type HostView, type OutcomeRow, type PipelineView, type Seen, type SpotGraphView, type TickView, type WorldInput, type WorldRowsPolicy,
} from './world-rows.js';

const REPO = resolve(import.meta.dir, '../../..');
export const worldRowsPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'guardian-world-rows.yaml');
export function loadWorldRowsPolicy(path = worldRowsPolicyPath()): WorldRowsPolicy {
  // {hq} = the headquarters root = the parent of the seat-state root (no path literal in the policy)
  const hq = (() => { try { return dirname((require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot()); } catch { return ''; } })();
  const { policy, errors } = parseWorldRowsPolicy(readFileSync(path, 'utf8'), hq ? { hq } : {});
  if (!policy) throw new Error(`guardian-world-rows.yaml: ${errors.join(' · ')}`);
  return policy;
}
const home = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian');
const readJson = <T>(p: string, fallback: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fallback; } catch { return fallback; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, p); };
const guard = <T>(f: () => T): Seen<T> => { try { return f(); } catch (e) { return { unobservable: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; } };

export const hostSeenPath = (stateRoot: string): string => join(home(stateRoot), 'host-seen.json');
export const clampWatchPath = (stateRoot: string): string => join(home(stateRoot), 'clamp-watch.json');
export const worldActionsPath = (stateRoot: string): string => join(home(stateRoot), 'world-actions.jsonl');

/**
 * The only cross-door input to the spot fleet.  Capacity producers append an
 * ask here; the spot graph is the sole consumer that may turn an ask into a
 * VM.  Keeping this as rows (rather than a last-writer-wins JSON file) matters
 * when KPI capacity and fleet-conductor ask in the same minute.
 */
export interface SpotLaunchRequestRow {
  readonly v: 1;
  readonly id: string;
  readonly at: string;
  readonly source: string;
  readonly extra: number;
  readonly why: string;
  readonly until: string;
  readonly minMemGb?: number;
}
export const spotRequestRowsPath = (resRoot: string): string => join(resRoot, 'spot-workers', 'requests.jsonl');
/** Short alias used by doors and tests. */
export const spotRequestPath = spotRequestRowsPath;
const spotAskProjectionPath = (resRoot: string): string => join(resRoot, 'kpi-capacity', 'spot-ask.json');

export function appendSpotLaunchRequest(resRoot: string, row: Omit<SpotLaunchRequestRow, 'v'> & { v?: 1 }): SpotLaunchRequestRow {
  if (!resRoot || !row.id || !row.source || !Number.isSafeInteger(row.extra) || row.extra < 1 || !Number.isFinite(Date.parse(row.at)) || !Number.isFinite(Date.parse(row.until))) {
    throw new Error('spot launch request is invalid');
  }
  const out: SpotLaunchRequestRow = { v: 1, ...row };
  const path = spotRequestRowsPath(resRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(out)}\\n`);
  // Compatibility projection for the existing spot graph reader. It is a
  // demand view only; no other door may call a spot actuator. Always project
  // the coalesced maximum, never whichever producer happened to write last.
  const chosen = coalesceSpotLaunchRequests(readSpotLaunchRequests(resRoot, new Date(out.at)));
  if (chosen) writeJson(spotAskProjectionPath(resRoot), { at: chosen.at, extra: chosen.extra, why: chosen.why, until: chosen.until, source: chosen.source });
  return out;
}

/** Read live rows, ignoring a torn/invalid line.  The graph decides the max ask, never the sum of competing doors. */
export function readSpotLaunchRequests(resRoot: string, now = new Date()): SpotLaunchRequestRow[] {
  const path = spotRequestRowsPath(resRoot);
  if (!existsSync(path)) return [];
  const out: SpotLaunchRequestRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\\n')) {
    try {
      const row = JSON.parse(line) as Partial<SpotLaunchRequestRow>;
      if (row.v !== 1 || typeof row.id !== 'string' || typeof row.at !== 'string' || typeof row.until !== 'string' || typeof row.source !== 'string' || typeof row.why !== 'string' || typeof row.extra !== 'number' || !Number.isSafeInteger(row.extra) || row.extra < 1) continue;
      if (Date.parse(row.until) <= now.getTime() || Date.parse(row.at) > now.getTime()) continue;
      const consumed = new Set(readJson<string[]>(`${path}.consumed`, []));
      if (consumed.has(row.id)) continue;
      out.push(row as SpotLaunchRequestRow);
    } catch { /* one damaged row must not hide other doors' asks */ }
  }
  return out;
}

/** One spot decision for a time window: competing asks are demand evidence, not additive launches. */
export function coalesceSpotLaunchRequests(rows: readonly SpotLaunchRequestRow[]): SpotLaunchRequestRow | null {
  if (!rows.length) return null;
  return [...rows].sort((a, b) => b.extra - a.extra || Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id))[0] ?? null;
}

/** Consume one decision window once; the graph calls this immediately before its launch node. */
export function consumeSpotLaunchRequests(resRoot: string, now = new Date()): SpotLaunchRequestRow | null {
  const rows = readSpotLaunchRequests(resRoot, now);
  const chosen = coalesceSpotLaunchRequests(rows);
  if (!chosen) return null;
  const path = spotRequestRowsPath(resRoot);
  const consumed = new Set(readJson<string[]>(`${path}.consumed`, []));
  // One graph tick is one decision. Consume every live ask in the window, not
  // just the winning row, otherwise the next tick would launch the loser too.
  for (const row of rows) consumed.add(row.id);
  writeJson(`${path}.consumed`, [...consumed]);
  return chosen;
}

/** Stable request identity for a producer's current decision window. */
export function spotLaunchRequestId(source: string, at: string): string {
  return `spot:${source}:${at.slice(0, 16)}`;
}

/** Remember the newest time a probe reached each host (the pulse's own probes). */
export function recordSeen(stateRoot: string, probes: ReadonlyArray<{ host: string; reachable: boolean }>, at: string): Record<string, string> {
  const seen = readJson<Record<string, string>>(hostSeenPath(stateRoot), {});
  for (const p of probes) if (p.reachable) seen[p.host] = at;
  writeJson(hostSeenPath(stateRoot), seen);
  return seen;
}
export interface ClampWatch { readonly stage: string; readonly at: string; readonly inputAgeMin: number | null; readonly queueAt: number | null }
export function recordClampWatch(stateRoot: string, w: ClampWatch): void {
  writeJson(clampWatchPath(stateRoot), [...readJson<ClampWatch[]>(clampWatchPath(stateRoot), []).filter(x => x.stage !== w.stage), w]);
}
/** The stage-slots snapshot's age (min) and a stage's queue depth now — what a clamp is cut from. */
export function stageReading(stateRoot: string, stage: string, nowMs: number): { ageMin: number | null; queue: number | null } {
  const s = readJson<{ at?: string; stages?: Record<string, { queueDepth?: number }> }>(join(home(stateRoot), 'stage-slots.json'), {});
  const t = Date.parse(s.at ?? '');
  const q = s.stages?.[stage]?.queueDepth;
  return { ageMin: Number.isFinite(t) ? (nowMs - t) / 60_000 : null, queue: typeof q === 'number' ? q : null };
}

function readDesk(stateRoot: string): DeskView {
  const { deskRoot } = require('../gate-desk/paths.js') as typeof import('../gate-desk/paths.js');
  const { capacityLedgerPath, readCapRows } = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
  const lastPath = join(deskRoot(stateRoot), 'last-scale.json');
  if (!existsSync(lastPath)) throw new Error(`${lastPath} 없음`);
  const last = JSON.parse(readFileSync(lastPath, 'utf8')) as { at: string; lanes: Array<{ lane: string; queued: number; room: number; running: number }> };
  const rows = readCapRows(capacityLedgerPath(stateRoot));
  const answers = new Map(rows.flatMap(r => (r.type === 'response' ? [[r.requestId, r] as const] : [])));
  const asks: DeskAsk[] = rows.flatMap(r => {
    if (r.type !== 'request' || r.kind !== 'scale-up') return [];
    const a = answers.get(r.id);
    return [{ id: r.id, lane: r.lane, at: r.at, slots: r.slots, decision: a ? a.decision : 'none', granted: a?.grantedSlots ?? 0, why: a?.why ?? 'unanswered' }];
  });
  return { at: last.at, lanes: last.lanes.map(l => ({ lane: l.lane, queued: Number(l.queued) || 0, room: Number(l.room) || 0, running: Number(l.running) || 0 })), asks };
}

function readSpotGraph(resRoot: string | null): SpotGraphView {
  if (!resRoot) throw new Error('RES 원장 경로 없음(이 설치)');
  const p = join(resRoot, 'spot-workers', 'last.json');
  const j = readJson<{ ts?: string } | null>(p, null);
  return { lastAt: j?.ts ?? null, deferred: null };
}

export interface LiveHostInputs { readonly probes: ReadonlyArray<{ host: string; reachable: boolean; load1: number | null; ncpu: number | null }>; readonly leases: ReadonlyArray<{ host: string; state: string; requestedAt: string; stoppedAt?: string }> }
function readHosts(stateRoot: string, i: LiveHostInputs, at: string, record = true): HostView[] {
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  return hostViews(stateRoot, i, at, rf.resourceFacts().hosts, record);
}

export interface SpotOnboardFailure { readonly at: string; readonly line: string }

/** Latest `spot-onboard` failure per host from guardian acts (`ok !== true` with no newer `ok === true`). Pure. */
export function spotOnboardFailuresFromActs(acts: readonly ActRow[]): Map<string, SpotOnboardFailure> {
  const latest = new Map<string, { at: string; ok: boolean; line: string }>();
  for (const a of acts) {
    if (a.action !== 'spot-onboard' || !a.target) continue;
    const at = typeof a.at === 'string' ? a.at : '';
    const prev = latest.get(a.target);
    if (!prev || at >= prev.at) latest.set(a.target, { at, ok: a.ok === true, line: typeof a.line === 'string' ? a.line : '' });
  }
  const out = new Map<string, SpotOnboardFailure>();
  for (const [host, row] of latest) {
    if (!row.ok) out.set(host, { at: row.at, line: row.line || 'spot-onboard failed' });
  }
  return out;
}

/** Read unhealed `spot-onboard` failure receipts from guardian `world-actions.jsonl`. Never throws. */
export function readSpotOnboardFailures(stateRoot: string): Map<string, SpotOnboardFailure> {
  if (!stateRoot || !existsSync(worldActionsPath(stateRoot))) return new Map();
  return spotOnboardFailuresFromActs(readActs(stateRoot, 4000).acts);
}

export function hostViews(stateRoot: string, i: LiveHostInputs, at: string, hosts: readonly (Pick<HostFact, 'host'> & Partial<HostFact>)[], record = true): HostView[] {
  const seen = record ? recordSeen(stateRoot, i.probes, at) : readJson<Record<string, string>>(hostSeenPath(stateRoot), {});
  const probed = new Set(i.probes.map(p => p.host));
  const onboardFailures = readSpotOnboardFailures(stateRoot);
  const { spotOnboardBlock } = require('../onboard-done/index.js') as typeof import('../onboard-done/index.js');
  const leaseOf = new Map<string, { state: string; requestedAt: string; stoppedAt?: string }>();
  for (const l of i.leases) { const o = leaseOf.get(l.host); if (!o || o.requestedAt < l.requestedAt) leaseOf.set(l.host, l); }
  return hosts.map((h): HostView => {
    const tags = h.tags ?? [];
    const why = h.readiness ? spotOnboardBlock(h) : null;
    const actFail = onboardFailures.get(h.host);
    const probe = i.probes.find(p => p.host === h.host);
    const loadAt = h.loadAt ?? null;
    const lastSeenAt = [seen[h.host] ?? null, probe?.reachable ? at : null].filter((x): x is string => !!x).sort().pop() ?? (probed.has(h.host) ? null : loadAt);
    return {
      host: h.host, spot: isSpotFact({ preemptible: h.preemptible, tags }), hq: h.hq === true,
      state: h.state ?? 'active', health: h.registryHealth ?? 'unmeasured', // RCA-1211 R4 c: no reading is never a false «ready» (out of every lane)
      liveHealth: h.health,
      lastSeenAt, probed: probed.has(h.host), reachable: probe?.reachable, leaseState: leaseOf.get(h.host)?.state ?? null, leaseAt: leaseOf.get(h.host)?.stoppedAt ?? leaseOf.get(h.host)?.requestedAt ?? null,
      load1: probe?.load1 ?? h.load1 ?? null, ncpu: probe?.ncpu ?? h.ncpu ?? null,
      onboard: actFail
        ? { at: actFail.at, ok: false, failed: [why ?? actFail.line] }
        : h.readiness ? { at: h.readiness.at, ok: !why, failed: why ? [why] : [] } : null,
    };
  });
}

function readAccounts(stateRoot: string, usage: { ts: number; accounts: ReadonlyArray<{ provider: string; account: string; usedPercent: number | null }> } | null, nowMs: number): AccountsView {
  if (!usage) throw new Error('LLM 사용량 스냅샷 없음(llm-usage 캐시)');
  const { readLeaseRecords, secretLeaseStorePath } = require('../../secret/lease-store.js') as typeof import('../../secret/lease-store.js');
  const leases = readLeaseRecords(secretLeaseStorePath(stateRoot)).filter(l => l.revokedAt === undefined && l.expiresAt > nowMs && l.target.kind === 'host');
  // the newest live lease per host and provider
  const by = new Map<string, (typeof leases)[number]>();
  for (const l of leases) { const k = `${(l.target as { host: string }).host}:${l.provider}`; const o = by.get(k); if (!o || o.issuedAt < l.issuedAt) by.set(k, l); }
  const norm = (p: string): string => (p === 'openai-codex' ? 'codex' : p);
  return {
    usageAt: new Date(usage.ts).toISOString(),
    usage: usage.accounts.map(a => ({ provider: norm(a.provider), account: a.account, usedPct: a.usedPercent })),
    leases: [...by.values()].map(l => ({ host: (l.target as { host: string }).host, provider: l.provider, account: l.account, expiresAt: new Date(l.expiresAt).toISOString() })),
  };
}

function readClampViews(stateRoot: string, hosts: Seen<HostView[]>, hostLoadMax: number, nowMs: number): ClampView[] {
  const { readClamps } = require('./index.js') as typeof import('./index.js');
  const watch = readJson<ClampWatch[]>(clampWatchPath(stateRoot), []);
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const roles = new Map(rf.resourceFacts().hosts.map(h => [h.host, ((h as unknown as { roles?: string[] }).roles ?? [])] as const));
  return readClamps(stateRoot).map((c): ClampView => {
    const w = watch.find(x => x.stage === c.stage && x.at === c.at) ?? watch.find(x => x.stage === c.stage) ?? null;
    const laneHosts = Array.isArray(hosts) ? hosts.filter(h => (roles.get(h.host) ?? []).includes(c.stage)) : null;
    const over = laneHosts ? laneHosts.some(h => h.load1 !== null && !!h.ncpu && h.load1 / h.ncpu > hostLoadMax) : null;
    return { stage: c.stage, cap: c.cap, from: c.from, at: c.at, until: c.until, why: c.why, inputAgeMin: w?.inputAgeMin ?? null, queueAt: w?.queueAt ?? null,
      queueNow: stageReading(stateRoot, c.stage, nowMs).queue, laneOverloaded: laneHosts && laneHosts.length ? over : null };
  });
}

function readPipeline(stateRoot: string): PipelineView {
  const p = join(stateRoot, 'pipeline-check', 'last.json');
  if (!existsSync(p)) throw new Error(`${p} 없음`);
  const j = JSON.parse(readFileSync(p, 'utf8')) as { row?: { at?: string; measures?: Record<string, number | null> } };
  if (!j.row?.at || !j.row.measures) throw new Error('pipeline-check last.json 에 row.at · row.measures 없음');
  return { at: j.row.at, measures: j.row.measures };
}
/** Each declared loop's last successful tick (graph_trigger_fires status done) ⊕ its newest fire's status · error. */
function readTicks(stateRoot: string, graphs: readonly string[]): TickView[] {
  const tr = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
  const db = tr.openTriggerRegistry(stateRoot);
  try {
    return graphs.map((g): TickView => {
      const done = db.query("SELECT max(updated_at) AS at FROM graph_trigger_fires WHERE graph_id = ? AND status = 'done'").get(g) as { at: string | null } | null;
      const last = db.query('SELECT status, error FROM graph_trigger_fires WHERE graph_id = ? ORDER BY updated_at DESC LIMIT 1').get(g) as { status: string; error: string | null } | null;
      return { graph: g, lastDoneAt: done?.at ?? null, lastStatus: last?.status ?? null, lastError: last?.error ?? null };
    });
  } finally { db.close(); }
}
/** The world ledger's body counts per kind (eln world anomalies' fold) ⊕ the newest discovery sweep. */
function readBodies(nowMs: number): BodiesView {
  const rv = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
  const view = rv.readWorldView(undefined, new Date(nowMs));
  const kinds: Record<string, { live: number; zombie: number; unregistered: number; noOwner: number }> = {};
  for (const a of view.actors) {
    const k = (kinds[a.kind] ??= { live: 0, zombie: 0, unregistered: 0, noOwner: 0 });
    if (a.state === 'live') k.live++; else if (a.state === 'zombie') k.zombie++; else if (a.state === 'unregistered') k.unregistered++;
    if (a.registered && a.declaredState !== 'off' && !a.owner) k.noOwner++;
  }
  const sweptAt = view.sweeps.map(x => x.at).sort().pop() ?? null;
  return { sweptAt, kinds };
}

/** LAUNCH-ON-LIVE-SUPPLY: the host views a body receipt is judged on — the guardian's own last probes (host-seen.json) ⊕ the registry ⊕
 *  the RES lease ledger (no new probe here: liveness = what the guardian's pulse last reached). */
export function liveHostViews(stateRoot: string, resRoot: string | null, nowMs: number): HostView[] {
  const leases = resRoot ? readJson<Array<{ host: string; state: string; requestedAt: string; stoppedAt?: string }> | { leases?: Array<{ host: string; state: string; requestedAt: string; stoppedAt?: string }> }>(join(resRoot, 'leases.json'), []) : [];
  const list = Array.isArray(leases) ? leases : leases.leases ?? [];
  return readHosts(stateRoot, { probes: [], leases: list }, new Date(nowMs).toISOString(), false);
}

/** Every required family, once. */
export function liveWorldInput(i: { stateRoot: string; resRoot: string | null; nowMs: number; hostLoadMax: number; registryDrift: number | null; tickGraphs?: readonly string[]; repoGit?: string;
  hosts: LiveHostInputs; usage: { ts: number; accounts: ReadonlyArray<{ provider: string; account: string; usedPercent: number | null }> } | null }): WorldInput {
  const at = new Date(i.nowMs).toISOString();
  const hosts = guard(() => readHosts(i.stateRoot, i.hosts, at));
  return {
    desk: guard(() => readDesk(i.stateRoot)), spotGraph: guard(() => readSpotGraph(i.resRoot)), hosts,
    accounts: guard(() => readAccounts(i.stateRoot, i.usage, i.nowMs)), clamps: guard(() => readClampViews(i.stateRoot, hosts, i.hostLoadMax, i.nowMs)),
    registryDrift: i.registryDrift, nowMs: i.nowMs,
    worktrees: guard(() => { if (!i.repoGit) throw new Error('worktrees.repo_git 없음'); const wt = require('../reap/worktree-reclaim.js') as typeof import('../reap/worktree-reclaim.js'); const ts = wt.listWorktrees(i.repoGit);
      const byRoot: Record<string, number> = {}; for (const t of ts) { const k = t.path.split('/').slice(0, -1).slice(-3).join('/'); byRoot[k] = (byRoot[k] ?? 0) + 1; } return { total: ts.length, byRoot }; }),
    pipeline: guard(() => readPipeline(i.stateRoot)), ticks: guard(() => readTicks(i.stateRoot, i.tickGraphs ?? [])), bodies: guard(() => readBodies(i.nowMs)),
  };
}

/** The door executor: `eln` = this tree's CLI in this universe (spawnElanous — the universe stamp) · `ssh` = ssh BatchMode to the target. */
/** What a door step may still leave behind when its time is over: nothing. An `eln` child that is stuck inside a system call never answers TERM
 *  (12-23: two clean-ups with a limit of 600 s stood for 24 hours), so its whole group is ended outright and the row says so. */
const doorLimits = (timeoutSec: number) => ({ timeout: timeoutSec * 1000, killSignal: 'SIGKILL' as const, ...(process.platform === 'win32' ? {} : { detached: true }) });
function doorEnded(r: { readonly status: number | null; readonly pid?: number; readonly stdout?: unknown; readonly stderr?: unknown; readonly error?: Error }, timeoutSec: number): { status: number | null; out: string } {
  const late = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (late) { try { killTree(r.pid, 'SIGKILL'); } catch { /* the group is already gone */ } }
  return { status: r.status, out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}${late ? `\nno end within ${timeoutSec} s: the step and its children were ended` : r.error ? ` ${r.error.message}` : ''}` };
}
export const liveDoorExec: DoorExec = (argv, o) => {
  const [bin, ...rest] = argv;
  const env = { ...process.env, ELANOUS_ACTOR: 'GUARDIAN' };
  if (bin === 'eln') {
    const se = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
    if (o.detach) {
      const c = se.spawnElanous(rest, { env, detached: true, stdio: 'ignore' });
      c.on('error', () => { /* the act row says pid */ });
      c.unref();
      return { status: c.pid ? 0 : null, out: c.pid ? `pid ${c.pid}` : 'no pid' };
    }
    return doorEnded(se.spawnElanousSync(rest, { env, encoding: 'utf8', ...doorLimits(o.timeoutSec) }), o.timeoutSec);
  }
  if (bin !== 'ssh') return { status: null, out: `door bin ${bin} 은 eln·ssh 만` };
  return doorEnded(spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...rest], { encoding: 'utf8', env, ...doorLimits(o.timeoutSec) }), o.timeoutSec);
};

/** Shared live suspicion door: policy verification and durable evidence use the same execution. */
export function suspectDoor(stateRoot: string, policy: WorldRowsPolicy, vars: Readonly<Record<string, string>>,
  exec: DoorExec = liveDoorExec, at = new Date().toISOString()) {
  const target = vars.target ?? '';
  const spec = hypothesesFor(policy, target);
  if (!spec) {
    const line = `No hypotheses for ${target}`;
    appendAct(stateRoot, { at, action: 'suspect', target, ok: false, line, via: 'auto' });
    return { ok: false, line, failed: ['suspect'] };
  }
  const result = runSuspect(spec.hypotheses, { ...vars, owner: spec.owner,
    graph: target.replace(/^tick:/u, ''), measure: target.replace(/^pipeline:/u, '') },
  policy.forbidArgv, exec, policy.pipeline.verifyTimeoutSec, policy.pipeline.unconfirmed);
  const recorded = appendAct(stateRoot, { at, action: 'suspect', target, ok: result.confirmed.length > 0,
    line: result.line, via: 'auto', hypotheses: result.hypotheses });
  const ok = result.confirmed.length > 0 && recorded.jointOk;
  return { ...result, ok, line: recorded.jointOk ? result.line : `Joint ledger write failed: ${recorded.jointError}`,
    failed: ok ? [] : [recorded.jointOk ? 'unconfirmed' : 'joint-ledger'] };
}

/** COS ⊕ GUARDIAN joint capacity ledger (대표 09:3x «COS 와 수호자 둘이서 전체 파이프라인 용량 결정과 집행»): one summary per act plus hypothesis evidence rows — COS writes
 *  demand · priority rows (role demand) · the guardian its supply · execution rows (role supply) · both read the one file. */
export const capacityJointPath = (stateRoot: string): string => join(stateRoot, 'capacity', 'joint.jsonl');
export interface AppendActResult { readonly jointOk: boolean; readonly jointError?: string }
export function appendAct(stateRoot: string, row: ActRow | (OutcomeRow & { kind: 'outcome' })): AppendActResult {
  mkdirSync(home(stateRoot), { recursive: true });
  let jointOk = false;
  let jointError: string | undefined;
  try {
    mkdirSync(dirname(capacityJointPath(stateRoot)), { recursive: true });
    appendFileSync(capacityJointPath(stateRoot), `${JSON.stringify({ at: row.at, by: 'GUARDIAN', role: 'supply', ...('kind' in row ? { outcome: row.outcome, action: row.action, target: row.target } : { action: row.action, target: row.target, ok: row.ok, line: row.line.slice(0, 160) }) })}\n`);
    if (!('kind' in row) && row.action === 'suspect') {
      for (const hypothesis of row.hypotheses ?? []) {
        appendFileSync(capacityJointPath(stateRoot), `${JSON.stringify({ at: row.at, by: 'GUARDIAN', role: 'supply',
          kind: 'hypothesis', action: row.action, target: row.target, ...hypothesis })}\n`);
      }
    }
    jointOk = true;
  } catch (err) {
    jointError = (err instanceof Error ? err.message : String(err)).slice(0, 200);
  }
  const stored = jointOk ? row : { ...row, ...('kind' in row ? {} : { ok: false }), jointOk: false, jointError };
  appendFileSync(worldActionsPath(stateRoot), `${JSON.stringify(stored)}\n`);
  return jointOk ? { jointOk } : { jointOk, jointError };
}
export function readActs(stateRoot: string, keep = 400): { acts: ActRow[]; judged: Set<string>; outcomes: OutcomeRow[] } {
  let lines: string[] = [];
  try { lines = readFileSync(worldActionsPath(stateRoot), 'utf8').trim().split('\n').slice(-keep); } catch { /* none yet */ }
  const acts: ActRow[] = []; const outcomes: OutcomeRow[] = [];
  for (const l of lines) { try { const j = JSON.parse(l) as ActRow & { kind?: string; actAt?: string }; if (j.kind === 'outcome') outcomes.push(j as unknown as OutcomeRow); else acts.push(j); } catch { /* skip */ } }
  return { acts, judged: new Set(outcomes.map(o => `${o.action}:${o.target}:${o.actAt}`)), outcomes };
}
/** Judge the acts that are due (healed · no-effect · failed) against this pulse's table. */
export function judgeActs(stateRoot: string, stillOffered: (a: string, t: string) => boolean, nowMs: number, afterMin: number, defer?: (a: string, t: string) => boolean): OutcomeRow[] {
  const { acts, judged } = readActs(stateRoot);
  const due = dueOutcomes(acts, judged, stillOffered, nowMs, afterMin, defer);
  for (const o of due) appendAct(stateRoot, { ...o, kind: 'outcome' });
  return due;
}
/** The board shares HEAL's decision; a missing policy is a preview, including on an older host. */
export function diskReclaimDoor(root: string, door: import('./world-rows.js').DoorAction, vars: Readonly<Record<string, string>>,
  forbid: readonly string[], exec: DoorExec = liveDoorExec, room?: import('../../guardian/host-room.js').RoomPolicy | null) {
  const { cleanDecisionByName, loadRoomPolicy } = require('../../guardian/host-room.js') as typeof import('../../guardian/host-room.js');
  if (room === undefined) { try { room = loadRoomPolicy(root); } catch { room = null; } }
  const decision = cleanDecisionByName(room, vars.target ?? '');
  const steps = door.steps.map(step => ({ ...step, argv: step.argv.map(arg => decision.allowed && arg.includes(' hand workspace gc --worktrees')
    ? arg.replace('--worktrees', `--worktrees --last --detach --allowed-by ${decision.value}`) : arg) }));
  let answer = '';
  const result = runDoor({ ...door, steps }, vars, forbid, (argv, opts) => { const r = exec(argv, opts); answer = r.out.trim(); return r; });
  return { ...result, line: `${decision.value} · ${result.line}${!decision.allowed && answer ? ` · ${answer}` : ''}` };
}
export { runDoor };
/** memory → reflex: healed outcomes become lessons (pattern world:<action>) · promote_after of one pattern = one learned.md item ·
 *  the learned actions are read back as reflexes (knowhow text carries «[world:<action>]»). */
export function learnFromOutcomes(stateRoot: string, outcomes: readonly OutcomeRow[], promoteAfter: number, now: Date): string[] {
  if (!outcomes.some(o => o.outcome === 'healed')) return [];
  const { fileAgentMemory, addLesson } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
  const { worldLessonPattern } = require('./world-rows.js') as typeof import('./world-rows.js');
  const mem = fileAgentMemory(stateRoot, 'guardian', 'OP');
  const learned: string[] = [];
  for (const o of outcomes.filter(x => x.outcome === 'healed')) {
    const pattern = worldLessonPattern(o.action);
    addLesson(mem, `[${pattern}] ${o.action} ${o.target} healed (act ${o.actAt} → judged ${o.at})`, pattern, 'GUARDIAN', now);
    const count = mem.lessons().filter(x => x.pattern === pattern).length;
    if (count >= promoteAfter && !mem.knowhow().text.includes(`[${pattern}]`)) {
      mem.addKnowhow({ title: `[${pattern}] ${o.action} healed its row ${count}× — run it as a reflex`, situation: `the world row that offers ${o.action} healed after the act ${count} times`,
        prescription: `run ${o.action} on its row at once (reflex · no brain turn) · the outcome is still judged after outcome_after_min`, kind: 'playbook', measure: 'eln loop guardian pulse --json · .elan.world' }, 'GUARDIAN', now);
      learned.push(o.action);
    }
  }
  return learned;
}
export function learnedReflexes(stateRoot: string): Set<string> {
  try {
    const { fileAgentMemory } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
    const text = fileAgentMemory(stateRoot, 'guardian', 'OP').knowhow().text;
    return new Set([...text.matchAll(/\[world:([a-z-]+)\]/gu)].map(m => m[1]!));
  } catch { return new Set(); }
}

/** Run guardian's worktree-reclaim policy once with listed-before-deleted state. */
export function runPolicyWorktreeReclaim(stateRoot: string, now: Date, o: { apply?: boolean; mergedHeads?: ReadonlySet<string>; githubList?: boolean } = {}) {
  const { loadavg } = require('node:os') as typeof import('node:os');
  const wt = require('../reap/worktree-reclaim.js') as typeof import('../reap/worktree-reclaim.js');
  const { openDeletionList, deletionListPath } = require('../reap/listed-first.js') as typeof import('../reap/listed-first.js');
  const { loadHandWtAgePolicy } = require('../reap/hand-wt-age.js') as typeof import('../reap/hand-wt-age.js');
  const p = loadWorldRowsPolicy().worktrees;
  const list = openDeletionList(deletionListPath(stateRoot), now, loadHandWtAgePolicy().listedForMin);
  const run = wt.reclaimWorktrees({
    repoGit: p.repoGit,
    originMain: p.originMain,
    stateRoot,
    apply: !!o.apply,
    nowMs: now.getTime(),
    list,
    githubList: o.githubList,
    load1: () => loadavg()[0]!,
    ...(o.mergedHeads ? { mergedHeads: o.mergedHeads } : {}),
    policy: {
      minAgeH: p.minAgeH,
      maxPerRun: p.maxPerRun,
      keepPrefixes: p.keepPrefixes,
      countMax: p.countMax,
      ...(p.load1Max === undefined ? {} : { load1Max: p.load1Max }),
      ...(p.maxRunSec === undefined ? {} : { maxRunSec: p.maxRunSec }),
    },
  });
  if (o.apply) list.save();
  return { run, blind: !!o.apply && wt.reclaimBlind(run) };
}
