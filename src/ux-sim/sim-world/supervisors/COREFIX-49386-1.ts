import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export async function probe(root: string, id: string, receipt: Record<string, unknown>) {
  const version = '0.4.23', now = new Date('2026-12-23T12:00:00Z');
  const prepDir = join(root, 'prepared');
  const planOptions = { instanceRoot: root, railHqHost: null, pregateHosts: [] };
  const state = createRun(root, { version, quick: true, prepDir, clock: {
    rehearsalAt: '2026-12-22T00:00:00Z', cutAt: '2026-12-22T12:00:00Z', publishAt: now.toISOString(),
  } }, now, planOptions);
  for (const step of Object.values(state.steps)) step.status = 'done';
  state.steps[id] = { status: 'running', pid: process.pid };
  saveRun(root, state);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'cut.sha'), 'a'.repeat(40));
  const logs = join(runDir(root, version), 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, `${id}.rc`), '0');
  writeFileSync(join(logs, `${id}.receipt.json`), JSON.stringify(receipt));
  const deps: ExecDeps = { stateRoot: root, planOptions, now: () => now, mode: () => 'live',
    probes: {} as ExecDeps['probes'], detect: async () => null, alive: () => false,
    start: () => { throw new Error('unexpected spawn'); }, post: () => 'scene' };
  await tickRelease(version, deps);
  await tickRelease(version, deps);
  return { state: loadRun(root, version)!, rows: readLedger(root, version) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49386-1', title: 'Rejected Windows receipts never complete a release',
  async run({ universeRoot }) {
    for (const id of ['desktop-win-sign', 'desktop-feed-publish']) {
      const { state, rows } = await probe(join(universeRoot, id), id, {});
      assert.equal(state.steps[id]?.status, 'failed');
      assert.equal(state.done, false);
      assert.ok(rows.some(row => row.kind === 'step-failed' && row.step === id));
      assert.ok(!rows.some(row => row.kind === 'finished'));
    }
    return { ok: true };
  },
}];
