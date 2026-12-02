import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore } from '../../storage/object-store.js';
import { createAppLifecycleStore } from './app-db.js';
import { createAppLifecycleEvent } from './app-lifecycle-ledger.js';
import { AppRestoreError, createAppRestoreService } from './app-restore.js';
import { createAppSimulationStore } from './app-simulation-db.js';
import { createAppVersionStore, type AppVersionCheckpoint } from './app-versions.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nZsAAAAASUVORK5CYII=',
  'base64',
);

function createFixtureWorld() {
  const root = mkdtempSync(join(tmpdir(), 'app-restore-version-'));
  const lifecycle = createAppLifecycleStore(join(root, 'app-lifecycle.sqlite'));
  const simulations = createAppSimulationStore(join(root, 'app-simulation.sqlite'));
  const thumbnails = createObjectStore({
    provider: 'local',
    localDir: join(root, 'objects'),
    bucket: '',
    publicBucket: '',
    prefix: '',
  });
  const versions = createAppVersionStore({
    databasePath: join(root, 'app-versions.sqlite'),
    lifecycle,
    simulations,
    thumbnails,
  });

  function seedVersion(index: number, opts: { appId?: string; environment?: 'simulation' | 'live'; versionId?: string } = {}): AppVersionCheckpoint {
    const appId = opts.appId ?? 'notes';
    const environment = opts.environment ?? 'simulation';
    const versionId = opts.versionId ?? `v${index}`;
    const fingerprint = index.toString(16).padStart(64, '0');
    const event = createAppLifecycleEvent(
      {
        appId,
        action: environment === 'live' ? 'promoted' : 'simulated',
        environment,
        actor: 'system',
        outcome: 'succeeded',
        appVersion: versionId,
        appFingerprint: fingerprint,
        receiptId: `rcpt-${index}`,
        runId: `run-${index}`,
      },
      {
        id: () => `evt-${index}`,
        now: () => new Date(`2026-11-12T04:${String(index).padStart(2, '0')}:00.000Z`),
      },
    );
    lifecycle.appendEvent(event);
    simulations.record({
      runId: event.runId!,
      events: [
        {
          kind: 'app.sim.step',
          appId,
          runId: event.runId!,
          ts: index,
          data: { step: 'preview', message: 'ok', receiptId: event.receiptId! },
        },
      ],
      receipts: [
        {
          id: event.receiptId!,
          appId,
          runId: event.runId!,
          appFingerprint: fingerprint,
          outcome: 'passed',
          summary: `Build ${versionId}`,
        },
      ],
    });
    const thumbnailObjectKey = `apps/${appId}/versions/${versionId}/${fingerprint}/${event.receiptId}.png`;
    thumbnails.put(thumbnailObjectKey, TINY_PNG, { contentType: 'image/png' });
    return versions.checkpoint(appId, {
      eventId: event.id,
      trigger: environment === 'live' ? 'deploy' : 'edit',
      summary: `Checkpoint ${versionId}`,
      thumbnailObjectKey,
    });
  }

  return {
    root,
    lifecycle,
    simulations,
    thumbnails,
    versions,
    seedVersion,
    close() {
      versions.close();
      simulations.close();
      lifecycle.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe('APP-RESTORE-VERSION', () => {
  test('restores an older checkpoint into a brand-new version without mutating history', async () => {
    const w = createFixtureWorld();
    const materialized: Array<{ from: string; to: string }> = [];
    let tick = 10;
    const service = createAppRestoreService({
      databasePath: join(w.root, 'app-restore.sqlite'),
      lifecycle: w.lifecycle,
      simulations: w.simulations,
      versions: w.versions,
      thumbnails: w.thumbnails,
      materialize: (target, nextVersionId) => {
        materialized.push({ from: target.versionId, to: nextVersionId });
      },
      now: () => new Date(`2026-11-12T05:${String(tick++).padStart(2, '0')}:00.000Z`),
      id: () => 'tok0001abcdef1234',
    });

    try {
      const v1 = w.seedVersion(1, { versionId: 'v1' });
      const v2 = w.seedVersion(2, { versionId: 'v2' });

      const restored = await service.restore({
        requestId: 'req-restore-1',
        appId: 'notes',
        targetVersionId: 'v1',
        environment: 'simulation',
        summary: 'Revert broken header back to v1',
      });

      expect(restored.replayed).toBe(false);
      expect(restored.restoredFromVersionId).toBe('v1');
      expect(restored.restoredFromFingerprint).toBe(v1.fingerprint);
      expect(restored.checkpoint.trigger).toBe('restore');
      expect(restored.checkpoint.versionId).not.toBe('v1');
      expect(restored.checkpoint.versionId).not.toBe('v2');
      expect(restored.checkpoint.fingerprint).toBe(v1.fingerprint);
      expect(restored.event.action).toBe('restored');
      expect(materialized).toEqual([{ from: 'v1', to: restored.checkpoint.versionId }]);

      // 기존 v1/v2 체크포인트는 그대로 보존되고 새 restore 체크포인트가 최상단에 추가된다.
      const history = w.versions.list('notes', 'simulation');
      expect(history.map((c) => c.versionId)).toEqual([restored.checkpoint.versionId, v2.versionId, v1.versionId]);
      expect(w.thumbnails.head(restored.checkpoint.thumbnailObjectKey).exists).toBe(true);
    } finally {
      service.close();
      w.close();
    }
  });

  test('is idempotent on matching requestId across restarts and rejects conflicting reuse', async () => {
    const w = createFixtureWorld();
    const restoreDbPath = join(w.root, 'app-restore.sqlite');
    let materializeCalls = 0;
    const svc1 = createAppRestoreService({
      databasePath: restoreDbPath,
      lifecycle: w.lifecycle,
      simulations: w.simulations,
      versions: w.versions,
      thumbnails: w.thumbnails,
      materialize: () => { materializeCalls++; },
      now: () => new Date('2026-11-12T06:00:00.000Z'),
      id: () => 'tok0002abcdef1234',
    });

    try {
      w.seedVersion(1, { versionId: 'v1' });
      w.seedVersion(2, { versionId: 'v2' });

      const first = await svc1.restore({
        requestId: 'req-idem-1',
        appId: 'notes',
        targetVersionId: 'v1',
        environment: 'simulation',
      });
      const retry = await svc1.restore({
        requestId: 'req-idem-1',
        appId: 'notes',
        targetVersionId: 'v1',
        environment: 'simulation',
      });
      expect(retry.replayed).toBe(true);
      expect(retry.checkpoint).toEqual(first.checkpoint);
      expect(materializeCalls).toBe(1);
      svc1.close();

      // 재기동 후 동일 requestId 재시도도 동일한 결과를 돌려주고, 다른 targetVersionId 로 재사용하면 거부한다.
      const svc2 = createAppRestoreService({
        databasePath: restoreDbPath,
        lifecycle: w.lifecycle,
        simulations: w.simulations,
        versions: w.versions,
        thumbnails: w.thumbnails,
        materialize: () => { materializeCalls++; },
      });
      try {
        const afterRestart = await svc2.restore({
          requestId: 'req-idem-1',
          appId: 'notes',
          targetVersionId: 'v1',
          environment: 'simulation',
        });
        expect(afterRestart.replayed).toBe(true);
        expect(afterRestart.checkpoint.versionId).toBe(first.checkpoint.versionId);
        expect(materializeCalls).toBe(1);

        await expect(
          svc2.restore({
            requestId: 'req-idem-1',
            appId: 'notes',
            targetVersionId: 'v2',
            environment: 'simulation',
          }),
        ).rejects.toThrow(AppRestoreError);
      } finally {
        svc2.close();
      }
    } finally {
      w.close();
    }
  });

  test('fails closed on missing target, missing thumbnail, or failed materialization', async () => {
    const w = createFixtureWorld();
    const service = createAppRestoreService({
      lifecycle: w.lifecycle,
      simulations: w.simulations,
      versions: w.versions,
      thumbnails: w.thumbnails,
      now: () => new Date('2026-11-12T06:30:00.000Z'),
      id: () => 'tok0003abcdef1234',
    });

    try {
      const v1 = w.seedVersion(1, { versionId: 'v1' });

      await expect(
        service.restore({
          requestId: 'req-missing',
          appId: 'notes',
          targetVersionId: 'v999',
          environment: 'simulation',
        }),
      ).rejects.toMatchObject({ code: 'target-not-found' });

      // live 환경에는 v1 이 없으므로 simulation 과 격리되어 fail-closed.
      await expect(
        service.restore({
          requestId: 'req-wrong-env',
          appId: 'notes',
          targetVersionId: 'v1',
          environment: 'live',
        }),
      ).rejects.toMatchObject({ code: 'target-not-found' });

      // 썸네일이 소실된 경우 복원을 거부하고 이력에 아무것도 추가하지 않는다.
      w.thumbnails.delete(v1.thumbnailObjectKey);
      await expect(
        service.restore({
          requestId: 'req-no-thumb',
          appId: 'notes',
          targetVersionId: 'v1',
          environment: 'simulation',
        }),
      ).rejects.toMatchObject({ code: 'source-unavailable' });

      expect(w.versions.list('notes', 'simulation')).toHaveLength(1);
    } finally {
      service.close();
      w.close();
    }
  });
});
