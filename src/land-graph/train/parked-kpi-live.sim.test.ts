import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePaths, livePorts } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { lastTimedParks, serveQueue, trainParkedKpiPath, type QueueLine, type TrainParkedKpi } from './queue.js';

test('the serve graph writes the parked-car age/reason KPI while the car stands parked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-parked-kpi-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    const head = 'a'.repeat(40);
    // Parked at the sim clock's zero and held far past the horizon; the serve is stopped while it still stands,
    // the way a desk reads it mid-park — the KPI must say the age as it is and the reason as it is, every tick.
    const ledger = JSON.stringify({ event: 'train.parked', pr: 101, head, why: 'hold: transient', until: '1970-01-01T01:00:00.000Z', at: '1970-01-01T00:00:00.000Z' }) + '\n';
    let lines: QueueLine[] = [{ pr: 101, note: 'parked: transient' }];
    let now = 0;
    const kpi: TrainParkedKpi[] = [];
    await serveQueue({
      queue: { read: () => lines, take: prs => { lines = lines.filter(q => !prs.includes(q.pr)); }, requeue: rows => { lines = [...rows, ...lines]; } },
      recentTimedParks: () => lastTimedParks(ledger),
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: async () => { throw new Error('a car that stands parked must not run a train'); },
      ledger: () => {}, now: () => now, wait: async () => { now += 1000; },
      stop: () => kpi.length >= 4,
      asides: ports.asides, parkedKpi: s => { kpi.push(s); ports.parkedKpi(s); },
    }, { ...policy, intake: { ...policy.intake, workers: 1, idleSec: 1 } });
    expect(kpi[0]).toEqual({ at: '1970-01-01T00:00:00.000Z', cars: [{ pr: 101, ageMs: 0, why: 'transient' }] });
    expect(kpi.find(s => s.cars.some(c => c.ageMs === 1000))).toBeDefined(); // the age is fresh every time it stands
    expect(JSON.parse(readFileSync(trainParkedKpiPath(root), 'utf8'))).toEqual(kpi[kpi.length - 1]); // the live file is the last state, atomically written
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a serve with nothing parked writes the KPI as an empty desk, not a missing file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-parked-kpi-empty-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    await serveQueue({
      queue: { read: () => [], take: () => {}, requeue: () => {} },
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('empty queue must not run a train'); },
      ledger: () => {}, wait: async () => {}, stop: () => true,
      now: () => 0, asides: ports.asides, parkedKpi: ports.parkedKpi,
    }, policy);
    expect(JSON.parse(readFileSync(trainParkedKpiPath(root), 'utf8'))).toEqual({ at: '1970-01-01T00:00:00.000Z', cars: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
