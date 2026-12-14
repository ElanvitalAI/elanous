import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeLlmStateFromHq } from '../../ux-sim/sim-world/llm-route/llm-state-from-hq.js';

test('remote policy explain matches HQ guardian time, phase and L3 subscription skip', () => {
  const root = mkdtempSync(join(tmpdir(), 'llm-state-from-hq-'));
  try {
    const { at, phase, remote, remoteWroteLedger, hq, failure } = probeLlmStateFromHq(root);
    expect(remote).toEqual({ stateAt: at, phase, level: 'L3', subscriptionRoutable: false });
    expect(remote).toEqual(hq);
    expect(remoteWroteLedger).toBe(false);
    for (const row of failure()) {
      expect(row).toEqual({ stateAt: null, phase: 'normal', level: 'L0', subscriptionRoutable: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
