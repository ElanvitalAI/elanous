import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { heavyReason } from '../../../land-graph/train/fast-lane.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { cutProof, policy, policyText } from './GOAL-TRAIN-NO-FREEZE-DURING-CUT-PROOF.js';

for (const cut of ['open', 'closed', 'after-board'] as const) for (const release of [false, true]) {
  test(`${cut} cut, ${release ? 'release' : 'ordinary'} car: real boarding and train graph`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'no-freeze-'));
    try {
      const r = await cutProof(root, cut, release);
      const held = release && cut === 'open';
      expect(r.boarded).toBe(held ? 0 : 1);
      expect(r.merged).toEqual(release && cut !== 'closed' ? [] : [1]);
      expect(r.checks).toEqual(held ? [] : ['fast']);
      if (held) expect(r.holds[0]).toContain('release-cut');
      expect(r.events.filter(e => e.event === 'train.landed').length).toBe(r.merged.length);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('ratchet: cut alone never makes ordinary cars heavy; existing risk gates remain', () => {
  for (const file of ['src/display/layout.ts', 'docs/example.md', 'test/example.test.ts', 'scripts/signal-router-cycle.ts'])
    expect(heavyReason([file], policy, true)).toBeNull();
  for (const file of ['graphs/release/release.yaml', 'scripts/install.sh', 'src/signing/sign.ts', 'src/update-feed/feed.ts']) {
    expect(heavyReason([file], policy, true)).toBe('release-cut');
    expect(heavyReason([file], policy, false)).toBe(heavyReason([file], { ...policy, releaseCriticalPaths: [] }, false));
  }
  for (const cut of [true, false]) {
    expect(heavyReason(null, policy, cut)).toBe('unknown-files');
    expect(heavyReason(['src/auth/login.ts'], policy, cut)).toBe('security-4');
    expect(heavyReason(['schema/drop.sql'], policy, cut)).toBe('destructive-migration');
  }
  expect(heavyReason(['src/display/layout.ts', 'scripts/install.sh'], policy, true)).toBe('release-cut');
  expect(heavyReason(['src/custom.ts'], { ...policy, releaseCriticalPaths: [/^src\/custom\.ts$/] }, true)).toBe('release-cut');
  expect(() => parseLandTrainPolicy(policyText.replace("'^graphs/(templates/)?release[^/]*/'", "'['"))).toThrow('regular expression');
});

test('registered SimKit proof is GREEN with its checked-in expect row', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'no-freeze-pack-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(import.meta.dir, '../../worlds'),
      only: 'GOAL-TRAIN-NO-FREEZE-DURING-CUT-PROOF', seed: 1, engine: 'both', runDir,
      expectFile: join(import.meta.dir, '../../worlds/expect/supervisors/GOAL-TRAIN-NO-FREEZE-DURING-CUT-PROOF.json'), expectBaseFile: null });
    expect(result.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000); // Six train runs per engine, including graph initialization.
