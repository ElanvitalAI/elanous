// CORE4-COUNCIL-WHOLE-BOARD — the read half of board@1: every source through its existing read door, each wrapped (a source that
// throws is one `ok: false` row → «측정 불가», never a crash and never a silent green). Read only — the one write is the snapshot
// when asked (board.json · board-history.jsonl · per-organ board-card.json). No organ's state is touched.
// Sources: terrain ⊕ pressure (terrain-live) · stage-slots snapshot ⊕ policy (route purposes) · gate-desk last-scale ⊕ capacity.jsonl
// (lease answers) · spot fleet ⊕ decision (RES graph-state) · lane rooms (stage-slots liveLaneHosts ⊕ gate-remote host cap — the
// desk's own room rule) · host@1 (kit/host-source hostList) · world registry (foldWorld · host-registry hostRowOf) · council Rx
// (cos/council/state.json) · loop bodies (liaison-map actors ⊕ agent.yaml identity.address ⊕ last-tick age).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse } from 'yaml';
import { boardCard, core4Council, foldBoard, parseCore4Policy, recheckBoard, type Board, type BoardCard, type BoardInputs, type BodyFact, type Core4Policy, type Core4Tick,
  type DeskLaneFact, type HostLedgerFact, type LaneHostRoom, type LeaseAnswer, type RegistryHostFact, type RxFact, type SourceRead, type SpotFact, type StageSlotFact } from './board.js';
import { buildTerrain, livePressure, loadTerrainInputs, readLiveRows, REPO } from './terrain-live.js';

export const boardDir = (stateRoot: string): string => join(stateRoot, 'cos', 'board');
export const boardCardPath = (stateRoot: string, agentId: string): string => join(stateRoot, 'loop-agents', agentId, 'board-card.json');
export function loadCore4Policy(root = REPO): Core4Policy { return parseCore4Policy(parse(readFileSync(join(root, 'graphs', 'policies', 'core4-council.yaml'), 'utf8'))); }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
function readJson(path: string): unknown { return JSON.parse(readFileSync(path, 'utf8')); }
/** A missing ledger is NOT «no rows» — it throws, so the source reads ok:false (측정 불가 · #47072 r1 m1). */
function tailJsonl(path: string, bytes = 1_048_576): Record<string, unknown>[] {
  if (!existsSync(path)) throw new Error(`missing ${path}`);
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n'); if (len < size) lines.shift();
    return lines.flatMap(l => { try { const v = JSON.parse(l); return v && typeof v === 'object' ? [v as Record<string, unknown>] : []; } catch { return []; } });
  } finally { closeSync(fd); }
}

/** Pure: capacity.jsonl rows → lease answers (the response joined to its request's asker). */
export function leaseAnswers(rows: readonly Record<string, unknown>[]): LeaseAnswer[] {
  const askers = new Map(rows.filter(r => r.type === 'request').map(r => [String(r.id), str(r.by)]));
  return rows.filter(r => r.type === 'response').map(r => ({ at: String(r.at), lane: String(r.lane ?? ''), by: String(r.by ?? ''), requestBy: askers.get(String(r.requestId)) ?? null,
    decision: String(r.decision ?? ''), slots: num(r.grantedSlots) ?? 0, why: String(r.why ?? '') }));
}

/** Pure: the address → loop agent id map from agent.yaml identity blocks (address line, else the id). */
export function loopAddresses(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(dir)) {
    const p = join(dir, name, 'agent.yaml');
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    const block = /^identity:\n((?:[ \t]+.*\n)+)/mu.exec(text)?.[1] ?? '';
    const id = /^\s+id:\s*([\w-]+)/mu.exec(block)?.[1] ?? name;
    const address = /^\s+address:\s*([\w-]+)/mu.exec(block)?.[1] ?? id.toUpperCase();
    out.set(address, id);
  }
  return out;
}

interface Read<T> { value: T | null; src: SourceRead }
function read<T>(id: string, ref: string, fn: () => { value: T; at?: string | null }): Read<T> {
  try { const r = fn(); return { value: r.value, src: { id, ok: true, at: r.at ?? null, ref } }; }
  catch (e) { return { value: null, src: { id, ok: false, at: null, ref, error: String(e instanceof Error ? e.message : e).slice(0, 160) } }; }
}

export interface LiveBoardOpts { stateRoot: string; seatState: string; now: Date; policy?: Core4Policy; supplier?: string }

export async function liveBoardInputs(o: LiveBoardOpts): Promise<BoardInputs> {
  const policy = o.policy ?? loadCore4Policy();
  const nowMs = o.now.getTime();
  const sources: SourceRead[] = [];
  const take = <T>(r: Read<T>): T | null => { sources.push(r.src); return r.value; };

  // terrain ⊕ pressure (the council's own shape)
  const live = readLiveRows(o.stateRoot);
  const tp = take(read('terrain', 'eln fed terrain', () => {
    const inp = loadTerrainInputs(REPO, live);
    const terrain = buildTerrain(inp, o.now);
    return { value: { terrain, inp }, at: o.now.toISOString() };
  }));
  let pressure = null;
  if (tp) {
    const { liveActive, standingTargets } = await import('../kit/op-phase/live.js');
    let phase: number | null = null;
    try { const { active } = liveActive(o.stateRoot, nowMs, { write: false }); phase = active.desiredId && !active.toExpire ? active.targets.landsPerHour : null; } catch { phase = null; }
    pressure = take(read('pressure', 'stage-meter/observations.jsonl', () => {
      const p = livePressure(tp.terrain, tp.inp, live, { phase, standing: standingTargets().landsPerHour }, o.now);
      if (!p) throw new Error('stage-meter observation missing');
      return { value: p, at: str(live.doctor?.at) };
    }));
  }

  // stage-slots snapshot ⊕ the route purpose of each stage's remote lane (policy)
  const stageSlots = take(read<StageSlotFact[]>('stage-slots', 'loop-agents/guardian/stage-slots.json', () => {
    const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
    const pol = sl.liveStageSlotsPolicy();
    const snap = readJson(sl.stageSlotsSnapshotPath(o.stateRoot)) as { at?: string; stages?: Record<string, Record<string, unknown>> };
    const rows = Object.entries(snap.stages ?? {}).filter(([, v]) => typeof v.cap === 'number').map(([stage, v]) => {
      const lane = v.lane as { open?: { host: string }[] } | undefined;
      const purpose = (pol.stages as Record<string, { remoteLane?: { routePurpose?: string } | null } | null>)[stage]?.remoteLane?.routePurpose ?? null;
      return { stage, purpose, cap: v.cap as number, room: num(v.room), blocked: str(v.blocked), queue: num(v.queueDepth), laneHosts: (lane?.open ?? []).map(h => h.host) };
    });
    return { value: rows, at: str(snap.at) };
  }));

  // gate desk: the last scale reading (per lane) ⊕ lease answers from the capacity ledger
  const desk = take(read<DeskLaneFact[]>('gate-desk', 'gate-desk/last-scale.json', () => {
    const d = readJson(join(o.stateRoot, 'gate-desk', 'last-scale.json')) as { at?: string; lanes?: Record<string, unknown>[] };
    return { value: (d.lanes ?? []).filter(l => !l.jobKind).map(l => ({ lane: String(l.lane), queued: num(l.queued) ?? 0, running: num(l.running) ?? 0, room: num(l.room) ?? 0, needSlots: num(l.needSlots) ?? 0, action: String(l.action ?? '') })), at: str(d.at) };
  }));
  const leases = take(read<LeaseAnswer[]>('leases', 'gate-desk/capacity.jsonl', () => ({ value: leaseAnswers(tailJsonl(join(o.stateRoot, 'gate-desk', 'capacity.jsonl'))) })));

  // spot fleet ⊕ decision
  const spot = take(read<SpotFact>('spot', 'RES/graph-state/spot-workers/{fleet,decision}.json', () => {
    const dir = join(o.seatState, 'RES', 'graph-state', 'spot-workers');
    const fleet = readJson(join(dir, 'fleet.json')) as { workers?: { host: string; state: string }[] };
    const dec = existsSync(join(dir, 'decision.json')) ? readJson(join(dir, 'decision.json')) as Record<string, unknown> : null;
    return { value: { workers: (fleet.workers ?? []).map(w => ({ host: w.host, state: w.state })),
      decision: dec ? { at: String(dec.ts ?? ''), choice: String(dec.choice ?? ''), why: String(dec.why ?? (dec.rule as { why?: string } | undefined)?.why ?? ''), decidedBy: String(dec.decidedBy ?? '') } : null }, at: str(dec?.ts) };
  }));

  // lane rooms by the desk's own rule: measured room (hostRoom · capacity basis) vs the per-host gate slot cap
  const lanes = [...new Set((desk ?? []).map(d => d.lane).filter(l => (stageSlots ?? []).some(s => s.purpose === l)))];
  const laneRooms = take(read<LaneHostRoom[]>('lane-rooms', 'stage-slots liveLaneHosts ⊕ deskHostSlots', () => {
    const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
    const ss = require('../kit/stage-slots/index.js') as typeof import('../kit/stage-slots/index.js');
    const g = require('../guardian-agent/def.js') as typeof import('../guardian-agent/def.js');
    const gr = require('../self-implement/gate-remote.js') as typeof import('../self-implement/gate-remote.js');
    const { getUserConfig } = require('../user-config/reader.js') as typeof import('../user-config/reader.js');
    const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
    const headroom = g.gp('scale_headroom'); const overloadLine = g.gp('host_load_per_cpu_max');
    const { deskHostSlots } = require('../kit/gate-desk/host-slots.js') as typeof import('../kit/gate-desk/host-slots.js');
    const { capOf } = deskHostSlots(settings, nowMs);
    const out: LaneHostRoom[] = [];
    for (const purpose of lanes) for (const h of sl.liveLaneHosts(purpose, nowMs)) {
      const measured = ss.hostRoom(h, { slotsPerHost: null, headroom, roomBasis: 'capacity', overloadLine });
      const slotCap = capOf(h.host);
      out.push({ purpose, host: h.host, measured, slotCap, free: Math.min(measured, slotCap) });
    }
    return { value: out };
  }));

  // host@1 (the one read door) ⊕ the world registry (folded actors)
  const hostLoads: { id: string; at: string | null }[] = [];
  const hostLedger = take(read<HostLedgerFact[]>('host@1', 'eln host list --all', () => {
    const hs = require('../kit/host-source/index.js') as typeof import('../kit/host-source/index.js');
    const all = hs.hostList({ all: true });
    hostLoads.push(...all.map(h => ({ id: h.id, at: h.updatedAt })));
    return { value: all.map(h => ({ id: h.id, lifecycle: h.lifecycle, health: h.health, registryHealth: h.registryHealth, state: h.state, serving: h.serving, roles: [...h.roles] })) };
  }));
  const registry = take(read<RegistryHostFact[]>('world-registry', 'eln world host ls', () => {
    const rl = require('../resource-ledger/resource-ledger.js') as typeof import('../resource-ledger/resource-ledger.js');
    const wr = require('../resource-ledger/world-registry.js') as typeof import('../resource-ledger/world-registry.js');
    const hr = require('../resource-ledger/host-registry.js') as typeof import('../resource-ledger/host-registry.js');
    const actors = wr.foldWorld(rl.readResourceLedgerShared(rl.resourceLedgerPath()), o.now).actors;
    const hosts = [...new Set(actors.filter(a => a.kind === 'host' || a.kind === 'vm').map(a => a.host ?? a.id.replace(/^(host|vm):/u, '')))];
    // a fresh load report (host@1 updatedAt · the guardian's load probe) beside a «down» row = reach lost, not the host (12-17 ssh-only outage)
    const loadAt = new Map(hostLoads.map(h => [h.id, h.at] as const));
    const fresh = (h: string) => { const t = Date.parse(loadAt.get(h) ?? ''); return Number.isFinite(t) && nowMs - t <= policy.bodyMaxAgeMin * 60_000; };
    return { value: hosts.flatMap(h => { const r = hr.hostRowOf(actors, h); return r ? [{ id: h, state: r.state, health: r.health, registered: r.registered, loadFresh: fresh(h) }] : []; }) };
  }));

  // the council's open Rx
  const rx = take(read<RxFact[]>('council-rx', 'cos/council/state.json', () => {
    const p = join(o.stateRoot, 'cos', 'council', 'state.json');
    if (!existsSync(p)) throw new Error('missing cos/council/state.json (the council never met here)');
    const s = readJson(p) as { rx?: Record<string, unknown>[] };
    return { value: (s.rx ?? []).map(r => ({ id: String(r.id), stage: String(r.stage), owner: String(r.owner), holder: String(r.holder ?? r.owner), due: String(r.due), status: String(r.status), from: 'COS-council' })) };
  }));

  // bodies: liaison-map actors · a loop actor is alive when its agent's last tick is fresh
  const bodies = take(read<BodyFact[]>('bodies', 'graphs/policies/liaison-map.yaml ⊕ loop-agents/*/last-tick.json', () => {
    const map = parse(readFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { actors: Record<string, { kind?: string; deputy?: string; up?: string | null }> };
    const addr = loopAddresses(join(REPO, 'graphs', 'loop-agents'));
    return { value: Object.entries(map.actors).map(([actor, a]) => {
      const agent = addr.get(actor);
      let last: string | null = null; let alive: boolean | null = null;
      if (a.kind === 'loop') {
        const p = agent ? join(o.stateRoot, 'loop-agents', agent, 'last-tick.json') : null;
        if (p && existsSync(p)) { const m = statSync(p).mtimeMs; last = new Date(m).toISOString(); alive = nowMs - m <= policy.bodyMaxAgeMin * 60_000; } else alive = false;
      }
      return { actor, kind: a.kind ?? 'unknown', alive, lastTickAt: last, deputy: a.deputy ?? null, up: a.up ?? null };
    }) };
  }));   // null when unreadable → owners unknown (never «no body»)

  const metrics = (live.doctor?.metrics ?? {}) as Record<string, unknown>;
  return { at: o.now.toISOString(), windowMin: policy.windowMin, supplier: o.supplier ?? 'GUARDIAN', sources, terrain: tp?.terrain ?? null, pressure,
    stageSlots, desk, leases, spot, laneRooms, hostLedger, registry, rx, bodies,
    kpi: { landsPerHour: num(metrics.lands_per_hour), greensPerHour: num(metrics.green_receipts_per_hour) } };
}

/** Read the whole board; when it names judgement contradictions, read it whole AGAIN before anyone judges (판 전체 재확인). */
export async function readBoardChecked(o: LiveBoardOpts): Promise<{ board: Board; confirmed: string[]; transient: string[]; rechecked: boolean; tick: Core4Tick; policy: Core4Policy }> {
  const policy = o.policy ?? loadCore4Policy();
  const first = foldBoard(await liveBoardInputs({ ...o, policy }));
  const again = recheckBoard(first, first.contradictions.length ? foldBoard(await liveBoardInputs({ ...o, policy, now: new Date() })) : first);
  const tick = core4Council(again.board, policy, again.rechecked ? again.confirmed : []);
  return { ...again, tick, policy };
}

const atomic = (path: string, doc: unknown) => { writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(doc, null, 1)); renameSync(`${path}.${process.pid}.tmp`, path); };

/** Keep the snapshot (board.json · one history row) and the four organs' cards (loop-agents/<agent>/board-card.json). */
export function writeBoard(stateRoot: string, r: { board: Board; tick: Core4Tick; confirmed: string[]; transient: string[] }, organs: Readonly<Record<string, string>>): { path: string; cards: string[] } {
  const dir = boardDir(stateRoot); mkdirSync(dir, { recursive: true });
  const path = join(dir, 'board.json');
  atomic(path, { ...r.board, recheck: { confirmed: r.confirmed, transient: r.transient }, core4: r.tick });
  appendFileSync(join(dir, 'board-history.jsonl'), `${JSON.stringify({ at: r.board.at, id: r.board.id, line: r.board.line, confirmed: r.confirmed.length, transient: r.transient.length, first: r.tick.first })}\n`);
  const cards: string[] = [];
  for (const [organ, agent] of Object.entries(organs)) {
    const p = boardCardPath(stateRoot, agent); mkdirSync(join(stateRoot, 'loop-agents', agent), { recursive: true });
    atomic(p, boardCard(r.board, r.tick, organ)); cards.push(p);
  }
  return { path, cards };
}

/** The core four's loop agent ids (address → agent) · OP has no loop body: its card sits under cos/board/op. */
export function core4Agents(policy: Core4Policy): Record<string, string> {
  const addr = loopAddresses(join(REPO, 'graphs', 'loop-agents'));
  return Object.fromEntries(Object.keys(policy.members).map(m => [m, addr.get(m) ?? `../cos/board/${m.toLowerCase()}`]));
}

export function readBoardCard(stateRoot: string, agentId: string): BoardCard | null {
  try { return readJson(boardCardPath(stateRoot, agentId)) as BoardCard; } catch { return null; }
}

/** Single flight per window (#47072 r1 should ① · r1c): one lock file per time bucket (⌊now / holdMs⌋), taken by an exclusive
 *  create — only one caller can create a bucket's file, nobody ever moves or replaces a live one, so two organs never both spawn
 *  the whole read in one window. Files of older buckets are removed (best effort · they can no longer be contended). */
export function takeRefreshStamp(path: string, by: string, nowMs: number, holdMs: number): boolean {
  const bucket = Math.floor(nowMs / holdMs);
  const dir = dirname(path); const base = basename(path);
  try { for (const f of readdirSync(dir)) { const m = new RegExp(`^${base.replace(/[.]/gu, '\\.')}\\.(\\d+)$`, 'u').exec(f); if (m && Number(m[1]) < bucket) rmSync(join(dir, f), { force: true }); } } catch { /* best effort */ }
  try { writeFileSync(`${path}.${bucket}`, JSON.stringify({ at: new Date(nowMs).toISOString(), by }), { flag: 'wx' }); return true; } catch { return false; }
}

/** The `board.read` node (any loop agent of the core four): the organ's board card as its judgement input · a stale card starts ONE
 *  detached whole read (`eln fed board --write` · single flight by a refresh stamp) and never blocks the tick — the organ judges on the
 *  last confirmed card, and a judgement it writes cites card.board. Fail-open. */
export function liveBoardRead(stateRoot: string, agentId: string, nowMs = Date.now(), policy = loadCore4Policy(),
  spawn: () => void = () => {
    const { spawnElanousBun } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
    const p = spawnElanousBun(['fed', 'board', '--write'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' } as never);
    p.unref();
  }): { card: BoardCard | null; fresh: boolean; refreshing: boolean; line: string } {
  const card = readBoardCard(stateRoot, agentId);
  const fresh = !!card && nowMs - Date.parse(card.at) <= policy.cardMaxAgeMin * 60_000;
  let refreshing = false;
  if (!fresh) {
    const dir = boardDir(stateRoot); mkdirSync(dir, { recursive: true });
    // single flight (#47072 r1 should ①): the stamp is taken by an exclusive create · a stale stamp is moved aside by rename (only one
    // racer's rename succeeds) and the create retried once — two organs never both spawn the whole read
    if (takeRefreshStamp(join(dir, 'refresh.lock'), agentId, nowMs, policy.cardMaxAgeMin * 60_000 / 3)) {
      try { spawn(); refreshing = true; } catch { refreshing = false; }
    }
  }
  return { card, fresh, refreshing, line: `board.read ${agentId}: ${card ? card.line : '카드 없음'}${fresh ? '' : ' · 낡음'}${refreshing ? ' · 전체 판 다시 읽기 시작' : ''}` };
}
