import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './capsule-union-accept.js';

test('registered union acceptance scenes run with pinned expectations', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-accept-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
        publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n') || JSON.stringify(result.receipt)).toBe('green');
      expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);

test('live entry dry-run plans without spawning; policy refuses live dispatch', async () => {
  const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: String(i), role, goal: 'Synthetic change' }));
  const plan = () => ({ policy: { ...unionImplPolicy(), live_enabled: false }, hosts: [] as string[] });
  const result = await liveUnionImplementation('', 'fixture', undefined, '', { dryRun: true, units }, plan);
  expect(result).toMatchObject({ ok: true, dryRun: true, hosts: [], slices: units });
  await expect(liveUnionImplementation('', 'fixture', undefined, '', { units }, plan)).rejects.toThrow('disabled by policy');
});
