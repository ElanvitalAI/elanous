import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorOverflowFleet, elanGoalId } from './external-goal.js';

const dir = mkdtempSync(join(tmpdir(), 'conductor-failed-pr-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const readGoals = () => (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, Record<string, unknown>> }).goals;

test('replacing a failed capsule with an existing PR keeps the failed goal pinned instead of spawning another capsule', async () => {
  const id = elanGoalId('elan-recovery', 'recover-open-pr');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {
    [id]: {
      id, version: 'elan', kind: 'implement', external: true, world: 'ops', priority: 'P0',
      title: 'recover-open-pr', goal: 'recover-open-pr', done: 'PR is ready', route: 'goal',
      why: 'first capsule failed after opening a PR', status: 'failed',
      attempts: 1, // 출처: #50422 failed-goal ledger fixture
      at: '2026-12-21T12:00:00.000Z', triedHosts: [], pr: 49277,
    },
  } }));

  const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', runId: 'recovery-retry' });
  const result = await fleet.spawn({ target: 'child-harness', goal: 'recover-open-pr', owner: 'elan-recovery' } as never);

  expect(result).toMatchObject({ ok: true, driver: 'conductor', workerId: `conductor:${id}` });
  expect(await fleet.collect(`conductor:${id}`)).toMatchObject({ final: true, state: 'failed', result: { ok: false } });
  expect(readGoals()[id]).toMatchObject({ status: 'failed', pr: 49277, why: 'first capsule failed after opening a PR' });
});
