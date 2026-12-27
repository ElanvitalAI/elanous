import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';

test('canary registration proof runs and reproduces the missing-scene error', async () => {
  const ref = resolveSimKitPackRef('supervisors/GOAL-FU-MAIN-66D9EE5758B887CC9ABA-PROOF');
  const root = mkdtempSync(join(tmpdir(), 'fu-main-66d9-'));
  try {
    const result = await runSimWorlds({ worldId: ref.world, only: ref.scenes[0]!, engine: 'legacy', seed: 1,
      stateRoot: root, expectBaseFile: null, isolate: 'inline', runId: 'canary-proof' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['GOAL-FU-MAIN-66D9EE5758B887CC9ABA-PROOF', 'pass'],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.find(event => event.kind === 'fu-main-66d9.canary')?.data).toEqual({
      ref: 'elan-organ/SUBAGENT-FLEET-CANARY-3', resolved: ['SUBAGENT-FLEET-CANARY-3'], outcome: 'pass',
      unregistered: 'simkit: elan-organ has no pack shard or scene named SUBAGENT-FLEET-CANARY-3',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
