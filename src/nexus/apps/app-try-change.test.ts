import { describe, expect, test } from 'bun:test';
import { AppTryChangeManager } from './app-try-change.js';

describe('APP-TRY-CHANGE (preview, apply, discard, drift choices)', () => {
  test('starts preview and applies cleanly when live checkpoint matches base', async () => {
    const manager = new AppTryChangeManager({ now: () => new Date(1_760_000_000_000) });
    const preview = manager.startPreview({
      appId: 'shop-demo',
      baseCheckpoint: { versionId: 'v1', fingerprint: 'fp-1' },
      previewVersionId: 'v2-preview',
      previewFingerprint: 'fp-2',
      previewUrl: 'https://preview.example.test/shop-demo',
      summary: 'Add dark header theme',
    });
    expect(preview.status).toBe('previewing');

    const result = await manager.apply({
      changeId: preview.changeId,
      currentLive: { versionId: 'v1', fingerprint: 'fp-1' },
      commitNewVersion: () => ({ versionId: 'v2' }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected clean apply');
    expect(result.appliedVersionId).toBe('v2');
    expect(result.session.status).toBe('applied');
    expect(manager.get(preview.changeId)?.appliedVersionId).toBe('v2');
  });

  test('detects live version drift, surfaces explicit choices, and allows rebase-onto-latest', async () => {
    const manager = new AppTryChangeManager();
    const preview = manager.startPreview({
      appId: 'shop-demo',
      baseCheckpoint: { versionId: 'v1', fingerprint: 'fp-1' },
      previewVersionId: 'v2-preview',
      previewFingerprint: 'fp-2',
      previewUrl: 'https://preview.example.test/shop-demo',
      summary: 'Update pricing badge',
    });

    let commits = 0;
    const drifted = await manager.apply({
      changeId: preview.changeId,
      currentLive: { versionId: 'v2', fingerprint: 'fp-live-2' },
      commitNewVersion: () => {
        commits += 1;
        return { versionId: 'v3' };
      },
    });
    expect(commits).toBe(0);
    expect(drifted.ok).toBe(false);
    if (drifted.ok || drifted.reason !== 'drift-detected') throw new Error('expected drift');
    expect(drifted.currentVersionId).toBe('v2');
    expect(drifted.choices).toEqual(['rebase-onto-latest', 'apply-as-new-version', 'discard']);

    const resolved = await manager.apply({
      changeId: preview.changeId,
      currentLive: { versionId: 'v2', fingerprint: 'fp-live-2' },
      driftChoice: 'rebase-onto-latest',
      commitNewVersion: (session) => {
        expect(session.baseVersionId).toBe('v2');
        commits += 1;
        return { versionId: 'v3' };
      },
    });
    expect(commits).toBe(1);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected rebased apply');
    expect(resolved.appliedVersionId).toBe('v3');
  });

  test('discards preview cleanly and rejects double resolution', () => {
    const manager = new AppTryChangeManager();
    const preview = manager.startPreview({
      appId: 'shop-demo',
      baseCheckpoint: { versionId: 'v1', fingerprint: 'fp-1' },
      previewVersionId: 'v2-preview',
      previewFingerprint: 'fp-2',
      previewUrl: 'https://preview.example.test/shop-demo',
      summary: 'Temporary experiment',
    });

    const discarded = manager.discard(preview.changeId);
    expect(discarded.ok).toBe(true);
    expect(discarded.session?.status).toBe('discarded');

    const secondDiscard = manager.discard(preview.changeId);
    expect(secondDiscard.ok).toBe(false);
    if (!secondDiscard.ok) {
      expect(secondDiscard.reason).toBe('already-resolved');
    }
  });
});
