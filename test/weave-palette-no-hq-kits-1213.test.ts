import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../src/ux-sim/sim-world/recorder.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/ops/weave-palette-no-hq-kits-1213.js';
import { runSimKit } from '../src/ux-sim/simkit/run.js';

const parent = mkdtempSync(join(tmpdir(), 'palette-1213-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test('injected read failure is recorded and a restarted process re-reads both palettes', async () => {
  const recDir = join(parent, 'rec');
  const recorder = createSimWorldRecorder({ dir: recDir, world: 'ops', scenario: 'WEAVE-PALETTE-NO-HQ-KITS-1213', engine: 'graph', seed: 1 });
  const verdict = await simWorldScenarios[0]!.run({ world: 'ops', universeRoot: parent, seed: 1, engine: 'graph', scenarioId: 'WEAVE-PALETTE-NO-HQ-KITS-1213', recorder, random: () => 0.5, device: <T>(id: string): T => { throw new Error(id); } });
  expect(verdict).toEqual({ ok: true });
  recorder.finalize({ world: 'ops', scenario: 'WEAVE-PALETTE-NO-HQ-KITS-1213', engine: 'graph', seed: 1, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null });
  const events = readFileSync(join(recDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(events.find(e => e.kind === 'graph.palette-list-failure')?.data).toEqual({ injected: true, failure: 'Graph kinds (workflow): HTTP 503' });
  const restarted = events.find(e => e.kind === 'graph.palette-restart')?.data;
  expect(restarted.exitCode).toBe(0);
  expect(restarted.restarted.fresh.kits).toEqual({ workflow: [], harness: [] });
  expect(restarted.restarted.fresh.hqCards).toEqual([]);
  expect(restarted.restarted.hq.kits.workflow).toHaveLength(12);
  expect(restarted.restarted.hq.kits.harness).toHaveLength(12);
  expect(restarted.restarted.hq.hqCards).toHaveLength(7);
});

test('the isolated SimKit pack passes', async () => {
  const res = await runSimKit({ ref: 'ops/WEAVE-PALETTE-NO-HQ-KITS-1213', cell: 'WEAVE-PALETTE-NO-HQ-KITS-1213', seeds: [1], engine: 'graph', isolate: 'inline', parent, publish: () => null, sourceHead: null });
  expect(res.graphStatus).toBe('done');
  expect(res.receipt.verdict).toBe('green');
  expect(res.receipt.totals).toMatchObject({ runs: 1, pass: 1, xfail: 0, failures: 0 });
});
