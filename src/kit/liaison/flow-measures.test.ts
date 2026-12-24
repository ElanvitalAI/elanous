import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPrescriptionLatency } from './flow-measures.js';

test('prescription KPI preserves latency and counts recovery outcomes, including without consumption', () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-kpi-'));
  const home = join(root, 'coord-homeostasis');
  mkdirSync(home);
  const write = (file: string, rows: object[]) => writeFileSync(join(home, file), rows.map(r => JSON.stringify(r)).join('\n'));
  const now = Date.parse('2026-12-21T00:10:00Z');
  try {
    write('prescriptions.jsonl', [
      { finding: 'a', openedAt: '2026-12-21T00:00:00Z', at: '2026-12-21T00:00:00Z', state: 'open' },
      { finding: 'a', openedAt: '2026-12-21T00:00:00Z', at: '2026-12-21T00:05:00Z', state: 'verified' },
      { finding: 'b', openedAt: '2026-12-21T00:00:00Z', at: '2026-12-21T00:05:00Z', state: 'self-healed' },
      { finding: 'c', openedAt: '2026-12-21T00:00:00Z', at: '2026-12-21T00:05:00Z', state: 'self-healed' },
      { finding: 'old', at: '2026-12-20T20:00:00Z', state: 'self-healed' },
    ]);
    expect(readPrescriptionLatency(root, now)).toEqual({ p50Min: null, verified: 1, selfHealed: 2 });
    write('prescriptions-consumed.jsonl', [{ finding: 'a', executed: true, at: '2026-12-21T00:05:00Z' }]);
    expect(readPrescriptionLatency(root, now)).toEqual({ p50Min: 5, verified: 1, selfHealed: 2 });
    write('prescriptions.jsonl', [{ finding: 'b', openedAt: '2026-12-21T00:00:00Z', at: '2026-12-21T00:05:00Z', state: 'self-healed' }]);
    expect(readPrescriptionLatency(root, now)).toEqual({ p50Min: null, verified: 0, selfHealed: 1 });
    writeFileSync(join(home, 'prescriptions-consumed.jsonl'), '{broken');
    expect(readPrescriptionLatency(root, now)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
