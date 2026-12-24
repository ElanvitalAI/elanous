import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { councilReadings, world } from '../../ux-sim/sim-world/supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF.js';
import { councilHome, liveIo, runCouncilNode } from './node.js';

test('the council node carries the measured launcher jam to FLEET-LEAD in its minutes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'council-launcher-'));
  try {
    const now = Date.now(), at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const dir = join(root, 'graph-runs/fleet-conductor'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'round.json'), JSON.stringify({ status: 'done', startedAt: at(26), nodes: [
      { nodeId: 'read', startedAt: at(26), endedAt: at(14) },
      { nodeId: 'place', startedAt: at(14), endedAt: at(2), output: JSON.stringify({ goals: 0, left: 281 }) },
    ] }));
    mkdirSync(join(root, 'stage-capacity'), { recursive: true });
    const hands = { id: 'hands', label: 'hands', owner: 'DSP', lever: 'dsp-reassign', red: true, below: true, value: 8, target: 22, queue: 2000, queueNeed: 5, queueAgeMin: 30, starved: false, why: '8 of 22', action: 'dsp-reassign' };
    writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({ at: at(0), verdict: { front: 'hands' }, organs: [], requests: [], rates: {}, aux: {}, stages: [hands] }));
    writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
    writeFileSync(join(root, 'board.json'), JSON.stringify([world(1), world(1)]));
    let cause = '', orders = 0;
    const io = { ...liveIo, now: () => now, post: () => {}, capacity: () => [], acts: (r: string, n: number, acting?: boolean) => ({
      ...liveIo.acts!(r, n, acting), said: () => [], setBack: async () => new Map<string, string>(),
      order: () => { orders++; }, cell: (_s: unknown, _t: unknown, why?: string) => { cause = why ?? ''; return { id: 'REPAIR-1', taken: false }; }, taken: () => false,
    }) };
    const outputs: Record<string, Record<string, unknown>> = {};
    const context = { runId: 'launcher', input: { vars: { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, 'board.json') } }, outputs };
    for (const operation of ['gather', 'board', 'board-recheck', 'review', 'prescribe', 'core4', 'minutes']) {
      const result = await runCouncilNode({ ...context, nodeInput: { operation } } as never, io);
      expect(result.outcome).toBe('ok'); outputs[operation] = result as Record<string, unknown>;
    }
    const minute = JSON.parse(readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim());
    expect(cause).toBe('the launcher put out 0 goals in 30 min with 281 waiting and was busy 24 of them: read 12 min, place 12 min');
    expect(orders).toBe(0);
    expect(minute.acts[0]).toMatchObject({ stage: 'hands', owner: 'FLEET-LEAD', kind: 'cell', act: 'REPAIR-1' });
    expect(JSON.stringify(minute)).toContain('FLEET-LEAD');
    expect(JSON.stringify(minute)).toContain(cause);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
