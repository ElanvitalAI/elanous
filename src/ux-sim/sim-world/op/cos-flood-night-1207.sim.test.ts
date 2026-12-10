import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { floodFailures, runFloodNight } from './cos-flood-night-1207.js';

test('S0 and E1 reproduce the OP flood, repeated prescription and owner SLA', () => {
  expect(floodFailures(runFloodNight())).toEqual([]);
});

test('S0 writes the OP and owner inboxes and accounts for all 35 inputs in the intake ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-flood-'));
  try {
    const scene = runFloodNight(root);
    expect(floodFailures(scene)).toEqual([]);
    expect(scene.delivery).toEqual({ op: 2, owner: 7, ledger: 35, incidents: 4 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
