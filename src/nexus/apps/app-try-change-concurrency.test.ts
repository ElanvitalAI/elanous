import { expect, test } from 'bun:test';
import { AppTryChangeManager } from './app-try-change.js';

test('concurrent resolutions cannot commit or discard an apply in flight', async () => {
  const manager = new AppTryChangeManager();
  const preview = manager.startPreview({ appId: 'shop-demo', baseCheckpoint: { versionId: 'v1', fingerprint: 'fp1' }, previewVersionId: 'v2', previewFingerprint: 'fp2', previewUrl: 'https://example.test', summary: 'change' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let commits = 0;
  const input = { changeId: preview.changeId, currentLive: { versionId: 'v1', fingerprint: 'fp1' }, commitNewVersion: async () => { commits++; await gate; return { versionId: 'v2' }; } };
  const first = manager.apply(input);
  const second = manager.apply(input);
  const discard = manager.discard(preview.changeId);
  release();
  const [applied, rejected] = await Promise.all([first, second]);
  expect(commits, `expected exactly one commit, observed ${commits}`).toBe(1);
  expect(applied.ok).toBe(true);
  expect(rejected.ok).toBe(false);
  expect(discard.ok).toBe(false);
  expect(manager.get(preview.changeId)?.status).toBe('applied');
});

test('a failed commit releases the in-flight resolution', async () => {
  const manager = new AppTryChangeManager();
  const preview = manager.startPreview({ appId: 'shop-demo', baseCheckpoint: { versionId: 'v1', fingerprint: 'fp1' }, previewVersionId: 'v2', previewFingerprint: 'fp2', previewUrl: 'https://example.test', summary: 'change' });
  const input = { changeId: preview.changeId, currentLive: { versionId: 'v1', fingerprint: 'fp1' } };
  await expect(manager.apply({ ...input, commitNewVersion: () => { throw new Error('write failed'); } })).rejects.toThrow('write failed');
  expect((await manager.apply({ ...input, commitNewVersion: () => ({ versionId: 'v2' }) })).ok).toBe(true);
});
