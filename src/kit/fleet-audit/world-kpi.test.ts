import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveWorldKpi } from './world-kpi.js';
import type { FleetReading } from './index.js';

const reading: FleetReading = { id: 'train-manager', l0: 'TC', trigger: null, cadenceMin: 15, level: 'live', tickAt: '2026-12-12T04:55:00Z', tickError: null, kpiState: 'ok', kpi: 1, breachSince: null, acted: 0, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0 };
test('live primary KPI uses board and historical rows, preserving unknowns', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-world-'));
  try {
    const dir = join(root, 'fed-state/snapshots'); mkdirSync(dir, { recursive: true }); mkdirSync(join(root, 'loops'));
    expect(liveWorldKpi(reading, 'TRAIN-MANAGER', root).kpiState).toBe('unknown');
    writeFileSync(join(dir, 'situation.json'), JSON.stringify({ landsPerH: 2, targets: { lands_per_hour: 20 } }));
    writeFileSync(join(root, 'loops/throughput-controller.jsonl'), '{"at":"2026-12-11T23:00:00Z","lands":2}\n');
    expect(liveWorldKpi(reading, 'TRAIN-MANAGER', root)).toMatchObject({ kpiState: 'breach', breachSince: '2026-12-11T23:00:00Z', controlKpiFalseGreen: true });
    writeFileSync(join(root, 'loops/throughput-controller.jsonl'), '{broken\n');
    expect(liveWorldKpi(reading, 'TRAIN-MANAGER', root)).toMatchObject({ kpiState: 'breach', breachSince: null });
    writeFileSync(join(dir, 'situation.json'), JSON.stringify({ landsPerH: 20, targets: { lands_per_hour: 20 } }));
    expect(liveWorldKpi({ ...reading, acted: 5 }, 'TRAIN-MANAGER', root)).toMatchObject({ kpiState: 'ok', breachSince: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
