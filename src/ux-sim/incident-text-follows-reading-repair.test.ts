import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('current reading reaches the same-tick reminder and the existing resident scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-reading-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'INCIDENT-TEXT-FOLLOWS-READING', stateRoot: root, runId: 'incident-reading', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('land repair proof runs the resident incident lifecycle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-repair-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-55317-PROOF', stateRoot: root, runId: 'incident-repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('land repair proof matches its shipped expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-repair-expect-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-55317-PROOF', stateRoot: root, runId: 'incident-repair-expect', expectBaseFile: join(import.meta.dir, 'worlds/expect/supervisors/GOAL-LAND-REPAIR-55317-PROOF.json'), isolate: 'inline' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('land repair proof stays green across concurrent isolated runs', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'incident-repair-concurrent-a-')), mkdtempSync(join(tmpdir(), 'incident-repair-concurrent-b-'))];
  try {
    const results = await Promise.all(roots.map((root, index) => runSimWorlds({ worldId: 'supervisors', seed: index + 1, engine: 'both', only: 'GOAL-LAND-REPAIR-55317-PROOF', stateRoot: root, runId: `incident-repair-concurrent-${index}`, expectBaseFile: null, isolate: 'inline' })));
    expect(results.every(result => result.ok)).toBe(true);
  } finally { roots.forEach(root => rmSync(root, { recursive: true, force: true })); }
}, 30_000);

test('land repair proof records a pass for each real engine', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-repair-engines-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-55317-PROOF', stateRoot: root, runId: 'incident-repair-engines', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
