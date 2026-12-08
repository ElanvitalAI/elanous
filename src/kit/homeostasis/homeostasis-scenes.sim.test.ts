// fed/HOMEOSTASIS through the same pack runner the weekly drill uses (`eln --test sim run --pack homeostasis`) — every scene PASS.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimRegressionPack } from '../../ux-sim/sim-world/daily-regression/pack.js';

  test('homeostasis pack: S1–S7 · E1–E10 · RX1–RX4 · MF1–MF6 · GR1 · SH1–SH3 · RUN1 all PASS', async () => {
  const root = mkdtempSync(join(tmpdir(), 'homeo-pack-'));
  const prev = process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY; process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = '1';
  try {
    const r = await runSimRegressionPack({ pack: 'homeostasis', stateRoot: root, runId: 'test' });
    expect(r.rows.map(row => `${row.id} ${row.verdict}${row.detail ? ` ${row.detail}` : ''}`)).toEqual(
      ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10', 'RX1', 'RX2', 'RX4', 'MF1', 'MF2', 'MF3', 'MF4', 'MF5', 'MF6', 'GR1', 'SH1', 'SH2', 'SH3', 'RUN1', 'RX3'].map(id => `${id} PASS`));
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY; else process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = prev;
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
