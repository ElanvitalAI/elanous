import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './GOAL-IMMUNE-APOPTOSIS-BODY-RESET-PROOF.js';

const parent = mkdtempSync(join(tmpdir(), 'immune-body-reset-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const { receipt } = await runSimKit({
    ref: `supervisors/${scene.id}`, seeds: [1, 2], engine: 'graph', isolate: 'inline',
    parent, publish: () => null, sourceHead: null,
  });
  expect(receipt.verdict).toBe('green');
  expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 120_000);
