import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RECOVERY-TRIAGE-DESK-PROOF.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { failureNumbers } from '../../../kit/failure-inbox/numbers.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger, nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';

test('RECOVERY helpers triage five concurrent failures', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('postland green suppresses a delayed or queued repair and council counts one closure', async () => {
  for (const busy of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'postland-scene-'));
    try {
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const head = 'a'.repeat(40), lock = join(dir, 'conductor.lock');
      let now = Date.now();
      const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => new Date(now));
      if (busy) writeJsonAtomic(lock, { run: 'busy', at: new Date(now).toISOString() });
      await gate.measured(head, { rc: 1, out: 'RATCHET_TEST (fail) lost write [3ms]' });
      expect(failures(root)[0]?.kind).toBe('main-red');
      now += 60_000;
      await gate.measured(head, { rc: 0, out: '' });
      if (busy) unlinkSync(lock);
      await sweepFailures(root, now);
      expect(failures(root)[0]?.proof).toBe('test green ' + head);
      expect(Object.values(readLedger({ dir }).goals).map(g => g.status)).toEqual(busy ? [] : ['done']);
      for (const by of ['A', 'B']) await submitFailure('worker lost', { kind: 'loop', by }, root, now);
      expect(failureNumbers(root, now)).toMatchObject({ failure_close_p50_min: 1, failure_duplicate_merge_rate: 1 / 3,
        line: expect.stringContaining('failures · open 1 · oldest 0m · closed/h 1') });
      expect(failureNumbers(root, now + 5 * 3_600_000).failure_open_over_4h).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 30000);

test('a green main test returns a measured fleet receipt without a PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-scene-'));
  try {
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ticket = await submitFailure('fixture.test.ts', { kind: 'test', goalId: 'FU-MAIN-FIXTURE' }, root);
    const { deps, launches } = placeRepair(dir, 'fixture', new Date());
    expect(launches).toHaveLength(1);
    expect(launches[0]).toContain('pr=none test-green');
    const sha = 'f'.repeat(40);
    nodeHarvest({ ...deps, ports: { ...deps.ports, readMission: () => ({ status: 'done', testedGreen: true,
      summary: `CHILD_RESULT ${ticket.goalId} pr=none test-green ${sha} 3 pass 0 fail` }) } });
    await sweepFailures(root);
    expect(failures(root)[0]?.launched).toBeGreaterThanOrEqual(ticket.submitted);
    expect(failures(root)[0]?.proof).toBe('test green ' + sha + ' 3 pass 0 fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('an unavailable QUICK door retries, escalates and launches structural recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'retry-scene-'));
  try {
    const now = Date.now();
    await submitFailure('Gate hosts down', { kind: 'other' }, root, now); // unclassified software path; typed host reports belong to HEAL
    const unavailable = { act: async () => { throw Error('No capacity'); } };
    await sweepFailures(root, now, unavailable);
    expect(failures(root)[0]).toMatchObject({ verdict: 'QUICK', error: 'Error: No capacity' });
    await sweepFailures(root, now + 15 * 60000, unavailable);
    const row = failures(root)[0]!;
    expect(row.verdict).toBe('BOTH');
    expect(row.cell).toBeTruthy();
    expect(row.escalated).toBeTruthy();
    expect(failureNumbers(root, now + 16 * 60000).failure_quick_min).toBe(16);
    await sweepFailures(root, now + 17 * 60000, { act: async () => 'host ready fixture' });
    expect(failures(root)[0]?.quick).toBe(now + 17 * 60000);
    expect(failures(root)[0]?.closed).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('typed infrastructure intakes route to HEAL without launching software repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-routing-'));
  try {
    for (const kind of ['host', 'disk', 'vm', 'spot', 'brain-login'] as const)
      await submitFailure('Synthetic capability failure', { kind, ref: 'synthetic-worker' }, root);
    let called = false;
    await sweepFailures(root, Date.now(), { brain: async () => { called = true; return ''; },
      act: async () => { called = true; return ''; } });
    expect(called).toBe(false);
    expect(failures(root).map(r => [r.owner, r.status])).toEqual(Array.from({ length: 5 }, () => ['HEAL', 'routed']));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
