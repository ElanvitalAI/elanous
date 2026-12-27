// SIM pack — KPI-TARGET-CAPACITY-AUTOSCALE (대표 12-04 17:25). Walks the REAL graph (graphs/triggers/kpi-capacity-autoscale.yaml) node by
// node with the product node bodies over a fake federation on a one-hour virtual clock. Live by default — no shadow stage (대표 12-04):
// the edges are hardened here. Literal expectations (OPS-RULES 11) · no eln spawn · no cloud · no LLM.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kpiCapacityLedgerPath, loadKpiCapacityPolicy, readLedger, readSpotAsk, runKpiCapacityNode, spotAskPath, guardianKpiPath } from './kpi-capacity';
import type { CardInput, IncidentInput, KpiCapacityDeps, SpotRoom } from './kpi-capacity';
import { withCapacityAsk } from './spot-workers';
import { loadCapacityRubricPolicy, runCapacityRubric } from './capacity-rubric';
import { loadCapacityPolicy } from '../kit/resource-facts/capacity';

const graph = readGraphFile('graphs/triggers/kpi-capacity-autoscale.yaml') as { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe?: string }[]; edges: { from: string; map: Record<string, string> }[] };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Hour { lands: number | null; greens: number | null; stages?: Record<string, { cap: number; waitPerSlot: number; blocked: string | null }>; landRows?: Array<Record<string, unknown>> }
interface Opts { spot?: SpotRoom | null; fastOpenMin?: number }

function world(o: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kpi-cap-sim-')); dirs.push(dir);
  const root = join(dir, 'res'), stateRoot = join(dir, 'state');
  let now = new Date('2026-12-15T09:03:00Z');
  let hour: Hour = { lands: null, greens: null };
  let fastUntil: string | null = o.fastOpenMin ? new Date(now.getTime() + o.fastOpenMin * 60_000).toISOString() : null;
  const fastCalls: string[] = []; const incidents: IncidentInput[] = []; const cards: CardInput[] = [];
  const deps = (): KpiCapacityDeps => ({
    now, root, stateRoot, policy: loadKpiCapacityPolicy(),
    targets: () => ({ lands: 20, greens: 10 }),
    measured: () => ({ lands: hour.lands, greens: hour.greens, from: 'sim pulse' }),
    stageSnapshot: () => ({ stages: Object.fromEntries(Object.entries(hour.stages ?? {}).map(([s, v]) => [s, { cap: v.cap, blocked: v.blocked, why: `${s} sim`, kpi: { waitPerSlot: v.waitPerSlot } }])) }),
    stageOwners: () => ({ land: 'TRAIN-MANAGER', test: 'GUARDIAN', impl: 'HAND-STEWARD', review: 'GUARDIAN' }),
    fast: () => (fastUntil && Date.parse(fastUntil) > now.getTime() ? { until: fastUntil, by: 'GUARDIAN' } : null),
    landRows: () => hour.landRows ?? [],
    spot: () => (o.spot === undefined ? { live: 2, maxWorkers: 6, paceUsd: 1200, budgetUsd: 2142 } : o.spot),
    jev: null,
    openFast: (minutes) => { fastCalls.push(`${minutes}m@${now.toISOString().slice(11, 16)}`); fastUntil = new Date(now.getTime() + minutes * 60_000).toISOString(); return { ok: true, detail: 'FAST = 국면 ACCEL' }; },
    raise: (input) => { incidents.push(input); return 'raised'; },
    raiseCard: (c) => { cards.push(c); return true; },
  });
  const rubricDeps = () => ({ stateRoot, root, now, policy: loadCapacityRubricPolicy(), input: () => ({
    trainLines: '', landLines: (hour.landRows ?? []).map(r => JSON.stringify(r)).join('\n'), facts: [], capacity: loadCapacityPolicy(), spots: [], tscFloorGb: 25 }) });
  async function run(h: Hour): Promise<string[]> {
    hour = h;
    const path: string[] = []; let node = graph.entry_node;
    for (let i = 0; i < 20 && !graph.terminal_nodes.includes(node); i++) {
      path.push(node);
      const recipe = graph.nodes.find(n => n.node_id === node)!.recipe!;
      // GUARDIAN-CAPACITY-RUBRIC: the rubric node runs its real body over this world's land rows (the hour's refusals)
      const out = recipe === 'cmd:capacity-rubric' ? runCapacityRubric(rubricDeps()) as { outcome: string } : await runKpiCapacityNode(recipe.replace('cmd:kpi-capacity-', ''), deps());
      const next = graph.edges.find(e => e.from === node)!.map[out.outcome];
      if (!next) throw new Error(`no edge from ${node} on ${out.outcome}`);
      node = next;
    }
    path.push(node);
    return path;
  }
  const advance = (min: number) => { now = new Date(now.getTime() + min * 60_000); };
  const ledger = () => readLedger(kpiCapacityLedgerPath(root));
  return { run, advance, ledger, fastCalls, incidents, cards, root, stateRoot, now: () => now };
}

const testBoundByHostRoom = { land: { cap: 1, waitPerSlot: 0, blocked: null }, test: { cap: 2, waitPerSlot: 3, blocked: 'host-room' }, review: { cap: 8, waitPerSlot: 0.5, blocked: null } };

test('under-target hour → FAST opened + spot ask within budget · next hour the gain is recorded on the ledger', async () => {
  const w = world();
  const p1 = await w.run({ lands: 10, greens: 6, stages: testBoundByHostRoom });
  expect(p1).toEqual(['rubric', 'measure', 'verify', 'decide', 'act', 'report', 'done']);
  const r1 = w.ledger().at(-1)!;
  expect(r1.choice).toBe('spot');
  expect(r1.deficit).toEqual({ lands: 10, greens: 4 });
  expect(r1.binding?.stage).toBe('test');
  expect(r1.actions.length).toBe(2);
  expect(r1.actions[0]).toBe('fast:open 120m');
  expect(r1.actions[1]!.startsWith('spot:ask want 3 ')).toBe(true);
  expect(r1.noAction).toBe(null);
  expect(w.fastCalls).toEqual(['120m@09:03']);
  // the spot pool reads the ask — demand rises to 3, every guard of guardian-spot-workers stays in charge
  const ask = readSpotAsk(w.root, w.now());
  expect(ask?.extra).toBe(3);
  expect(withCapacityAsk({ extra: 0, why: 'no stage waiting on host room' }, ask)?.extra).toBe(3);
  expect(JSON.parse(readFileSync(guardianKpiPath(w.stateRoot), 'utf8')).deficit).toEqual({ lands: 10, greens: 4 });

  w.advance(60);
  await w.run({ lands: 14, greens: 7, stages: { ...testBoundByHostRoom, test: { cap: 5, waitPerSlot: 0.4, blocked: null } } });
  const r2 = w.ledger().at(-1)!;
  expect(r2.prevResult).toEqual({ prevAt: '2026-12-15T09:03:00.000Z', served: 'lands_per_hour', before: 10, after: 14, gain: true });
  expect(r2.noGainStreak).toBe(0);
  expect(readSpotAsk(w.root, new Date('2026-12-15T10:20:00Z'))).toBe(null); // ttl 70 min — the ask ends by itself
});

test('over budget → a decision card, never a spot ask · the free FAST lever still runs', async () => {
  const w = world({ spot: { live: 2, maxWorkers: 6, paceUsd: 2500, budgetUsd: 2142 } });
  const p = await w.run({ lands: 8, greens: 4, stages: testBoundByHostRoom });
  expect(p).toEqual(['rubric', 'measure', 'verify', 'decide', 'card', 'act', 'report', 'done']);
  const r = w.ledger().at(-1)!;
  expect(r.choice).toBe('card');
  expect(w.cards.length).toBe(1);
  expect(w.cards[0]!.key).toBe('host-room:test');
  expect(existsSync(spotAskPath(w.root))).toBe(false);
  expect(r.actions).toEqual(['card:host-room:test raised', 'fast:open 120m']);
  // the same card is not raised again within card.every_h
  w.advance(60);
  await w.run({ lands: 8, greens: 4, stages: testBoundByHostRoom });
  expect(w.cards.length).toBe(1);
  expect(w.ledger().at(-1)!.actions[0]).toBe('card:host-room:test already raised 09:03Z');
});

test('spot at max_workers → card (beyond policy)', async () => {
  const w = world({ spot: { live: 6, maxWorkers: 6, paceUsd: 900, budgetUsd: 2142 } });
  await w.run({ lands: 8, greens: 4, stages: testBoundByHostRoom });
  expect(w.ledger().at(-1)!.choice).toBe('card');
  expect(w.cards[0]!.c.includes('spot 6 ≥ max_workers 6')).toBe(true);
});

test('on target → hold with its reason on the ledger (no action needs a reason)', async () => {
  const w = world();
  const p = await w.run({ lands: 21, greens: 11, stages: testBoundByHostRoom });
  expect(p).toEqual(['rubric', 'measure', 'verify', 'decide', 'report', 'done']);
  const r = w.ledger().at(-1)!;
  expect(r.choice).toBe('hold');
  expect(r.actions).toEqual([]);
  expect(r.noAction).toBe('on target — lands 21/20 · greens 11/10');
});

test('unmeasured hour → report straight away, the reason says unmeasured (never zero)', async () => {
  const w = world();
  const p = await w.run({ lands: null, greens: null });
  expect(p).toEqual(['rubric', 'measure', 'report', 'done']);
  expect(w.ledger().at(-1)!.noAction).toBe('unmeasured (sim pulse)');
  expect(w.ledger().at(-1)!.deficit).toEqual({ lands: null, greens: null });
});

test('supply, not capacity: no queue binds, FAST already open, refusals dominate → owner incident to the land owner with COS', async () => {
  const w = world({ fastOpenMin: 110 });
  const rows = [
    { event: 'landed' }, { event: 'landed' }, { event: 'refused', cls: 'stale-base-revert' }, { event: 'refused', cls: 'stale-base-revert' },
    { event: 'decision', action: 'refuse', cls: 'pregate-red' }, { event: 'decision', action: 'wait', cls: 'no-receipt' },
  ];
  await w.run({ lands: 10, greens: 10, stages: { land: { cap: 1, waitPerSlot: 0, blocked: null } }, landRows: rows });
  const r = w.ledger().at(-1)!;
  expect(r.choice).toBe('owner-call');
  expect(w.fastCalls).toEqual([]);
  expect(w.incidents.length).toBe(1);
  expect(w.incidents[0]!.key).toBe('kpi-capacity-supply:land');
  expect(w.incidents[0]!.owner).toBe('TRAIN-MANAGER');
  expect(w.incidents[0]!.coordinator).toBe('COS');
  expect(w.incidents[0]!.detail.includes('stale-base-revert×2 · pregate-red×1')).toBe(true);
});

test('two acted hours without a gain → autopsy incident to the binding stage owner (COS coordinator)', async () => {
  const w = world();
  await w.run({ lands: 10, greens: 6, stages: testBoundByHostRoom });
  w.advance(60);
  await w.run({ lands: 10, greens: 6, stages: testBoundByHostRoom });
  expect(w.ledger().at(-1)!.noGainStreak).toBe(1);
  w.advance(60);
  const p = await w.run({ lands: 9, greens: 6, stages: testBoundByHostRoom });
  expect(p).toEqual(['rubric', 'measure', 'verify', 'autopsy', 'decide', 'act', 'report', 'done']);
  const r = w.ledger().at(-1)!;
  expect(r.noGainStreak).toBe(2);
  expect(r.autopsy?.owner).toBe('GUARDIAN');
  const inc = w.incidents.find(i => i.key === 'kpi-capacity-no-gain:test');
  expect(inc?.coordinator).toBe('COS');
  expect(inc?.detail.includes('test 3/slot (host-room) still binds after 2 acted hours')).toBe(true);
});

test('a policy ceiling still binding under an open FAST window → card (raising a ceiling is a policy change)', async () => {
  const w = world({ fastOpenMin: 110 });
  await w.run({ lands: 18, greens: 4, stages: { impl: { cap: 16, waitPerSlot: 27.8, blocked: 'ceiling' } } });
  const r = w.ledger().at(-1)!;
  expect(r.choice).toBe('card');
  expect(r.binding?.stage).toBe('impl');
  expect(r.binding?.serves).toBe('greens_per_hour');
  expect(w.cards[0]!.key).toBe('ceiling:impl');
});

test('KPI ask cannot override a local-first stage deficit', () => {
  expect(withCapacityAsk({ extra: 3, why: 'land', stageLocal: true }, { extra: 9, why: 'KPI', until: '2026-12-15T10:00:00Z' })).toEqual({ extra: 3, why: 'land', stageLocal: true });
});

test('GUARDIAN-CAPACITY-RUBRIC: an unmeasured KPI hour still reads host refusals → a GUARDIAN prescription ⊕ a tsc-floor spot ask', async () => {
  const w = world();
  const refused = (pr: number, min: number) => ({ at: new Date(w.now().getTime() - min * 60_000).toISOString(), event: 'refused', pr, cls: 'tsc-timeout',
    why: 'STOP tsc-preflight rc=2 · reason=no-reachable-host waited=11s', next: { owner: 'GUARDIAN', action: 'tsc-timeout' } });
  const p = await w.run({ lands: null, greens: null, landRows: [refused(45932, 12), refused(45932, 6)] });
  expect(p).toEqual(['rubric', 'measure', 'report', 'done']);
  const rx = readFileSync(join(w.root, '..', 'state', 'coord-homeostasis', 'prescriptions.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  expect(rx.map(r => [r.sign, r.action, r.state])).toEqual([['land_host_refusal_intake', 'land-host-reroute', 'open']]);
  expect(JSON.parse(readFileSync(spotAskPath(w.root), 'utf8'))).toMatchObject({ extra: 1, minMemGb: 25 });
});
