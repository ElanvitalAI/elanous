import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { policiesDir } from '../../kit/ops-values/reader.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickRailWatch } from '../rail-watch.js';
import { tickRailStallIncident } from './rail-stall-incident.js';
import { loadIncidentPolicy, readIncidents } from '../../kit/incident/index.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
test('rail stall reads policies from the runtime root and fails on missing policies', () => {
  const source = policiesDir();
  const root = mkdtempSync(join(tmpdir(), 'rail-stall-runtime-')); roots.push(root);
  const dest = join(root, 'graphs', 'policies'); mkdirSync(dest, { recursive: true });
  for (const name of ['ops-values.yaml', 'land-train.yaml']) copyFileSync(join(source, name), join(dest, name));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const run = () => tickRailStallIncident(root, new Date('2026-12-10T11:18:00Z'));
    expect(run).toThrow();
    for (const name of ['rail-canary.yaml', 'land-train.yaml']) copyFileSync(join(source, name), join(dest, name));
    expect(run).toThrow();
    copyFileSync(join(source, 'stage-capacity.yaml'), join(dest, 'stage-capacity.yaml'));
    expect(run()).toEqual({ train: null, land: null, incident: null });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
  }
});

test('rail watch merges train and land stalls into one P0 and preserves unknown readings', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-stall-')); roots.push(root);
  const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-10T11:18:00Z');
  const at = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const train = (value: string) => writeFileSync(join(dir, 'train.jsonl'), value);
  const land = (value: string) => writeFileSync(join(dir, 'fired.json'), value);
  const incidents = () => readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! });
  const run = () => tickRailWatch({ stateRoot: root, now: () => now, installedSha: () => null, runSmokes: () => [], landedBetween: () => null, post: () => {}, recipients: [], landingStall: t => { tickRailStallIncident(root, t); } });
  train(JSON.stringify({ at: at(15) }) + '\n'); land(JSON.stringify({ progressAt: at(1) })); run(); expect(incidents()).toHaveLength(0);
  train(JSON.stringify({ at: at(15.001) }) + '\n'); run(); run();
  expect(incidents().map(i => [i.key, i.meta.severity, i.owner])).toEqual([['land-tick-age', 'P0', 'TRAIN-MANAGER']]);
  train(JSON.stringify({ at: at(1) }) + '\n'); land(JSON.stringify({ progressAt: at(26) })); run();
  expect(incidents().map(i => i.key)).toEqual(['land-tick-age']);
  train('{broken'); land('{}');
  expect(tickRailStallIncident(root, now)).toEqual({ train: null, land: null, incident: null });
  expect(incidents()).toHaveLength(1);
});
