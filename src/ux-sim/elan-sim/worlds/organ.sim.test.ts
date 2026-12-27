import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as repair47621Scenarios } from '../../sim-world/supervisors/goal-land-repair-47621-proof.js';
import { defaultScenes, runElanSimScene } from '../run.js';
import { parseElanSimScene } from '../scene.js';
import { writeFileSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';

const source = readFileSync(defaultScenes('organ:event-prep')[0]!, 'utf8');

test('organ scenes reject path traversal and unknown task roles', async () => {
  expect(parseElanSimScene(source.replace('organ:event-prep', 'organ:../event-prep')).scene).toBeNull();
  const invalid = parseElanSimScene(source.replace('role: mice', 'role: unknown')).scene!;
  expect((await runElanSimScene(invalid)).verdict).toBe('error');
});

test('organ behavior row missing is unresolved, never passed', async () => {
  const scene = parseElanSimScene(source)!.scene!;
  const receipt = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'behavior', row: 'missing-row' }] });
  expect(receipt.verdict).toBe('fail');
  expect(receipt.expect[0]?.pass).toBe(false);
  expect(receipt.expect[0]?.why).toContain('미정');
}, 30000);

test('organ CLI reports a wrong expectation with exit 1', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-wrong-'));
  try {
    const file = join(root, 'scene.yaml');
    writeFileSync(file, source.replace('row: organ.formed, count: 1', 'row: organ.formed, count: 2'));
    const result = await simCli(['sim', 'elan', 'organ:event-prep', '--scene', file, '--json'], {
      mode: 'spawn', allowPaths: [['sim', 'elan']], timeoutMs: 60000,
    });
    expect(result.exitCode).toBe(1);
    const receipts = JSON.parse(result.stdout);
    expect(receipts[0].verdict).toBe('fail');
    expect(receipts[0].totals.expectFail).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('organ receipt ticks preserve the stage prefix and detect a failed final package check', async () => {
  const scene = parseElanSimScene(source).scene!;
  const receipt = await runElanSimScene(scene);
  expect(receipt.verdict).toBe('pass');
  expect(receipt.ticks.at(-1)?.kpi).toEqual({ name: 'unitsDone', value: 3, ok: true });
  const prefix = await runElanSimScene(scene, { ticks: 2 });
  expect(prefix.ticks.map(t => t.judgement)).toEqual(['goal.received', 'organ.formed']);
  expect(prefix.verdict).toBe('fail');
  const mismatch = parseElanSimScene(source.replace('9000000, weeks: 4', '9000000, weeks: 5')).scene!;
  const failed = await runElanSimScene(mismatch);
  expect(failed.verdict).toBe('fail');
  expect(failed.ticks.flatMap(t => t.refused)).toContain('Schedule weeks check failed.');
}, 30000);

test('GOAL-LAND-REPAIR-47621-PROOF runs the organ lifecycle and empty-member guard', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'organ-proof-'));
  try {
    const events: string[] = [];
    const result = await repair47621Scenarios[0]!.run({
      universeRoot,
      recorder: { event: (type: string) => events.push(type) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['organ.receipt', 'organ.empty', 'land.repair.proof']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
