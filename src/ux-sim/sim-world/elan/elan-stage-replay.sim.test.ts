// DESKTOP-ELAN-STAGE — the done-when scene through the real SimKit pipeline (graph simkit-run · kernel), inline isolation
// (the pregate hosts have no unprivileged network namespace). Literals only.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const parent = mkdtempSync(join(tmpdir(), 'simkit-elan-stage-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test('KD real4 replay blooms, draws, and collapses green on two seeds (legacy and graph engines each)', async () => {
  const r = await runSimKit({ ref: 'elan/elan-stage-replay', seeds: [1, 2], isolate: 'inline', parent, publish: () => null, sourceHead: null });
  expect(r.graphStatus).toBe('done');
  expect(r.receipt.scenes).toEqual(['DESKTOP-ELAN-STAGE']);
  expect(r.receipt.verdict).toBe('green');
  expect(r.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 120_000);
