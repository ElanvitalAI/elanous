import { describe, expect, test } from 'bun:test';
import type { SpawnLedger, SpawnLine, SubAgentResult, SubAgentSpec } from '../../guardian-agent/subagents.js';
import { runSubAgentsParallel, type AsyncSubAgentRunner } from './sub-tick.js';

const T0 = new Date('2026-12-03T06:00:00.000Z');
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const spec = (id: string): SubAgentSpec => ({ id, name: id, duty: '', absorbs: [], kpi: `${id} kpi`, rights: [], everyMin: 15, events: [], ttlMin: 5 });
const ok = (v: string): SubAgentResult => ({ kpi: { value: v, ok: true }, actions: [] });

function ledger(): SpawnLedger & { lines: SpawnLine[] } {
  const lines: SpawnLine[] = [];
  return {
    lines,
    open(i) { const l: SpawnLine = { ...i, id: `${i.agent}-${lines.length + 1}`, generation: 1, heartbeatAt: i.at }; lines.push(l); return l; },
    close(l, outcome, at) { const i = lines.findIndex(x => x.id === l.id); lines[i] = { ...lines[i]!, closedAt: at, outcome }; },
    openLines: () => lines.filter(l => !l.closedAt),
  };
}
const TEN = ['pulse', 'lease', 'fuel', 'keys', 'macrophage', 'patrol', 'post', 'neuron', 'gate-desk', 'res-planner'];

describe('GUARDIAN-V4 ① sub parallel tick', () => {
  test('10 subs tick in parallel — wall ≈ the slowest, not the sum', async () => {
    const runners: Record<string, AsyncSubAgentRunner> = Object.fromEntries(TEN.map(id => [id, async () => { await sleep(100); return ok(id); }]));
    const r = await runSubAgentsParallel({ due: TEN.map(id => ({ spec: spec(id), why: 'cadence' })), runners, ledger: ledger(), now: T0, resource: () => 'local', budgetMs: 2000, retryMax: 1 });
    expect(r.ran.length).toBe(10);
    expect(r.outcomes.every(o => o.ok)).toBe(true);
    expect(r.timing.sumMs).toBeGreaterThanOrEqual(900);
    expect(r.timing.wallMs).toBeLessThan(400);
  });

  test('one sub throws — only it fails (retried, then an incident); the body and the other 9 are normal', async () => {
    const l = ledger(); let calls = 0;
    const runners: Record<string, AsyncSubAgentRunner> = Object.fromEntries(TEN.map(id => [id, id === 'keys' ? () => { calls++; throw new Error('ssh refused'); } : async () => { await sleep(20); return ok(id); }]));
    const r = await runSubAgentsParallel({ due: TEN.map(id => ({ spec: spec(id), why: 'cadence' })), runners, ledger: l, now: T0, resource: () => 'local', budgetMs: 2000, retryMax: 1 });
    expect(calls).toBe(2);
    expect(r.incidents).toEqual(['keys']);
    expect(r.outcomes.filter(o => o.ok).length).toBe(9);
    expect(r.ran.find(x => x.agent === 'keys')!.ok).toBe(false);
    expect(l.openLines().length).toBe(0);
    expect(l.lines.find(x => x.agent === 'keys')!.outcome).toContain('attempts 2');
  });

  test('one sub hangs past its budget — marked «budget», the tick still ends inside the budget window', async () => {
    const runners: Record<string, AsyncSubAgentRunner> = Object.fromEntries(TEN.map(id => [id, id === 'fuel' ? () => new Promise<SubAgentResult>(() => {}) : () => ok(id)]));
    const r = await runSubAgentsParallel({ due: TEN.map(id => ({ spec: spec(id), why: 'cadence' })), runners, ledger: ledger(), now: T0, resource: () => 'local', budgetMs: 80, retryMax: 0 });
    expect(r.outcomes.find(o => o.agent === 'fuel')!.end).toBe('budget');
    expect(r.incidents).toEqual(['fuel']);
    expect(r.outcomes.filter(o => o.ok).length).toBe(9);
    expect(r.timing.wallMs).toBeLessThan(500);
  });

  test('a flaky sub that recovers on retry is not an incident', async () => {
    let n = 0;
    const r = await runSubAgentsParallel({ due: [{ spec: spec('lease'), why: 'event' }], runners: { lease: () => { if (n++ === 0) throw new Error('ledger busy'); return ok('lease'); } }, ledger: ledger(), now: T0, resource: () => 'local', budgetMs: 500, retryMax: 1 });
    expect(r.incidents).toEqual([]);
    expect(r.outcomes[0]).toMatchObject({ ok: true, attempts: 2 });
  });

  test('open lines past their TTL are reaped before the tick', async () => {
    const l = ledger();
    l.open({ agent: 'post', by: 'GUARDIAN', why: 'old', resource: 'local', ttlMin: 5, at: new Date(T0.getTime() - 10 * 60_000).toISOString() });
    const r = await runSubAgentsParallel({ due: [], runners: {}, ledger: l, now: T0, resource: () => 'local', budgetMs: 100, retryMax: 0 });
    expect(r.reaped).toEqual(['post-1']);
  });
});
