import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveLocalHeal } from '../../ux-sim/sim-world/supervisors/GOAL-SPOT-SELF-HEAL-LOCAL-PROOF.js';
import { createSpotHeal } from './spot-heal.js';

test('real heartbeat restores locally, reports each gap and retires on denied lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-heal-proof-'));
  try {
    const got = await proveLocalHeal(root);
    expect(got).toMatchObject({ retired: true, cleaned: true, runtimeRestored: true, activePreserved: true, otherPreserved: true, beats: 5 });
    expect(got.pulls).toBe(3);
    expect(got.results).toEqual(['disk:GREEN', 'runtime:GREEN', 'lease:RED', 'lease:GREEN', 'lease:retire']);
    expect(got.rows).toEqual(['disk', 'lease', 'runtime'].map(gap => expect.objectContaining({ gap, result: gap === 'lease' ? 'retire' : 'GREEN', detected: expect.any(String), recipe: expect.any(String) })));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unrecoverable probes retire only when idle; busy jobs remain RED', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-heal-failure-'));
  try {
    const heal = createSpotHeal({ root, home: root, used: () => 99, runtime: () => false });
    expect(heal.probe(true)).toBe('RED');
    expect(heal.probe(false)).toBe('retire');
    expect(heal.rows.map(r => r.result)).toEqual(['retire', 'retire']);
    const jobs = join(root, 'jobs/job-owned');
    mkdirSync(jobs); writeFileSync(join(jobs, '.completed'), '');
    expect(heal.probe(false)).toBe('retire'); // cleanup success alone never proves disk GREEN
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a deferred RED gap reports GREEN when the next probe recovers', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-heal-deferred-'));
  try {
    let used = 99, runtime = false;
    const heal = createSpotHeal({ root, home: root, used: () => used, runtime: () => runtime });
    expect(heal.probe(true)).toBe('RED');
    heal.ack(2);
    used = 1; runtime = true;
    expect(heal.probe(true)).toBe('GREEN');
    expect(heal.rows.map(r => r.result)).toEqual(['GREEN', 'GREEN']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
