import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-ABB679B6D0F411D5879D-PROOF',
  title: 'The registered legacy train reader scenario remains green',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'train-reader-proof-'));
    try {
      const result = await runSimWorlds({ worldId: 'land', seed: 1, engine: 'legacy', only: 'TRAIN-KEEPS-ONE-READER-OPEN', stateRoot, runId: 'train-reader-proof', expectBaseFile: null, isolate: 'inline' });
      const rows = result.scenarios;
      if (!result.ok || rows.length !== 1 || rows[0]?.engine !== 'legacy' || rows[0]?.verdict !== 'pass' || rows[0]?.observedReason !== null) return simWorldFailure(`train reader scenario failed: ${JSON.stringify(rows)}`, 'train-reader');
      ctx.recorder.event('train-reader-proof', { scenario: 'TRAIN-KEEPS-ONE-READER-OPEN', verdict: 'pass' });
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
