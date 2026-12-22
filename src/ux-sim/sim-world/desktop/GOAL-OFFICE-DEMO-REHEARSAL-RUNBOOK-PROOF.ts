import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { triggerOfficeRehearsal, type OfficeScenePort } from '../../../office/demo-rehearsal.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const modes = ['proof', 'run-fails', 'carrier-busy', 'secure-desktop', 'stale-receipt', 'missing-port'] as const;
export async function runOfficeProof(ctx: SimWorldScenarioContext, mode: typeof modes[number], trigger = triggerOfficeRehearsal) {
  let runs = 0, prepares = 0, releases = 0;
  const head = 'a'.repeat(40);
  const port: OfficeScenePort = { async acquire() {
    return mode === 'carrier-busy' ? null : {
      async prepare(attempt) { assert.equal(attempt, ++prepares); },
      async run(request) {
        runs++;
        return { ...request, targets: 3, virtualOffice: true,
          head: mode === 'stale-receipt' ? 'b'.repeat(40) : request.head,
          outcome: mode === 'secure-desktop' ? 'needs-human' : mode === 'run-fails' && runs === 2 ? 'fail' : 'pass',
          receiptHandle: randomUUID() };
      },
      async release() { releases++; },
    };
  } };
  // Synthetic carrier/scene events enter the SAME trigger as the operational script.
  const result = await trigger({ head, root: ctx.universeRoot, universe: 'test',
    port: mode === 'missing-port' ? undefined : port });
  const expected = mode === 'proof' ? 'pass' : mode === 'carrier-busy' ? 'reschedule'
    : mode === 'secure-desktop' ? 'needs-human' : mode === 'missing-port' ? 'blocked' : 'fail';
  assert.equal(result.status, expected);
  const count = mode === 'carrier-busy' || mode === 'missing-port' ? 0 : mode === 'secure-desktop' ? 1 : 3;
  assert.equal(runs, count);
  assert.equal(prepares, count);
  assert.equal(releases, count ? 1 : 0);
  const dir = join(ctx.universeRoot, result.seriesId);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')), result);
  for (let attempt = 1; attempt <= count; attempt++) {
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `attempt-${attempt}.json`), 'utf8')), result.rows[attempt - 1]);
  }
  assert.equal(existsSync(join(dir, `attempt-${count + 1}.json`)), false);
  if (mode === 'run-fails') assert.deepEqual(result.rows.map(row => row.reason), ['scene-confirmed', 'scene-failed', 'scene-confirmed']);
  if (mode === 'carrier-busy') assert.deepEqual(result.rows, [{ attempt: 0, status: 'reschedule', reason: 'carrier-busy' }]);
  if (mode === 'stale-receipt') assert(result.rows.every(row => row.reason === 'invalid-evidence'));
  ctx.recorder.event('office.rehearsal.receipt', { mode, status: result.status, runs, releases });
  return { ok: true as const };
}
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: mode === 'proof' ? 'GOAL-OFFICE-DEMO-REHEARSAL-RUNBOOK-PROOF' : `office-rehearsal-${mode}`,
  title: `Office scene 5 rehearsal: ${mode}`,
  run: ctx => runOfficeProof(ctx, mode),
}));
