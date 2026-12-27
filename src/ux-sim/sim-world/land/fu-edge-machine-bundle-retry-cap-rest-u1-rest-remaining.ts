import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineDoors } from '../../../land-graph/machine-live.js';
import { adapterJournal } from '../../../land-graph/machine-adapter-retry.js';
import { runnerJournal, type measureWindows } from '../../../land-graph/win-receipt-runner.js';
import { simWorldScenarios as fallbackFinding } from './fu-edge-machine-bundle-retry-cap-rest-c1.js';
import { simWorldScenarios as originalFindings } from './machine-bundle-retry-cap.js';
import { simWorldScenarios as handoffFinding } from './machine-bundle-retry-cap-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

/**
 * Finding inventory for MACHINE-BUNDLE-RETRY-CAP:
 *
 * - native Windows no-tests and adapter no-result cap: originalFindings
 * - durable operator handoff, interrupted reservation, and failed mail recovery: handoffFinding
 * - adapter execution failure falls back to the native Windows runner: fallbackFinding
 *
 * The three source scenes are retained as the detailed checks. This scene is the
 * shipped-entry inventory: each finding is entered through machineDoors (the
 * source scenes' checks are also run to keep their independent edge assertions).
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-U1-REST-REMAINING',
  title: 'Every machine retry-cap finding enters through the shipped machine door',
  async run(ctx) {
    const checks: Array<{ finding: string; ok: boolean }> = [];
    const runFinding = async (finding: string, scene: typeof originalFindings[number], rootName: string) => {
      const root = join(ctx.universeRoot, rootName);
      mkdirSync(root, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot: root });
      const ok = result.ok === true;
      checks.push({ finding, ok });
      assert.equal(ok, true, `${finding} detailed evidence must remain green`);
    };

    // C1 / original inventory: the retry cap must never turn no-result into a result.
    await runFinding('native Windows no-tests and adapter no-result cap', originalFindings[0]!, 'original');
    // Remaining inventory: a cap is handed off once, survives a cut, and retries mail
    // without executing the machine again.
    await runFinding('durable handoff and interrupted reservation', handoffFinding[0]!, 'handoff');
    // C1 / delivered edge: an adapter execution failure is not a success and uses the
    // shipped Windows door rather than losing the item.
    await runFinding('adapter execution failure fallback', fallbackFinding[0]!, 'fallback');

    // Independent literal checks at the real shipped entry point. These intentionally
    // do not read the result of the product code to create their expected values.
    const root = join(ctx.universeRoot, 'entry-check');
    mkdirSync(root, { recursive: true });
    const head = 'a'.repeat(40);
    const item = { key: `mac/901/${head}`, topic: 'mac', number: 901, head, files: [], title: '' };
    const count = join(root, 'adapter-calls');
    const { writeFileSync, chmodSync } = await import('node:fs');
    const { policy } = await import('../../../land-graph/machine-bundles.js');
    writeFileSync(join(root, policy.adapter), `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`);
    chmodSync(join(root, policy.adapter), 0o755);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const input = { root, repo: ctx.universeRoot, now: () => clock,
      store: { inspect: () => 'missing', decide: () => 'missing' }, hosts: () => [], open: () => [],
    } as unknown as Parameters<typeof measureWindows>[0];
    const measure = machineDoors(input).measure;
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.deepEqual(await measure('mac', [item]), {}, 'no-result is never a valid measurement');
      clock += 300_000;
    }
    assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 3, 'adapter cap is exactly three executions');
    assert.deepEqual(await measure('mac', [item]), {}, 'attempt-cap remains not-measured, not success');
    const rows = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { attempt: number; reason: string });
    assert.equal(rows.filter(row => row.reason === 'no-result').length, 3, 'all three failures are recorded');
    assert.equal(rows.filter(row => row.reason === 'no-result').at(-1)!.attempt, 3, 'the final executed attempt is the cap');
    assert.equal(rows.at(-1)!.reason, 'attempt-cap', 'the shipped entry records refusal after the cap');

    // The inventory must be complete and every finding must have a valid answer.
    assert.deepEqual(checks.map(check => check.finding), [
      'native Windows no-tests and adapter no-result cap',
      'durable handoff and interrupted reservation',
      'adapter execution failure fallback',
    ]);
    assert.deepEqual(checks.map(check => check.ok), [true, true, true]);
    assert.equal(readFileSync(runnerJournal(join(ctx.universeRoot, 'original')), 'utf8').length > 0, true, 'Windows finding has a runner receipt');
    ctx.recorder.event('machine-bundle-retry-cap-finding-inventory', {
      findings: checks.map(check => check.finding), validAnswers: 3, notMeasuredAnswers: 0,
    });
    return { ok: true };
  },
}];
