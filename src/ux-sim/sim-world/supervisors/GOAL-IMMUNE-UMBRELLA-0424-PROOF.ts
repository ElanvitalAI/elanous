import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { proveGapLoop } from './GOAL-HEAL-GAP-LOOP-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-UMBRELLA-0424-PROOF',
  title: 'Immune umbrella names existing owners and replays measured HEAL recovery',
  async run() {
    const path = resolve(import.meta.dir, '../../../../docs/conductor/FEDERATION-IMMUNE-LIVE.md');
    const memo = readFileSync(path, 'utf8').split('## 11. 0.4.24 Immune A umbrella')[1];
    assert(memo, 'Missing 0.4.24 umbrella memo');
    for (const cell of ['RUN-DOCTOR-NO-FLAP', 'HOST-LIVENESS-RECONCILE',
      'IMMUNE-RECOVERY-TRIAGE-ROUTE-V2', 'CEO-NOTIFY-NOISE-FLOOR']) {
      assert(memo.split('\n').some(line => line.startsWith('|') && line.includes(cell)), `Missing owner pair: ${cell}`);
    }
    for (const link of memo.matchAll(/\]\((\.\.\/[^)]+)\)/gu)) {
      assert(existsSync(resolve(dirname(path), link[1]!)), `Broken source: ${link[1]}`);
    }
    const root = mkdtempSync(join(tmpdir(), 'immune-umbrella-0424-'));
    try {
      const observed = await proveGapLoop(root);
      assert(observed.ok, 'Expected runtime repair, residual HEAL handoff and measured disk recovery');
    } finally { rmSync(root, { recursive: true, force: true }); }
    return { ok: true };
  },
}];
