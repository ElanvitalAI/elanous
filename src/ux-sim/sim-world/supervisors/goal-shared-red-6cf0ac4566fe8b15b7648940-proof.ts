// Exercise the fleet batch with the state directory itself reached through a symlink.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLadderBatch } from '../fleet/capsule-isolation-ladder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6CF0AC4566FE8B15B7648940-PROOF',
  title: 'Capsule ladder preserves state through a symlinked root',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ladder');
    mkdirSync(join(root, 'shared'), { recursive: true });
    symlinkSync(join(root, 'shared'), join(root, 'state'), 'dir');
    writeFileSync(join(root, 'shared', 'unrelated.txt'), 'keep this change');
    const result = await runLadderBatch(root, [
      { id: 'first', goal: 'Analyze first item. [write artifact]', verb: 'make' },
      { id: 'second', goal: 'Analyze second item. [write artifact]', verb: 'make' },
      { id: 'restricted', goal: 'Execute restricted item.', verb: 'execute' },
    ], () => undefined);
    const states = result.result.envelopes.map(e => e.state);
    const levels = result.rows.filter(row => !row.kind).map(row => row.level);
    const unrelated = readFileSync(join(root, 'shared', 'unrelated.txt'), 'utf8');
    ctx.recorder.event('capsule-ladder-symlink', { states, levels, unrelated });
    if (JSON.stringify(states) !== JSON.stringify(['done', 'done', 'refused']) ||
        JSON.stringify(levels) !== JSON.stringify(['L2a', 'L2a', 'L3']))
      return { ok: false, diff: `symlink ladder entries: states=${JSON.stringify(states)} levels=${JSON.stringify(levels)}` };
    if (unrelated !== 'keep this change') return { ok: false, diff: 'unrelated state changed' };
    return { ok: true };
  },
}];
