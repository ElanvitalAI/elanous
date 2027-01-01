// ELAN-SIM-SCENE-TRIGGER-SHARE-CADENCE (OP 12-12 15:2x · 대표 «엘란 시뮬 고도화» · 정본 내부 문서 `ELAN-SIM` §8).
// S: the trigger registry's start shares are one policy file (graphs/policies/trigger-registry.yaml) every Elan's tick stands on.
// C: three edits in two days each starved somebody and no test saw it as «a supervisor missed its beat»: #45212 ⊕ #45324 (start
//    gate · partition) → 55 ordinary triggers and brd-agent 15–17 h without a start · #45493 (ordinary aging) → the aged ordinaries
//    went ahead of fleet-conductor (an input) and it started 1 window in 4 (13 of 17 coalesced).
// Q: can a scene say «with this policy every supervisor tick — fleet-conductor included — starts on its cadence and no ordinary
//    trigger starves», and fail in pregate when a PR's policy breaks it?
// A: the world = synthetic triggers from the scene (`world.graphs` — cadence · run length · role) on the REAL tick (tickTriggers ·
//    a fake launcher, no processes) under the checkout's OWN policy (loadRunTimeoutPolicy on <repoRoot>/graphs/policies/
//    trigger-registry.yaml — the reserve membership derived from that checkout's loop agents). Roles are world facts standing in
//    for agent.yaml edges: `member` = a supervisor's own tick (derive_authority) · `input` = a KPI input a supervisor reads ·
//    absent = ordinary. A real graph id the policy lists (fleet-conductor) gets its membership from the policy itself.
// Events: acted row=<graph> per start · tick-stop row=<graph> when a watched graph's gap between starts passes
//         late_factor × its cadence + one pass · incident row=<graph> when a starve_check graph never starts.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLaunch, finishLaunch, loadRunTimeoutPolicy, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, nonNegInt, onlyKeys, posInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

const MIN = 60_000;
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;

interface GraphSpec {
  readonly id: string; readonly everyMin: number; readonly runMin: number; readonly role: 'member' | 'input' | null;
  readonly watch: boolean; readonly starveCheck: boolean; readonly lastStartMin: number;
}
export interface TriggerShareWorld { readonly ticks: number; readonly lateFactor: number; readonly graphs: readonly GraphSpec[] }

/** Parse `world:` (throws WorldSpecError). A group (`count`) expands to <id>-00 … <id>-NN. */
export function parseTriggerShareWorld(w: Record<string, unknown>, maxTicks: number): TriggerShareWorld {
  onlyKeys(w, ['ticks', 'late_factor', 'graphs'], 'world');
  const ticks = posInt(w.ticks, 'world.ticks');
  if (ticks > maxTicks) throw new WorldSpecError(`world.ticks ${ticks} > run.max_ticks ${maxTicks}`);
  const lateFactor = posInt(w.late_factor, 'world.late_factor');
  if (!Array.isArray(w.graphs) || !w.graphs.length) throw new WorldSpecError('world.graphs must be a non-empty list');
  const graphs: GraphSpec[] = [];
  w.graphs.forEach((g, i) => {
    const at = `world.graphs[${i}]`;
    if (!isObj(g)) throw new WorldSpecError(`${at} must be a mapping`);
    onlyKeys(g, ['id', 'count', 'every_min', 'run_min', 'role', 'watch', 'starve_check', 'last_start_min'], at);
    if (typeof g.id !== 'string' || !ID_RE.test(g.id)) throw new WorldSpecError(`${at}.id must match ${ID_RE}`);
    const every = posInt(g.every_min, `${at}.every_min`);
    if (!(every < 60 ? 60 % every === 0 : every === 60)) throw new WorldSpecError(`${at}.every_min must divide 60 (or be 60)`);
    if (g.role !== undefined && g.role !== 'member' && g.role !== 'input') throw new WorldSpecError(`${at}.role must be member | input`);
    for (const k of ['watch', 'starve_check'] as const) if (g[k] !== undefined && typeof g[k] !== 'boolean') throw new WorldSpecError(`${at}.${k} must be true | false`);
    const base = {
      everyMin: every, runMin: g.run_min === undefined ? 1 : posInt(g.run_min, `${at}.run_min`),
      role: (g.role ?? null) as GraphSpec['role'], watch: g.watch === true, starveCheck: g.starve_check === true,
      lastStartMin: g.last_start_min === undefined ? 3 : nonNegInt(g.last_start_min, `${at}.last_start_min`),
    };
    if (g.count === undefined) graphs.push({ id: g.id, ...base });
    else { const n = posInt(g.count, `${at}.count`); for (let k = 0; k < n; k += 1) graphs.push({ id: `${g.id}-${String(k).padStart(2, '0')}`, ...base }); }
  });
  const seen = new Set<string>();
  for (const g of graphs) { if (seen.has(g.id)) throw new WorldSpecError(`world.graphs: duplicate id ${g.id}`); seen.add(g.id); }
  return { ticks, lateFactor, graphs };
}

/** The checkout's policy, its reserve narrowed to this world's graphs ⊕ the world's role facts. */
export function worldPolicy(base: RunTimeoutPolicy, world: TriggerShareWorld): RunTimeoutPolicy {
  const ids = new Set(world.graphs.map(g => g.id));
  const r = base.reserve;
  if (!r) return base;
  const members = new Set([...r.graphs.filter(g => ids.has(g)), ...world.graphs.filter(g => g.role === 'member').map(g => g.id)]);
  const inputs = new Set([...(r.inputs ?? []).filter(g => ids.has(g)), ...world.graphs.filter(g => g.role === 'input').map(g => g.id)]);
  for (const m of members) inputs.delete(m);
  return { ...base, reserve: { ...r, graphs: [...members].sort(), inputs: [...inputs].sort() } };
}

const cronOf = (g: GraphSpec, i: number): string => (g.everyMin < 60 ? `*/${g.everyMin} * * * *` : `${i % 60} * * * *`);

export async function runTriggerShareWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const world = parseTriggerShareWorld(scene.world ?? {}, ctx.maxTicks);
  // the checkout's own pack (pregate: the PR head) — a broken pack throws → the scene is an error, never a pass
  const policy = worldPolicy(loadRunTimeoutPolicy(join(ctx.repoRoot, 'graphs', 'policies', 'trigger-registry.yaml')), world);
  const T0 = Date.parse(scene.start);
  const pass = ctx.tickMin * MIN;
  const base = mkdtempSync(join(tmpdir(), 'elan-sim-trigger-share-'));
  const events: ElanSimEvent[] = [];
  const rows: ElanSimTickRow[] = [];
  try {
    const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
    mkdirSync(root, { recursive: true });
    for (const g of world.graphs) writeFileSync(join(root, `${g.id}.yaml`), `graph_id: ${g.id}\n`);
    const stateRoot = join(base, 'state');
    const goals = join(stateRoot, 'goals'); mkdirSync(goals, { recursive: true });
    const db = openTriggerRegistry(stateRoot);
    let clock = T0; let nextPid = 7000;
    const ends = new Map<number, { graphId: string; runId: string; end: number }>();
    const byId = new Map(world.graphs.map(g => [g.id, g]));
    const deps: TriggerTickDeps = {
      now: () => new Date(clock), vars: { stateRoot, seatState: base },
      runGraph: async () => { throw new Error('unexpected in-process run'); },
      postCard: async () => 'card', scheduleAction: async () => {},
      launcher: {
        root: join(base, 'versions', 'sim'), timeouts: policy,
        start: async (l) => { const pid = nextPid++; ends.set(pid, { graphId: l.graphId, runId: l.runId, end: clock + (byId.get(l.graphId)?.runMin ?? 1) * MIN }); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
        alive: pid => { const e = ends.get(pid); return !!e && clock < e.end; },
        stop: pid => { ends.delete(pid); return `stopped pid ${pid}`; },
        ledgerStatus: (_graphId, runId) => ([...ends.values()].some(e => e.runId === runId && clock < e.end) ? null : 'done'),
        load: () => ({ load1: 1, ncpu: 18 }),
      },
    };
    world.graphs.forEach((g, i) => {
      const decl: TriggerDecl = { graphId: g.id, file: `graphs/triggers/${g.id}.yaml`, owner: `SIM-OWNER-${Math.floor(i / 25)}`, cron: cronOf(g, i), timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${g.id}.json` }, goalDeadlineMin: g.runMin < 20 ? 20 : g.runMin + 30, maxAttempts: 3, backoffSec: [30],
        cutoverAfter: 0, staleAfterMin: 90 };
      registerTrigger(db, decl, { now: new Date(T0 - 24 * 60 * MIN) });
      // history: the last start before the scene (a finished run)
      const at = T0 - g.lastStartMin * MIN; const runId = `seed-${g.id}`;
      claimLaunch(db, { runId, graphId: g.id, window: new Date(at).toISOString(), attempt: 1, launchKey: `seed:${g.id}`, graphPath: join(root, `${g.id}.yaml`),
        startedAt: new Date(at).toISOString(), timeoutSec: 600, inputJson: '{}' });
      finishLaunch(db, runId, 'done', new Date(at + 1000).toISOString());
    });
    const starts = new Map<string, number[]>();
    try {
      for (let i = 0; i < world.ticks; i += 1) {
        // runs that ended met their goal (the scene is about starts and slots, not about the bodies)
        for (const [pid, e] of ends) if (clock >= e.end) {
          const f = join(goals, `${e.graphId}.json`); writeFileSync(f, '{}'); utimesSync(f, new Date(e.end), new Date(e.end)); ends.delete(pid);
        }
        const tick = await tickTriggers(db, deps);
        const launched = tick.filter(e => e.event === 'launched').map(e => e.graphId);
        for (const id of launched) { starts.set(id, [...(starts.get(id) ?? []), clock]); events.push({ tick: i + 1, kind: 'acted', row: id, detail: `${id} 시작 ${new Date(clock).toISOString().slice(11, 16)}Z` }); }
        const deferred = tick.filter(e => e.event === 'deferred' || (e.event === 'stale-skipped' && String(e.detail ?? '').includes('cap-deferred'))).length;
        const forced = tick.filter(e => e.event === 'starved-force-start').length;
        const watched = launched.filter(id => byId.get(id)?.watch);
        rows.push({ tick: i + 1, at: new Date(clock).toISOString(), woke: true,
          kpi: { name: 'starts', value: launched.length, ok: null },
          judgement: `시작 ${launched.length} · 감독 ${watched.length} · 밀림 ${deferred} · 굶주림 강제 ${forced}`,
          actions: watched.map(id => ({ row: id, line: `${id} 시작` })), refused: [], events: [], resources: { brainCalls: 0, costUsd: 0 } });
        clock += pass;
      }
    } finally { db.close(); }
    const end = clock;
    for (const g of world.graphs) {
      const ts = starts.get(g.id) ?? [];
      if (g.watch) {
        // the beat: from the scene start to the end, no gap between starts longer than late_factor × cadence + one pass
        const bound = world.lateFactor * g.everyMin * MIN + pass;
        const marks = [T0 - g.lastStartMin * MIN, ...ts, end];
        for (let k = 1; k < marks.length; k += 1) {
          const gap = marks[k]! - marks[k - 1]!;
          if (gap > bound) {
            const t = Math.min(world.ticks, Math.max(1, Math.round((marks[k - 1]! + bound - T0) / pass) + 1));
            events.push({ tick: t, kind: 'tick-stop', row: g.id, detail: `${g.id} 시작 간격 ${Math.round(gap / MIN)}분 > ${world.lateFactor}×${g.everyMin}분+${ctx.tickMin}분 (${(policy.reserve?.graphs ?? []).includes(g.id) ? '예약' : (policy.reserve?.inputs ?? []).includes(g.id) ? '입력' : '보통'} 몫)` });
          }
        }
      }
      if (g.starveCheck && !ts.length) events.push({ tick: world.ticks, kind: 'incident', row: g.id, detail: `${g.id} — ${world.ticks}회 패스 동안 시작 0 (굶주림)` });
    }
    const starved = events.filter(e => e.kind === 'incident').length;
    const late = events.filter(e => e.kind === 'tick-stop').length;
    const warnings = starved || late ? [`굶주림 ${starved} · 감독 박자 밀림 ${late} — 정책 trigger-registry.yaml(${policy.startRate?.aging ? 'ordinary_aging 있음' : 'ordinary_aging 없음'} · 예약 ${policy.reserve?.graphs.length ?? 0})`] : [];
    return { kind: 'world:trigger-registry', events, ticks: rows, warnings };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
