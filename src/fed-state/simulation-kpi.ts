// ELAN-SIM-KPI-OPS — retained policy gate steps and the saved HQ pack (eln sim elan --json receipts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pregateLaneDir, scanRecentPregateReceipts } from '../kit/receipt/index.js';
import type { ElanSimReceipt } from '../ux-sim/elan-sim/run.js';

function expectationRate(root: string): number | null {
  try {
    const receipts: ElanSimReceipt[] = JSON.parse(readFileSync(join(root, 'elan-sim', 'hq-regression.json'), 'utf8'));
    let passed = 0, total = 0;
    for (const r of receipts) {
      if (r?.schema !== 'elan-sim-receipt@1' || !['pass', 'fail', 'known-defect'].includes(r.verdict) || !Array.isArray(r.expect)) continue;
      for (const row of r.expect) {
        if (typeof row?.pass !== 'boolean') continue;
        total++;
        if (row.pass) passed++;
      }
    }
    return total ? Math.round(100 * passed / total) : null;
  } catch { return null; }
}

export function simulationKpi(root: string, seatState: string, nowMs: number, maxAgeMs: number) {
  const latest = new Map<number, { at: number; pass: boolean }>();
  const caught = new Set<string>();
  for (const lane of ['PREGATE-GREEN', 'PREGATE-RED'] as const) {
    const dir = pregateLaneDir(lane, seatState);
    try {
      for (const r of scanRecentPregateReceipts(dir, { nowMs, maxAgeMs })) {
        if (r.atMs > nowMs) continue;
        try {
          const { steps } = JSON.parse(readFileSync(join(r.dir, 'receipt.json'), 'utf8'));
          const gate = steps?.find((s: { name?: string }) => s?.name === 'elan-policy-scenes');
          // Exit 2 is infrastructure/unsupported, not a detected incident.
          if (gate?.exit !== 0 && gate?.exit !== 1) continue;
          if (gate.exit === 1) caught.add(`${r.pr}:${r.head12}`);
          if ((latest.get(r.pr)?.at ?? -1) < r.atMs) latest.set(r.pr, { at: r.atMs, pass: gate.exit === 0 });
        } catch { /* a receipt may have rotated since the scan */ }
      }
    } catch { /* missing lane */ }
  }
  const passes = [...latest.values()].filter(r => r.pass).length;
  return {
    gatePassPct: latest.size ? Math.round(100 * passes / latest.size) : null,
    caught: latest.size ? caught.size : null,
    expectationPassPct: expectationRate(root),
  };
}
