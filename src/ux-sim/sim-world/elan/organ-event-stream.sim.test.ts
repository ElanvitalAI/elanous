// ELAN-ORGAN-EVENT-STREAM through the production SimKit pipeline.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const parent = mkdtempSync(join(tmpdir(), 'simkit-organ-event-stream-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test('the organ event stream reaches the demonstration and Watch on two seeds', async () => {
  const r = await runSimKit({ ref: 'elan/organ-event-stream', seeds: [1, 2], isolate: 'inline', parent, publish: () => null, sourceHead: null });
  if (r.graphStatus !== 'done') console.error([...r.receipt.events, ...r.receipt.why].join('\n'));
  expect(r.graphStatus).toBe('done');
  expect(r.receipt.scenes).toEqual(['ELAN-ORGAN-EVENT-STREAM']);
  expect(r.receipt.verdict).toBe('green');
  expect(r.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 120_000);
