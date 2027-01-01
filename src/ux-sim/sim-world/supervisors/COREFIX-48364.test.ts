import { expect, test } from 'bun:test';
import { refusalFailures } from './COREFIX-48364.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the scene distinguishes a refusal from an unknown or broken subprocess', () => {
  expect(refusalFailures({ status: 1 }, { status: 1 })).toEqual([]);
  expect(refusalFailures({ status: null }, { status: 1 })).toEqual(['hand: expected exit 1 for unregistered trigger, observed null']);
  expect(refusalFailures({ status: 1 }, { status: null })).toEqual(['release: expected exit 1 for unregistered trigger, observed null']);
  expect(refusalFailures({ status: 0 }, { status: 127 })).toEqual([
    'hand: expected exit 1 for unregistered trigger, observed 0',
    'release: expected exit 1 for unregistered trigger, observed 127',
  ]);
});

test('both real release callers refuse an unregistered rail in the shipped scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'corefix-48364-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/COREFIX-48364', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['COREFIX-48364']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
