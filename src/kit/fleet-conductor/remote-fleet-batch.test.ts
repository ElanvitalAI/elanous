import { expect, test } from 'bun:test';
import { fleetUniverseCase } from '../../ux-sim/sim-world/fleet/remote-child-test-universe-6.js';
import { fleetBatchCommand, readFleetBatchExit } from './remote-fleet-batch.js';
import { readBatchScript } from './batch-read.js';
import { causeOf, loadCausePolicy } from './failure-causes.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('harvest preserves a scoped SIGKILL hint even after partial batch output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-scope-kill-'));
  writeFileSync(join(dir, 'batch.rc'), '137\n');
  writeFileSync(join(dir, 'batch.out'), 'partial output\n');
  writeFileSync(join(dir, 'batch.err'), 'ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL: body killed in limited scope; resource limit or external SIGKILL\n');
  const result = spawnSync('sh', ['-c', readBatchScript(dir, 'test-batch')], { cwd: dir, encoding: 'utf8' });
  expect(result.status).toBe(0);
  const outcome = readFleetBatchExit(result.stdout);
  expect(typeof outcome).toBe('object');
  if (typeof outcome === 'string') throw new Error('expected failure outcome');
  expect(outcome.died).toContain('ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL');
  expect(causeOf({ class: 'lost', reason: outcome.died }, loadCausePolicy()).cause).toBe('body-resource-limit-or-sigkill');
});

test('an ordinary exit 137 is not attributed to a scope', () => {
  expect(readFleetBatchExit('FLEET_BATCH_EXIT 137\nother failure')).not.toEqual(
    expect.objectContaining({ died: expect.stringContaining('ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL') }),
  );
});

test('a remote test batch starts with the inherited tree and isolated state', () => {
  const command = fleetBatchCommand({
    universe: { stamp: { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40),
      patchHash: null, patchBytes: 0, configDirId: 'fixture', stateRootName: 'rtu-test-fixture' }, patch: null },
    workDir: '/fixture/batch', runId: 'fixture',
  });
  expect(command.slice(0, 4)).toEqual(['bun', '$TREE/bin/elanous.mjs', '--config-dir', '$STATE']);
});

for (const kind of ['test', 'sim', 'prod'] as const) {
  for (const size of [0, 3, 128]) {
    test(`${kind} parent dispatches ${size} goals and reconciles every child record`, () => {
      fleetUniverseCase(kind, size, () => {});
    }, 20_000);
  }
}
