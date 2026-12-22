import { expect, test } from 'bun:test';
import { readSimWorldExpectTable } from '../expect-load.js';
import { join } from 'node:path';
import { bodyFactFromYaml } from '../../../worker/fleet-pool.js';
import { parseSubagentMemoryPolicy } from '../../../worker/fleet-memory-admit.js';
import { simWorldScenarios } from './subagent-fleet-memory-admit.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries[`elan-organ/${scene.id}`]?.expect).toBe('green');
  expect(await scene.run({ recorder: { event() {}, step() {} } } as never)).toEqual({ ok: true });
});

test('live join parser preserves measured RSS and policy clamps on read', () => {
  const errors: string[] = [];
  const fact = bodyFactFromYaml({ id: 'fixture-body', host: 'fixture-host', kind: 'in-process', rss_by_level: { L1: { rssMb: 600, at: 1000 } } }, 'fixture', errors);
  expect(errors).toEqual([]);
  expect(fact.rssByLevel?.L1).toEqual({ rssMb: 600, at: 1000 });
  const policy = parseSubagentMemoryPolicy({ headroom_ratio: 2, sample_max_age_s: -1, missing_rss_mb: { L0: -1, L1: 900, L2a: 900, L2b: 2048, L3: 2048 } });
  expect([policy.headroomRatio, policy.sampleMaxAgeMs, policy.missingRssMb.L0]).toEqual([1, 0, 1]);
  expect(() => parseSubagentMemoryPolicy({})).toThrow('finite policy values required');
});
