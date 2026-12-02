import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openCase, moveCase } from '../case-ledger/index.js';
import { LEVERS } from '../../loops/throughput-controller.js';
import { parseTopBlockerPolicy } from '../top-blocker/index.js';
import { accountability, detectActRatio, detectorOwner, leverOwnerRows, ownerLabels, ownersLine, readAgents } from './owners.js';

const root = mkdtempSync(join(tmpdir(), 'kpi-owners-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (p: string, s: string) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), s); };

// keeper: top · keeps its own KPI ⊕ the sweep graph ⊕ the helper agent's graph · helper: supervised (its KPI on keeper's row)
put('graphs/loop-agents/keeper/agent.yaml', `identity: { id: keeper }
kpis: [{ name: kept_own, at_most: 0 }]
wake: { registered_as: keeper-agent }
supervises:
  - { graph: sweep, kpis: [sweep_gaps] }
  - { graph: helper-agent, kpis: [helper_gaps] }
`);
put('graphs/loop-agents/helper/agent.yaml', `identity: { id: helper }
kpis: [{ name: helper_gaps, at_most: 0 }, { name: helper_orphan_kpi, at_most: 0 }]
wake: { registered_as: helper-agent }
`);
put('graphs/loop-agents/rival/agent.yaml', `identity: { id: rival }
kpis: [{ name: kept_own, at_most: 0 }]
wake: { registered_as: rival-agent }
`);
put('graphs/triggers/keeper-agent.yaml', 'graph_id: keeper-agent\nloop: { from_agent: keeper }\n');
put('graphs/triggers/helper-agent.yaml', 'graph_id: helper-agent\nloop: { from_agent: helper }\n');
put('graphs/triggers/rival-agent.yaml', 'graph_id: rival-agent\nloop: { from_agent: rival }\n');
put('graphs/triggers/sweep.yaml', "graph_id: sweep\nsupervisors:\n  - { ref: 'loop:keeper@1', role: primary }\nloop: { owner: OP }\nbody: { kpi: { name: sweep_gaps, at_most: 0 } }\n");
put('graphs/triggers/unpaired.yaml', "graph_id: unpaired\nsupervisors:\n  - { ref: 'loop:keeper@1', role: primary }\nloop: { owner: OP }\n");
put('graphs/triggers/nobody.yaml', 'graph_id: nobody\nloop: { owner: OP }\n');
put('graphs/triggers/two.yaml', "graph_id: two\nsupervisors:\n  - { ref: 'loop:keeper@1', role: primary }\n  - { ref: 'loop:rival@1', role: primary }\nloop: { owner: OP }\n");
put('graphs/triggers/recipes.yaml', 'x: 1\n');

test('detectorOwner: a shim is its agent · one primary ref · zero, empty, or two primaries are no owner', () => {
  expect(detectorOwner({ graph_id: 'a', loop: { from_agent: 'keeper' } })).toEqual({ agent: 'keeper' });
  expect(detectorOwner({ graph_id: 'a', supervisors: [{ ref: 'loop:guardian@1', role: 'primary' }, { ref: 'loop:x@1', role: 'observer' }] })).toEqual({ agent: 'guardian' });
  expect(detectorOwner({ graph_id: 'a', loop: { owner: 'OP' } })).toEqual({ error: expect.stringContaining('names 0 primary') });
  expect(detectorOwner({ graph_id: 'a', supervisors: [] })).toEqual({ error: expect.stringContaining('names 0 primary') });
  expect(detectorOwner({ graph_id: 'a', supervisors: [{ ref: '', role: 'primary' }] })).toEqual({ error: expect.stringContaining('is not loop:<agent>@<major>') });
  expect(detectorOwner({ graph_id: 'a', supervisors: [{ ref: 'loop:keeper@1', role: 'primary' }, { ref: 'loop:rival@1', role: 'primary' }] })).toEqual({ error: expect.stringContaining('names 2 primary') });
  expect(detectorOwner({ graph_id: 'a', supervisors: [{ ref: 'guardian', role: 'primary' }] })).toEqual({ error: expect.stringContaining('is not loop:<agent>@<major>') });
});

test('accountability: top set derived · supervised agent KPIs owned only through the row · unpaired / unowned detectors named', () => {
  const a = accountability(root);
  expect(a.top).toEqual(['keeper', 'rival']);
  expect(a.unownedKpis).toEqual(['helper_orphan_kpi']);
  expect(a.duplicateOwnerKpis).toEqual([{ kpi: 'kept_own', owners: ['keeper', 'rival'] }]);
  expect(a.unownedDetectors).toEqual(['nobody', 'two', 'unpaired']);
  expect(Object.fromEntries(a.detectors.map(d => [d.graph, d.owner]))).toEqual({ 'helper-agent': 'keeper', 'keeper-agent': 'keeper', nobody: null, 'rival-agent': 'rival', sweep: 'keeper', two: null, unpaired: 'keeper' });
  expect(a.detectors.find(d => d.graph === 'unpaired')?.why).toBe('keeper agent.yaml supervises: does not name unpaired (D18 pair)');
});

test('accountability: pairwise-disjoint space-scoped supervisors may share template KPIs; same-space duplicates still fail', () => {
  const scoped = mkdtempSync(join(tmpdir(), 'kpi-owners-space-'));
  try {
    const write = (p: string, s: string) => { mkdirSync(dirname(join(scoped, p)), { recursive: true }); writeFileSync(join(scoped, p), s); };
    write('graphs/loop-agents/mk-coord/agent.yaml', 'identity: { id: mk-coord }\nspace: MK\nkpis: [{ name: shadow_agreement_pct, at_least: 90 }]\nwake: { registered_as: mk-coord }\n');
    write('graphs/loop-agents/ux-coord/agent.yaml', 'identity: { id: ux-coord }\nspace: UX\nkpis: [{ name: shadow_agreement_pct, at_least: 90 }]\nwake: { registered_as: ux-coord }\n');
    write('graphs/loop-agents/mk-dup/agent.yaml', 'identity: { id: mk-dup }\nspace: MK\nkpis: [{ name: mk_shared, at_most: 0 }]\nwake: { registered_as: mk-dup }\n');
    write('graphs/loop-agents/mk-dup2/agent.yaml', 'identity: { id: mk-dup2 }\nspace: MK\nkpis: [{ name: mk_shared, at_most: 0 }]\nwake: { registered_as: mk-dup2 }\n');
    const a = accountability(scoped);
    expect(a.duplicateOwnerKpis).toEqual([{ kpi: 'mk_shared', owners: ['mk-dup', 'mk-dup2'] }]);
  } finally { rmSync(scoped, { recursive: true, force: true }); }
});

test('detectActRatio: detections in the window that saw an action ÷ all · empty ledger = no ratio', () => {
  const state = join(root, 'state');
  const now = new Date('2026-11-29T12:00:00Z');
  expect(detectActRatio(state, now, 24)).toEqual({ detected: 0, acted: 0, ratio: null });
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000);
  openCase(state, { domain: 'loop-exception', id: 'a', subject: 'a', owner: 'loop:keeper', slaMin: 60, by: 'T', why: 'w' }, at(2));
  moveCase(state, 'loop-exception', 'a', 'acting', { by: 'T', why: 'retry' }, at(1));
  openCase(state, { domain: 'land-refusal', id: 'b', subject: 'b', owner: 'loop:keeper', slaMin: 60, by: 'T', why: 'w' }, at(3));
  openCase(state, { domain: 'land-refusal', id: 'old', subject: 'old', owner: 'OP', slaMin: 60, by: 'T', why: 'w' }, at(30));
  expect(detectActRatio(state, now, 24)).toEqual({ detected: 2, acted: 1, ratio: 0.5 });
  expect(ownersLine(accountability(root), detectActRatio(state, now, 24))).toBe(
    '주인 없는 KPI 1/4 (helper_orphan_kpi) · 주인 둘 KPI 1 · 보기만 하는 감지기 3/7 (nobody · two · unpaired) · 감지→행동 50% (1/2)');
});

test('leverOwnerRows: one row per constraint kind · lever id · lever owner · top-blocker owner («-» when not ranked)', () => {
  expect(leverOwnerRows({ 'ready-drought': { id: 'L-SUPPLY', owner: 'BRD' }, 'on-target': { id: 'L-NONE', owner: '-' } }, { 'ready-drought': 'BRD' }))
    .toEqual(['lever\tready-drought\tL-SUPPLY\tBRD\tBRD', 'lever\ton-target\tL-NONE\t-\t-']);
});

// BRD = 판·피처 서브 조율자 (CEO 11-30 · was BOARD) owns the ready supply
test('shipped tree: ready-drought (L-SUPPLY) is owned by BRD in both the lever table and op-world.yaml', () => {
  const kinds = parseTopBlockerPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/op-world.yaml'), 'utf8')).kinds;
  const rows = leverOwnerRows(LEVERS, Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.owner])));
  expect(rows).toContain('lever\tready-drought\tL-SUPPLY\tBRD\tBRD');
});

test('ownerLabels: an agent whose address is not its id upper-cased shows «ADDRESS(id)» · others show the id (COS-RENAME 11-30)', () => {
  const label = ownerLabels([{ id: 'sim-chief', address: 'SC' }, { id: 'sim-keeper', address: 'SIM-KEEPER' }]);
  expect([label('sim-chief'), label('sim-keeper'), label('sim-gone')]).toEqual(['SC(sim-chief)', 'sim-keeper', 'sim-gone']);
  const shipped = readAgents(join(import.meta.dir, '..', '..', '..'));
  expect(ownerLabels(shipped)('steward-mail')).toBe('COS(steward-mail)');
  expect(ownerLabels(shipped)('dsp')).toBe('dsp'); // DSP-RENAME 12-01: id = address lower-cased → one name, no «ADDRESS(id)»
  expect(ownerLabels(shipped)('guardian')).toBe('guardian');
});
