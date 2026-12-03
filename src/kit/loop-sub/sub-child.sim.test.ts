import { describe, expect, test } from 'bun:test';
import type { SpawnLedger, SpawnLine, SubAgentSpec } from '../../guardian-agent/subagents.js';
import { runSubAgentsParallel, type AsyncSubAgentRunner } from './sub-tick.js';
import { childProcessRunner } from './sub-child.js';

const T0 = new Date('2026-12-03T06:00:00.000Z');
const spec = (id: string): SubAgentSpec => ({ id, name: id, duty: '', absorbs: [], kpi: `${id} kpi`, rights: [], everyMin: 15, events: [], ttlMin: 5 });
function ledger(): SpawnLedger {
  const lines: SpawnLine[] = [];
  return {
    open(i) { const l: SpawnLine = { ...i, id: `${i.agent}-${lines.length + 1}`, generation: 1, heartbeatAt: i.at }; lines.push(l); return l; },
    close(l, outcome, at) { const i = lines.findIndex(x => x.id === l.id); lines[i] = { ...lines[i]!, closedAt: at, outcome }; },
    openLines: () => lines.filter(l => !l.closedAt),
  };
}
// a child whose work is SYNCHRONOUS (like the subs' spawnSync probes) — it blocks its own process, never the body's
const syncChild = (id: string, ms: number) => ['bun', '-e', `Bun.sleepSync(${ms}); console.log('noise'); console.log(JSON.stringify({kpi:{value:'${id} ok',ok:true},actions:['probe']}))`];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const TEN = ['pulse', 'lease', 'fuel', 'keys', 'macrophage', 'patrol', 'post', 'neuron', 'gate-desk', 'res-planner'];
const run = (runners: Record<string, AsyncSubAgentRunner>, budgetMs: number, retryMax = 0) =>
  runSubAgentsParallel({ due: Object.keys(runners).map(id => ({ spec: spec(id), why: 'cadence' })), runners, ledger: ledger(), now: T0, resource: () => 'local', budgetMs, retryMax });

describe('GUARDIAN-V4 ② subs as child processes', () => {
  test('10 synchronous subs overlap — wall well under the sum', async () => {
    const r = await run(Object.fromEntries(TEN.map(id => [id, childProcessRunner(syncChild(id, 600))])), 20_000);
    expect(r.outcomes.every(o => o.ok)).toBe(true);
    expect(r.ran.map(x => x.value).sort()).toEqual(TEN.map(id => `${id} ok`).sort());
    expect(r.timing.sumMs).toBeGreaterThanOrEqual(6000);
    expect(r.timing.wallMs).toBeLessThan(r.timing.sumMs / 2);
  }, 30_000);

  test('a hung child is killed at its budget; the others finish', async () => {
    let hungPid = 0;
    const r = await run({
      keys: childProcessRunner(['bun', '-e', 'Bun.sleepSync(60_000)'], { onSpawn: p => { hungPid = p; } }),
      fuel: childProcessRunner(syncChild('fuel', 100)),
    }, 1500);
    expect(r.outcomes.find(o => o.agent === 'keys')!.end).toBe('budget');
    expect(r.outcomes.find(o => o.agent === 'fuel')!.ok).toBe(true);
    expect(r.incidents).toEqual(['keys']);
    await Bun.sleep(200);
    expect(hungPid).toBeGreaterThan(0);
    expect(alive(hungPid)).toBe(false);
  }, 20_000);

  test('a child that exits non-zero or prints no result fails alone', async () => {
    const r = await run({
      keys: childProcessRunner(['bun', '-e', 'console.error("ssh refused"); process.exit(3)']),
      post: childProcessRunner(['bun', '-e', 'console.log("not json")']),
      fuel: childProcessRunner(syncChild('fuel', 50)),
    }, 10_000, 1);
    const k = r.outcomes.find(o => o.agent === 'keys')!;
    expect(k.end).toBe('threw'); expect(k.attempts).toBe(2);
    expect(r.ran.find(x => x.agent === 'keys')!.value).toContain('ssh refused');
    expect(r.ran.find(x => x.agent === 'post')!.value).toContain('no result line');
    expect(r.incidents.sort()).toEqual(['keys', 'post']);
    expect(r.outcomes.find(o => o.agent === 'fuel')!.ok).toBe(true);
  }, 20_000);
});
