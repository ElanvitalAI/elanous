import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { runSimWorlds } from '../kernel.js';
import { MEMBER_PUBLISH_SCENE } from './member-publish.js';

test('ELANOUS-BROWSER-EXT-ACCOUNT-7 declares a per-run consent gate for member publishing', () => {
  expect(parseWorldPolicy().verbs.find(verb => verb.id === 'member-publish')).toMatchObject({
    via: 'member-publish', consent: 'each', step: 'act', needsInput: true,
  });
});

test('member-publish SimKit scene returns the fake URL through the real publisher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-member-publish-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'member-journey', stateRoot: root, runId: 'member-publish',
      only: MEMBER_PUBLISH_SCENE, seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline',
    });
    expect(summary).toMatchObject({ ok: true, counts: { pass: 1 } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
