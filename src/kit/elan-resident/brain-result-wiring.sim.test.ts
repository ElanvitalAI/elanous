// ELAN-BRAIN-RESULT-WIRING (crown 12-17 03:0x «TC 슈퍼 엘란 완성체 1순위») — the brain's pick reaches a listed body's walk through ONE
// shared consumer (no judge-butler-only branch). Scene on the shipped TC agent.yaml ⊕ the shipped tc organ ⊕ a temp release ledger:
//   KPI-BREACH → BRAIN → RX   T0 a new head is prescribed (acted) · +35 the same head (dedupe · acted 0) → self-check breach → apex
//                             pick `prescribe-front-red self` · +45 the door leases the pick, the organ node re-issues the front red
//                             (a fresh Rx row keyed by the pick stamp) and the pick's outcome = ok · the lease is settled
//   CRASH-RETRY               the walk dies after the lease → the next tick re-runs the same pick · no second row · then settled
//   JUDGE-PICK                judge-butler's yellow-green-sign pick reaches its tick node through the same door (no second take)
//   NO-REPORT                 a node that reports no `acted` is never an act (r1 m2)
//   NO-NODE                   a pick of an action with no body node is a not-run result with its reason (never dropped)
//   GRAPH-ORGAN               a graph organ's pick is left to its graph (not judged here)
//   PER-NODE                  each node sees only the picks bound to it (actions[].node)
//   JUDGE-NODE                judge-butler's yellow-green-sign is bound to its tick node (the old cli-only branch is this rule)
// No shadow mode — the walk, the organ tick and the Rx ledger are the live code; only the LLM and the mail port are stubs.
// Expected values are independent literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../loop-agent/v3/listed-tick.js';
import { budget } from '../tick-clock/index.js';
import { prescriptionsPath } from '../elan-organ/coordinator-observe.js';
import { loadOrgans } from '../elan-organ/spec.js';
import { runListedElan, walkPickResults } from './declared.js';
import type { ElanOrganDeps } from './index.js';
import { leasePulseElanPicks, pulseElanPicksPath, pulseElanStatePath } from './pulse.js';

const T0 = new Date('2026-12-17T00:00:00.000Z');
const MIN = 60_000; // source: 내부 문서 `TC-SUPER-ELAN` — one minute in ms (the test clock unit)
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const AGENT = 'tc-super-agent';
const compiled = () => {
  const c = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents', AGENT), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled;
  if (!c) throw new Error('tc-super-agent agent.yaml does not compile');
  return c;
};

/** one TC yellow cell waiting two days on an uncut board → oldest_cell_wait_min breach (target 1440) */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'brain-wiring-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.run(`INSERT INTO features VALUES ('TC-OLD', 'TC-OLD', 'TC', NULL, '2026-12-15T00:00:00.000Z')`);
  db.run(`INSERT INTO assignments VALUES ('TC-OLD', '0.4.18', 'yellow', NULL, '2026-12-15T00:00:00.000Z', 'sim', 'P0')`);
  db.close();
  return root;
}

const brainCalls: string[] = [];
const deps = (pick: { action: string; target: string } | null): ElanOrganDeps => ({
  agentId: AGENT, existence: 'TC 슈퍼 엘란', build: () => null,
  brain: () => ({ async complete(_s: string, user: string) {
    brainCalls.push(user);
    return { model: 'stub-apex', text: JSON.stringify({ picks: pick ? [{ ...pick, why: '같은 앞 빨강이 35분째 — 다시 처방' }] : [], missing: [] }) };
  } }),
  contract: { write: () => undefined, missing: () => undefined },
});

/** one tick through the REAL listed entry (runListedTick = what cli.ts calls) · stub runners for the non-organ nodes · stub brain */
async function tick(root: string, now: Date, pick: { action: string; target: string } | null, o: { crashAfterLease?: boolean } = {}) {
  // Keep the unrelated sub-coordinator healthy in this isolated TC-breach world.
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const c = compiled();
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])) });
  const seen: Record<string, string[]> = {};
  const spy = (id: string, inner?: KindRunner): KindRunner => async a => {
    seen[id] = (a.picks ?? []).map(p => `${p.action}:${p.target}`);
    if (o.crashAfterLease && id === 'organ') throw new Error('killed mid-walk');
    return inner ? inner(a) : { summary: {}, text: `${id} stub` };
  };
  const runners: Record<string, KindRunner> = {
    'elan-organ.observe': spy('organ', organ), 'loop-scale-out.dispatch': spy('dispatch'), 'risk-report.respond': spy('risk-respond'),
  };
  const run = () => runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled: c, level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps(pick) });
  if (o.crashAfterLease) {
    // the process dies inside the walk: simulate by leasing and throwing before settle (the walk's own throw is a node error,
    // so crash = we never reach runListedTick's settle — lease directly, then stop)
    leasePulseElanPicks(root, AGENT, now.getTime(), 60);
    return { seen, crashed: true as const };
  }
  const r = await run();
  return { ...r, seen, crashed: false as const };
}
const picksFile = (root: string) => JSON.parse(readFileSync(pulseElanPicksPath(root, AGENT), 'utf8')) as { at: string; picks: unknown[]; leases?: number };

const rxIds = (root: string): string[] => (existsSync(prescriptionsPath(root, 'tc'))
  ? readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').filter(Boolean).map(l => (JSON.parse(l) as { id: string }).id) : []);

describe('ELAN-BRAIN-RESULT-WIRING', () => {
  test('SHIPPED: TC brain is on (apex) and its two actions name their body nodes', () => {
    const c = compiled();
    expect(c.elan?.brain?.model).toBe('apex');
    expect(c.actions.map(a => [a.id, a.node ?? null])).toEqual([['prescribe-front-red', 'organ'], ['scale-dispatch', null]]);
    const jb = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/judge-butler'), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled!;
    expect(jb.actions.find(a => a.id === 'yellow-green-sign')?.node).toBe('tick');
  });

  test('KPI-BREACH → BRAIN → RX: the apex pick is consumed by the organ node and re-issues the front red', async () => {
    brainCalls.length = 0;
    const root = world();
    const PICK = { action: 'prescribe-front-red', target: 'self' };
    // T0 — a new head: prescribed · acted · no brain turn
    const t0 = await tick(root, T0, PICK);
    if (t0.crashed) throw new Error('unreachable');
    expect(t0.walked.runs.find(r => r.node === 'organ')?.acted).toBe(true);
    expect(brainCalls.length).toBe(0);
    // Since #49723 backlog admission names an old cell without a body as well: that row stands beside the front red from the first tick on.
    const unbound = 'tc:slot-unbound:TC-OLD@0.4.18';
    expect(rxIds(root)).toEqual([unbound, 'tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z']);
    // +35 — the same head (dedupe): acted 0 past self_check.after_min 30 → one apex turn → one stored pick
    const t1 = await tick(root, at(35), PICK);
    if (t1.crashed) throw new Error('unreachable');
    expect(t1.walked.runs.find(r => r.node === 'organ')?.acted).toBe(false);
    expect(brainCalls.length).toBe(1);
    expect(t1.picks).toEqual(['prescribe-front-red self']);
    expect(picksFile(root).picks.length).toBe(1);
    // +45 — leased once; only the organ node sees it; the re-issue row (pick stamp 00:35) is written; the lease is settled
    const t2 = await tick(root, at(45), null);
    if (t2.crashed) throw new Error('unreachable');
    expect(t2.seen).toEqual({ organ: ['prescribe-front-red:self'], dispatch: [], 'risk-respond': [] });
    expect(rxIds(root)).toEqual([unbound, 'tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z', 'tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z#brain@2026-12-17T00:35:00.000Z']);
    expect(t2.walked.runs.find(r => r.node === 'organ')?.acted).toBe(true);
    expect(t2.walked.runs.find(r => r.node === 'organ')?.picked?.['prescribe-front-red:self']?.ok).toBe(true);
    expect(picksFile(root).picks).toEqual([]);
  });

  test('listed tick records the refusal when a queued action is no longer declared', async () => {
    const root = world();
    await tick(root, T0, null);
    // Simulate a pick left by the previous definition before the action was removed.
    const statePath = pulseElanStatePath(root, AGENT);
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    state.marks['elan:last-picks'] = JSON.stringify({ at: T0.toISOString(), demand: null, kpi: null, picks: ['outside:self'] });
    writeFileSync(statePath, JSON.stringify(state));
    writeFileSync(pulseElanPicksPath(root, AGENT), JSON.stringify({
      at: T0.toISOString(), picks: [{ action: 'outside', target: 'self', why: 'previous definition' }],
    }));

    const result = await tick(root, at(5), null);
    if (result.crashed) throw new Error('unreachable');
    expect(result.seen).toEqual({ organ: [], dispatch: [], 'risk-respond': [] });
    const { marks } = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(JSON.parse(marks['elan:outcomes'])).toEqual([{
      at: '2026-12-17T00:05:00.000Z', key: 'outside:self', result: 'blocked',
      reason: 'outside 은 몸 노드가 없다(actions[].node) — 실행 안 됨',
    }]);
    expect(picksFile(root).picks).toEqual([]);
  });

  test('CRASH-RETRY: a walk killed after the lease re-runs the same pick next tick — one row, then settled', async () => {
    brainCalls.length = 0;
    const root = world();
    const PICK = { action: 'prescribe-front-red', target: 'self' };
    await tick(root, T0, PICK); await tick(root, at(35), PICK);
    expect(picksFile(root).picks.length).toBe(1);
    await tick(root, at(45), null, { crashAfterLease: true });
    expect([picksFile(root).picks.length, picksFile(root).leases]).toEqual([1, 1]);   // still on disk (in flight)
    const t3 = await tick(root, at(55), null);
    if (t3.crashed) throw new Error('unreachable');
    expect(t3.seen.organ).toEqual(['prescribe-front-red:self']);
    expect(rxIds(root).filter(x => x.includes('#brain@'))).toEqual(['tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z#brain@2026-12-17T00:35:00.000Z']);
    expect(picksFile(root).picks).toEqual([]);
    // a retried walk on the same stamp writes no second row: the pick is done (picked ok), but no new act this tick
    expect(t3.walked.runs.find(r => r.node === 'organ')?.picked?.['prescribe-front-red:self']?.ok).toBe(true);
  });

  test('UNRECORDED (r1d should ①): an organ pass that fails keeps the lease — the stamped pick re-runs and is recorded next tick', async () => {
    brainCalls.length = 0;
    const root = world();
    const PICK = { action: 'prescribe-front-red', target: 'self' };
    await tick(root, T0, PICK); await tick(root, at(35), PICK);
    const c = compiled();
    const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])) });
    const stub: KindRunner = async () => ({ summary: {}, text: 'stub' });
    await runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled: c, level: 'live', wall: budget('none', {}),
      startedMs: at(45).getTime(), nowMs: at(45).getTime(), now: () => at(45), supervisor: 'OP',
      runners: { 'elan-organ.observe': organ, 'loop-scale-out.dispatch': stub, 'risk-report.respond': stub },
      deps: async () => { throw new Error('organ pass down'); } });
    expect([picksFile(root).picks.length, picksFile(root).leases]).toEqual([1, 1]);
    const t3 = await tick(root, at(55), null);
    if (t3.crashed) throw new Error('unreachable');
    expect(t3.walked.runs.find(r => r.node === 'organ')?.picked?.['prescribe-front-red:self']).toEqual({ ok: true, line: 'already re-issued for this pick (retried walk) · tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z#brain@2026-12-17T00:35:00.000Z' });
    expect(t3.walked.runs.find(r => r.node === 'organ')?.acted).toBe(false);
    expect(picksFile(root).picks).toEqual([]);
  });

  test('LEASE LIMIT: a pick leased twice without a settled walk is dropped with a reason', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-lease-')); roots.push(root);
    mkdirSync(join(root, 'loop-agents', AGENT), { recursive: true });
    writeFileSync(pulseElanPicksPath(root, AGENT), JSON.stringify({ at: T0.toISOString(), picks: [{ action: 'prescribe-front-red', target: 'self', why: 'x' }] }));
    expect(leasePulseElanPicks(root, AGENT, at(1).getTime(), 60).picks.length).toBe(1);
    expect(leasePulseElanPicks(root, AGENT, at(2).getTime(), 60).picks.length).toBe(1);
    expect(leasePulseElanPicks(root, AGENT, at(3).getTime(), 60).picks).toEqual([]);
    expect((JSON.parse(readFileSync(pulseElanPicksPath(root, AGENT), 'utf8')) as { dropped?: string }).dropped).toBe('2 leases without a settled walk');
  });

  test('JUDGE-PICK: judge-butler yellow-green-sign pick reaches its tick node through the shared walk (taken once)', async () => {
    const jb = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/judge-butler'), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled!;
    const root = mkdtempSync(join(tmpdir(), 'brain-judge-')); roots.push(root);
    mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
    writeFileSync(pulseElanPicksPath(root, 'judge-butler'), JSON.stringify({ at: T0.toISOString(), picks: [{ action: 'yellow-green-sign', target: 'self', why: 'sign now' }] }));
    const seen: Record<string, string[]> = {};
    const runners: Record<string, KindRunner> = Object.fromEntries(jb.body.nodes.map(n => [n.kind, async (a: Parameters<KindRunner>[0]) => {
      seen[n.node_id] = (a.picks ?? []).map(p => `${p.action}:${p.target}`);
      return { summary: {}, text: n.node_id, ...(n.node_id === 'tick' ? { acted: true } : {}) };
    }]));
    const r = await runListedTick({ agentId: 'judge-butler', stateRoot: root, home: join(root, 'loop-agents', 'judge-butler'), compiled: jb, level: 'live',
      wall: budget('none', {}), startedMs: at(5).getTime(), nowMs: at(5).getTime(), now: () => at(5), runners, supervisor: 'OP',
      deps: async () => ({ agentId: 'judge-butler', existence: 'x', build: () => null, brain: () => null, contract: { write: () => undefined, missing: () => undefined } }) });
    expect(seen.tick).toEqual(['yellow-green-sign:self']);
    expect(Object.entries(seen).filter(([k, v]) => k !== 'tick' && v.length)).toEqual([]);
    expect(r.walked.runs.find(x => x.node === 'tick')?.acted).toBe(true);
  });

  test('NO-REPORT: a node that ran OK but reported no acted is never an act', () => {
    const r = walkPickResults({ picks: [], actions: [{ id: 'scale-dispatch', node: 'dispatch' }],
      ran: [{ node: 'dispatch', outcome: 'ok', text: 'leased 0' }], at: T0.toISOString() });
    expect(r).toEqual({ acted: {}, pickResults: {} });
  });

  test('ROUTINE ≠ PICK (r1c): a routine dispatch that leased capsules is an act, but never the brain pick\'s result', () => {
    const r = walkPickResults({ picks: [{ action: 'scale-dispatch', target: 'self' }], actions: [{ id: 'scale-dispatch', node: 'dispatch' }],
      ran: [{ node: 'dispatch', outcome: 'ok', acted: true, text: 'leased 2' }], at: T0.toISOString() });
    expect(r).toEqual({ acted: { 'scale-dispatch:self': T0.toISOString() },
      pickResults: { 'scale-dispatch:self': { ok: false, line: 'dispatch 가 고름을 다루지 않음(picked 보고 없음) — 평소 실행은 고름 결과 아님' } } });
  });

  test('LINT (r1d): an action bound to a node whose kind takes no picks is refused', async () => {
    const mk = mkdtempSync; const rf = readFileSync; const wf = writeFileSync;
    const dir = join(mk(join(tmpdir(), 'brain-lint-')), AGENT); roots.push(dirname(dir));
    cpSync(join(import.meta.dir, '../../../graphs/loop-agents', AGENT), dir, { recursive: true });
    const y = join(dir, 'agent.yaml');
    wf(y, rf(y, 'utf8').replace('cost: $policies.cost_act }\n', 'cost: $policies.cost_act, node: dispatch }\n'));
    const r = lintAgentDir(dir, { triggersDir: join(import.meta.dir, '../../../graphs/triggers') });
    expect(r.errors.some(e => e.includes('node dispatch is kind loop-scale-out.dispatch — its runner does not take brain picks'))).toBe(true);
  });

  test('NO-NODE · GRAPH-ORGAN: an unbound pick is a not-run result · a graph organ pick is left to its graph', () => {
    const r = walkPickResults({
      picks: [{ action: 'ghost', target: 'self' }, { action: 'capsule-scale', target: 'X' }, { action: 'judge-butler-graph-refresh', target: 'judge-butler' }],
      actions: [{ id: 'ghost' }], ran: [], at: T0.toISOString(), graphOrgans: { 'capsule-scale': {} } });
    expect(r.pickResults).toEqual({ 'ghost:self': { ok: false, line: 'ghost 은 몸 노드가 없다(actions[].node) — 실행 안 됨' } });
    expect(r.acted).toEqual({});
  });

  test('PER-NODE: a node that ran but did not act gives the pick a failed result with its line', () => {
    const r = walkPickResults({ picks: [{ action: 'scale-dispatch', target: 'self' }], actions: [{ id: 'scale-dispatch', node: 'dispatch' }],
      ran: [{ node: 'dispatch', outcome: 'ok', acted: false, text: 'tc 줄 없음', picked: { 'scale-dispatch:self': { ok: false, line: '줄 없음' } } }], at: T0.toISOString() });
    expect(r.pickResults).toEqual({ 'scale-dispatch:self': { ok: false, line: '줄 없음' } });
  });
});
