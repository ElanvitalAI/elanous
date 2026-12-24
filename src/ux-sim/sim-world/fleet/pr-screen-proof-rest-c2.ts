// Exercise the screen-proof entry point with a capture device in the simulated universe.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { screenProofForPr, screenProofMarkdown, type CaptureDevice } from '../../../worker/pr-screen-proof.js';
import { simWorldScenarios as originalScenes } from './pr-screen-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-SCREEN-PROOF-REST-C2',
  title: 'Screen proof uses the pull request head commit',
  async run(ctx) {
    // Keep the delivered scene's screen detection, privacy, stale and unavailable checks.
    const original = await originalScenes[0]!.run(ctx);
    assert.equal(original.ok, true);

    const root = `${ctx.universeRoot}/rest-c2-capture`;
    mkdirSync(root, { recursive: true });
    writeFileSync(`${root}/picture.json`, JSON.stringify({
      fromCommit: '0123456789abcdef0123456789abcdef01234567', bytes: 23, tags: [],
    }));
    const requests: string[] = [];
    const device: CaptureDevice = {
      captureAtCommit(commit) {
        requests.push(commit);
        return JSON.parse(readFileSync(`${root}/picture.json`, 'utf8'));
      },
    };
    const proof = screenProofForPr({
      number: 42, head: '0123456789abcdef0123456789abcdef01234567', files: ['apps/web/Home.tsx'],
    }, device);
    assert.deepEqual(requests, ['0123456789abcdef0123456789abcdef01234567']);
    assert.deepEqual(proof.attached, { fromCommit: '0123456789abcdef0123456789abcdef01234567', bytes: 23, tags: [] });
    assert.equal(screenProofMarkdown(proof), '![screen proof of PR #42](0123456789abcdef0123456789abcdef01234567.png) — 23 bytes, taken at 0123456789ab (apps/web/Home.tsx)');
    const stale = screenProofForPr({
      number: 43, head: 'fedcba9876543210fedcba9876543210fedcba98', files: ['apps/web/Home.tsx'],
    }, device);
    assert.equal(stale.reason, 'picture-not-from-pr-commit');
    assert.equal(stale.attached, null);
    assert.equal(screenProofMarkdown(stale), null);
    ctx.recorder.event('commit-proof', { exact: proof.reason, stale: stale.reason });
    return { ok: true };
  },
}];
