import { describe, expect, test } from 'bun:test';
import { applyActions, decideLease, loadElanImplementPolicy, nextBody, parseElanImplementPolicy, rxTasks, type CellView, type Lease, type RxTaskInput } from './index.js';
import { subagentBodyFor, subagentRunBody } from './live.js';

const p = loadElanImplementPolicy();
const NOW = new Date('2026-12-19T13:00:00Z');
const lease = (patch: Partial<Lease> = {}): Lease => ({ cell: 'LAND-REPAIR-1', pr: 1, kind: 'repair', body: 'harness-child', door: 'harness-child', run: 'r1',
  startHead: 'a'.repeat(40), startedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(), n: 1, tried: ['harness-child'], quietTicks: 0, ...patch });
const cell: CellView = { id: 'LAND-REPAIR-1', status: 'yellow', updatedAt: NOW.toISOString() };
const pr = { number: 1, head: 'a'.repeat(40), branch: 'b' };

describe('elan-implement policy', () => {
  test('the shipped policy parses and names no brain preference', () => {
    expect(p.order.repair[0]).toEqual(['main-thread']);
    expect(p.bodies.find(b => b.door === 'subagent')?.kinds).toContain('implement');
  });
  test('an order naming an undeclared body is refused', () => {
    const text = require('node:fs').readFileSync(require('./index.js').ELAN_IMPLEMENT_POLICY, 'utf8').replace('repair: [[main-thread]', 'repair: [[nobody]');
    expect(() => parseElanImplementPolicy(text)).toThrow(/order\.repair/);
  });
});

describe('subagent body door', () => {
  test('one run is a PR-branch worktree or a CLI child, never both', () => {
    expect(subagentBodyFor({ pr: 7, brain: null })).toBe('pr-worktree');
    expect(subagentBodyFor({ pr: 7, brain: 'codex' })).toBe('cli-child');
    expect(subagentBodyFor({ pr: null, brain: 'agy' })).toBe('cli-child');
    expect(subagentRunBody('worktree:/tmp/pr-7')).toEqual({ body: 'pr-worktree', id: '', dir: '/tmp/pr-7' });
    expect(subagentRunBody('mission:m1:/tmp/pr-7')).toEqual({ body: 'cli-child', id: 'm1', dir: null });
    expect(subagentRunBody('conductor:cell')).toEqual({ body: 'cli-child', id: 'conductor:cell', dir: null });
  });
});

describe('nextBody', () => {
  test('a subagent takes the best live pace weight · weight 0 = not now (claude at its cap)', () => {
    expect(nextBody(p, 'implement', ['harness-child'], { claude: 0, codex: 10, agy: 30 }, {})).toMatchObject({ body: 'subagent', brain: 'agy' });
    expect(nextBody(p, 'implement', ['harness-child', 'subagent:agy', 'subagent:codex'], { claude: 0, codex: 10, agy: 30 }, {})).toMatchObject({ body: 'main-thread' });
    expect(nextBody(p, 'implement', ['harness-child'], { claude: 50, codex: 10 }, {})).toMatchObject({ brain: 'claude' });
  });
  test('inside a tier the better recent success rate wins', () => {
    expect(nextBody(p, 'repair', ['main-thread'], { codex: 1 }, { 'harness-child': { harvest: 0, ended: 4 }, subagent: { harvest: 3, ended: 4 } })).toMatchObject({ body: 'subagent' });
    expect(nextBody(p, 'repair', ['main-thread'], { codex: 1 }, {})).toMatchObject({ body: 'harness-child' });
  });
  test('no weights = no subagent', () => {
    expect(nextBody(p, 'repair', ['main-thread', 'harness-child'], null, {})).toBeNull();
  });
});

describe('decideLease', () => {
  const i = { weights: { codex: 1 }, record: {}, now: NOW, policy: p };
  test('working with no commit inside stall_min = keep', () => {
    expect(decideLease(lease(), cell, pr, { state: 'working', commits: 0, head: pr.head }, i).do).toBe('keep');
  });
  test('ended with no commit = relet to another body', () => {
    expect(decideLease(lease({ tried: ['main-thread', 'harness-child'], n: 2 }), cell, pr, { state: 'ended', commits: 0, head: pr.head }, i)).toMatchObject({ do: 'relet', pick: { body: 'subagent', brain: 'codex' } });
  });
  test('working past stall_min with 0 commits = relet', () => {
    const old = lease({ startedAt: new Date(NOW.getTime() - 61 * 60_000).toISOString() });
    expect(decideLease(old, cell, pr, { state: 'working', commits: 0, head: pr.head }, i)).toMatchObject({ do: 'relet', why: 'no commit in 60m' });
  });
  test('ended with commits = harvest · someone else holding the cell = yield · own holder is not «taken»', () => {
    expect(decideLease(lease(), cell, pr, { state: 'ended', commits: 2, head: 'b'.repeat(40) }, i)).toMatchObject({ do: 'harvest', commits: 2 });
    expect(decideLease(lease(), { ...cell, claimedBy: 'HAND-03' }, pr, { state: 'working', commits: 0, head: pr.head }, i).do).toBe('yield');
    expect(decideLease(lease({ door: 'main-thread', body: 'main-thread', holder: 'HAND-07' }), { ...cell, owner: 'HAND-07' }, pr, { state: 'working', commits: 0, head: pr.head }, i).do).toBe('keep');
  });
  test('max_leases_per_task reached = giveup', () => {
    expect(decideLease(lease({ n: p.maxLeasesPerTask }), cell, pr, { state: 'ended', commits: 0, head: pr.head }, i).do).toBe('giveup');
  });
});

describe('a refused relet', () => {
  test('does not spend a lease · is not stopped or counted twice · leases the body after next tick', () => {
    const i = { weights: { codex: 1 }, record: {}, now: NOW, policy: p };
    const hand = lease({ door: 'main-thread', body: 'main-thread', holder: 'HAND-07', tried: ['main-thread'], run: 'seat' });
    const a = decideLease(hand, cell, pr, { state: 'ended', commits: 0, head: pr.head }, i);
    expect(a).toMatchObject({ do: 'relet', pick: { body: 'harness-child' }, n: 2 });
    const s = applyActions({ leases: [hand], closed: [] }, [a], new Map([[cell.id, { refused: 'busy' }]]), new Map(), new Map([[1, pr]]), NOW);
    expect(s.leases[0]).toMatchObject({ pending: true, n: 1, run: '', released: ['HAND-07'], tried: ['main-thread', 'harness-child'] });
    // the hand's leftover writer mark is the Elan's own release — not «taken»
    const b = decideLease(s.leases[0]!, { ...cell, writer: 'HAND-07' }, pr, { state: 'gone', commits: 0, head: pr.head }, i);
    expect(b).toMatchObject({ do: 'relet', pick: { body: 'subagent', brain: 'codex' }, n: 2, why: 'the body before was refused' });
  });
});

describe('rxTasks (M5-DSP-RX-TO-ELAN-RENT)', () => {
  const rx = (patch: Partial<RxTaskInput> = {}): RxTaskInput => ({
    id: 'tc:FEAT-10@0.4.24@2026-12-22T00:00:00Z', organ: 'tc', actor: 'DSP', door: 'eln work next --seat TC',
    kpi: 'oldest_cell_wait_min', symptom: 'front red', status: 'open', ...patch,
  });
  const cells: CellView[] = [
    { id: 'FEAT-10', status: 'yellow', updatedAt: NOW.toISOString() },
    { id: 'LAND-REPAIR-1', status: 'yellow', updatedAt: NOW.toISOString() },
    { id: 'HELD-1', status: 'yellow', owner: 'seat-busy', updatedAt: NOW.toISOString() },
  ];
  const prs = new Map([[1, pr]]);
  test('maps implement and repair prescriptions once per cell and skips other boards, held cells and non-lease doors', () => {
    const out = rxTasks([
      rx(),
      rx({ id: 'ux:FEAT-10@0.4.24@2026-12-22T00:05:00Z', organ: 'ux' }),
      rx({ id: 'tc:LAND-REPAIR-1@0.4.24@2026-12-22T00:01:00Z', door: 'repair' }),
      rx({ id: 'tc:FEAT-10@0.4.20@2026-12-22T00:00:00Z' }),
      rx({ id: 'tc:HELD-1@0.4.24@2026-12-22T00:00:00Z' }),
      rx({ id: 'tc:stage-jam:hands:hands-idle-with-work@2026-12-22T00:00:00Z', door: 'dsp-reassign' }),
    ], 'DSP', '0.4.24', cells, prs, p);
    expect(out.map(t => [t.cell, t.kind, t.pr, t.rx?.id])).toEqual([
      ['FEAT-10', 'implement', null, 'tc:FEAT-10@0.4.24@2026-12-22T00:00:00Z'],
      ['LAND-REPAIR-1', 'repair', 1, 'tc:LAND-REPAIR-1@0.4.24@2026-12-22T00:01:00Z'],
    ]);
  });
  test('malformed rx policy is refused on parse', () => {
    const text = require('node:fs').readFileSync(require('./index.js').ELAN_IMPLEMENT_POLICY, 'utf8').replace('rx:\n  kinds: [implement, repair]', 'rx:\n  kinds: []');
    expect(() => parseElanImplementPolicy(text)).toThrow(/rx\.kinds/);
  });
});
