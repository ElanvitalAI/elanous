import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { shardPolicy } from '../../../kit/judge-queue/shards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const minute = 60_000;
const start = Date.parse('2026-12-20T12:00:00Z');
export function world(root: string, size: number, bodies: number) {
  const cells = new Map<string, CellIn>();
  const facts = new Map<number, PrFacts>();
  const fleet = Array.from({ length: bodies }, (_, i) => ({ id: i, jobs: [] as string[] }));
  for (let i = 0; i < size; i++) {
    const id = 'SHARD-' + i, pr = 43000 + i, head = pr.toString(16).padStart(40, '0');
    const title = id + (i < bodies ? '\n- 완료 경계 증거 명령: bun test src/f' + pr + '.test.ts' : '');
    cells.set(id, { id, title, status: 'yellow', owner: 'SIM', evidence: '#' + pr + ' merged', doneCriterion: 'focused tests pass on the landed head' });
    facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/f' + pr + '.ts', 'src/f' + pr + '.test.ts'], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'PREGATE-GREEN/' + pr + '-' + head.slice(0, 12) + '-sim', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
  }
  const writes: string[] = [];
  let now = start, active = 0, peak = 0, jobs = 0, local = 0;
  let wave: Promise<void> | undefined;
  const ports: ButlerPorts = {
    memory: fileMemory(root), clockMs: () => now, merged: new Set(facts.keys()),
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => c.evidence?.includes('#' + pr))),
    sign(id, evidence, expected, attribution, commit) {
      commit(() => {
        writes.push(id);
        const c = cells.get(id)!;
        if (c.status !== expected.status) throw new Error('Stale snapshot');
        cells.set(id, { ...c, evidence, status: 'green', updatedBy: attribution.decidedBy });
      });
    },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => {
      // All assessments in flight share one virtual four-minute interval.
      peak = Math.max(peak, ++active);
      wave ??= new Promise<void>(resolve => setImmediate(() => { now += 4 * minute; wave = undefined; resolve(); }));
      await wave;
      active--;
      return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
        id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'focused receipt',
      })) };
    },
    desk: { collect: () => [], submit(kind, params) {
      const body = fleet[jobs++ % fleet.length]!;
      body.jobs.push(kind + '/' + params.cell);
      return { key: String(jobs), status: 'queued', reused: false, requeued: false, attempt: 1 };
    } },
    runEvidence() { local++; throw new Error('Local labour'); },
    runSimScene() { local++; throw new Error('Local labour'); },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const tick = (overrides: Partial<ButlerPorts> = {}, rows = [...cells.values()]) => runTick({
    now: new Date(now), version: '0.4.22', cells: rows, prFacts: facts, holds: [], blocks: [], hands: [],
  }, { ...ports, ...overrides });
  return { tick, cells, ports, facts, now: () => now, memory: ports.memory, writes, fleet, judge: ports.judgeCriterion!, advance(ms: number) { now += ms; },
    metrics: () => ({ peak, jobs, local, minutes: (now - start) / minute }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF',
  title: 'Resize decision shards and reclaim stalled signatures without duplicate writes',
  async run(ctx) {
    const w = world(join(ctx.universeRoot, 'burst'), 60, 8);
    const burst = await w.tick();
    const m = w.metrics();
    ctx.recorder.event('judge.shards', { ...m, shards: burst.shards, writes: w.writes.length });
    if (burst.shards?.k !== 3 || burst.shards.workers.some(row => !row.signed) || m.peak <= 4 ||
        m.minutes > 60 || w.writes.length !== 60 || new Set(w.writes).size !== 60 || burst.signed.length !== 60 ||
        m.local || w.fleet.some(b => !b.jobs[0]?.startsWith('e4-evidence/')))
      return simWorldFailure('Expected 3 active shards, 60 unique signs within one hour and desk-only E4. ' + JSON.stringify({ m, shards: burst.shards }));
    const idle = await world(join(ctx.universeRoot, 'idle'), 0, 0).tick();
    if (idle.shards?.k !== 1 || idle.shards.demand || idle.desk?.submitted) return simWorldFailure('Idle tick did not drain to one worker');
    const { kMax, perShard, ttlMin } = shardPolicy();
    const spike = await w.tick({}, Array.from({ length: kMax * perShard + 1 }, (_, i) => ({ id: 'WAIT-' + i, status: 'yellow' as const, evidence: '' })));
    if (spike.shards?.k !== kMax) return simWorldFailure('Spike exceeded or missed the shard guard');

    // Suspend the first worker inside its assessment. A second tick must wait for
    // expiry. Resume the old worker against its stale local checklist after takeover.
    const stalled = world(join(ctx.universeRoot, 'reclaim'), 1, 0);
    const snapshot = [...stalled.cells.values()][0]!;
    let resume!: () => void;
    const pause = new Promise<void>(resolve => { resume = resolve; });
    const backlog = Array.from({ length: perShard }, (_, i) => ({ id: 'HOLD-' + i, status: 'yellow', evidence: '' }));
    const old = stalled.tick({ readCell: id => id === snapshot.id ? snapshot : null,
      judgeCriterion: async input => { await pause; return stalled.judge(input); } }, [snapshot, ...backlog]);
    await new Promise<void>(resolve => setImmediate(resolve));
    const busy = await stalled.tick();
    stalled.advance(ttlMin * minute);
    const replacement = await stalled.tick();
    const completedAt = new Date(start + stalled.metrics().minutes * minute).toISOString();
    const takeover = stalled.memory.readState();
    resume();
    const late = await old;
    ctx.recorder.event('judge.reclaim', { busy: busy.shards, replacement: replacement.shards, late: late.shards, writes: stalled.writes });
    if (busy.shards?.workers[0]?.busy !== 1 || busy.signed.length || replacement.signed[0] !== snapshot.id ||
        late.shards?.workers[1]?.lost !== 1 || replacement.shards?.workers[0]?.signed !== 1 || stalled.writes.length !== 1)
      return simWorldFailure('Lost lease allowed a write or prevented takeover. ' + JSON.stringify({ busy: busy.shards, replacement: replacement.shards, late: late.shards }));
    const id = snapshot.id;
    const final = stalled.memory.readState();
    const fp = takeover.signedFp?.[id];
    stalled.cells.set(id, { ...snapshot, updatedBy: 'SIM' });
    await stalled.tick();
    const reverted = stalled.memory.readState();
    ctx.recorder.event('judge.revert', { signed: final.signed[id], fp: final.signedFp?.[id], veto: reverted.vetoFp?.[id], writes: stalled.writes.length });
    if (!fp || takeover.signed[id] !== completedAt || final.signed[id] !== completedAt || final.signedFp?.[id] !== fp ||
        !reverted.reversed[id] || reverted.vetoFp?.[id] !== 'undo:["#43000@000000000000 43000-000000000000-sim focused 1/0",""]' || stalled.writes.length !== 1 ||
        !stalled.memory.lessons().some(l => l.cell === id))
      return simWorldFailure('Late tick lost the replacement signature or missed its revert. ' + JSON.stringify({ signed: final.signed, reversed: reverted.reversed, writes: stalled.writes }));
    return { ok: true };
  },
}];
