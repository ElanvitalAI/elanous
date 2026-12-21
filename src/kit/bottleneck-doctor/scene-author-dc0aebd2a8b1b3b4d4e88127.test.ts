import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger } from '../../land-graph/land-graph.js';
import { readRefusals } from '../kpi-drop/live.js';
import { MINUTE } from './index.js';
import { loadDoctor } from './live.js';

test('doctor refusal window includes both endpoints and excludes the next tick', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-window-'));
  try {
    const window = loadDoctor().policy.max_fact_age_min;
    const now = Date.now();
    const since = now - window * MINUTE;
    for (const [at, cls] of [[since - 1, 'merge-conflict'], [since, 'ratchet-preflight'],
      [now, 'ratchet-preflight'], [now + 1, 'merge-conflict']] as const) {
      appendLedger(root, { event: 'refused', cls, at: new Date(at).toISOString(), mode: 'live', pr: 1, head: cls });
    }
    expect(readRefusals(root, now, window)).toEqual([{ cls: 'ratchet-preflight' }, { cls: 'ratchet-preflight' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
