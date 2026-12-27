import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-transient-retry.js';
import { createSimWorldRecorder } from '../recorder.js';

test('transient_retry scene records same engine, retry timing and exhaustion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-transient-scene-'));
  const events: { kind: string; data: Readonly<Record<string, unknown>> }[] = [];
  const base = createSimWorldRecorder({ dir: join(root, 'records'), world: 'enterprise', scenario: 'ELAN-TRANSIENT-RETRY', seed: 1, engine: 'legacy' });
  const recorder = { ...base, event: (kind: string, data: Readonly<Record<string, unknown>> = {}) => { events.push({ kind, data }); base.event(kind, data); } };
  try {
    const result = await simWorldScenarios[0]!.run({ world: 'enterprise', scenarioId: 'ELAN-TRANSIENT-RETRY', seed: 1, engine: 'legacy', universeRoot: root, recorder, random: () => 0, device: () => { throw new Error('unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); } });
    expect(result).toEqual({ ok: true });
    const pushes = events.filter(e => e.kind === 'github.push-write');
    const retries = events.filter(e => e.kind === 'elan.organ.retry');
    expect(pushes.map(e => [e.data.status, e.data.organ])).toEqual([[503, 'subagent'], [503, 'subagent'], [503, 'subagent']]);
    expect(retries.map(e => [e.data.retry, e.data.organ])).toEqual([[1, 'subagent'], [2, 'subagent']]);
    expect(pushes.slice(1).map((e, i) => Date.parse(e.data.at as string) - Date.parse(retries[i]!.data.at as string))).toEqual([10000, 10000]);
    expect(events.filter(e => e.kind === 'retry.ledger').map(e => [e.data.state, e.data.outcome])).toEqual([['active', null], ['active', null]]);
    expect(events.find(e => e.kind === 'retry.final')?.data).toMatchObject({ outcome: 'blocked', selfDestruct: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
