// WATCH-RECORD-DEVICE-EVIDENCE — Sandboxed real-device evidence helper verification (SCENE-LOOKS-WATCH-STANDALONE-RECORD-1)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as watchStandaloneScenarios } from './watch-standalone-record.js';
import {
  captureWatchRecordDeviceEvidence,
  withSandboxedWatchHarness,
  type WatchDeviceHarnessAdapter,
} from './watch-standalone-record-device-evidence.js';

function createFakeRealDeviceAdapter(opts: {
  available?: boolean;
  batteryStart?: number;
  gapCount?: number;
  onRelease?: () => void;
}): WatchDeviceHarnessAdapter {
  return {
    async acquire(sandboxDir) {
      if (opts.available === false) {
        return { ok: false, reason: 'paired Apple Watch and iPhone harness unavailable' };
      }
      const recordingPath = join(sandboxDir, 'watch-60m-screen-off.m4a');
      writeFileSync(recordingPath, Buffer.from('synthetic-60m-aac-stream', 'utf8'));
      let released = false;
      return {
        ok: true,
        session: {
          sandboxDir,
          resources: [],
          async captureEvidence() {
            return {
              recording: {
                durationSeconds: 3_600,
                screenOff: true,
                explicitTap: true,
                alwaysOnListening: false,
                byteCount: 24,
                filePath: recordingPath,
              },
              battery: {
                monitoringEnabled: true,
                startLevel: opts.batteryStart ?? 0.92,
                endLevel: 0.78,
                delta: 0.14,
              },
              handoff: {
                received: true,
                storedInLocalRecordingStore: true,
                fileProtectionApplied: true,
                durationSeconds: 3_600,
              },
              deferredTransfer: {
                queuedWhileAway: true,
                transferredAfterReconnect: true,
                pendingCountAfter: 0,
              },
              termination: {
                lowBatteryCode: 'low_battery',
                lowBatteryMessage: 'Recording ended cleanly because Watch battery is low (7%).',
                lowStorageCode: 'low_storage',
                lowStorageMessage: 'Recording ended cleanly because Watch storage is low.',
              },
              independentAudio: {
                actualDurationSeconds: 3_600,
                gapCount: opts.gapCount ?? 0,
                byteCount: 24,
                sttVerified: true,
              },
            };
          },
          async release() {
            if (!released) {
              released = true;
              opts.onRelease?.();
            }
          },
        },
      };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WATCH-RECORD-DEVICE-EVIDENCE',
    title: 'Real-device evidence is sandboxed and resources are restored',
    async run(ctx) {
      try {
        let releaseCount = 0;
        // C1: Acquire harness in sandbox, capture all 6 evidence domains, and release cleanly.
        const captured = await captureWatchRecordDeviceEvidence({
          universeRoot: ctx.universeRoot,
          sandboxName: 'c1-sandbox',
          adapter: createFakeRealDeviceAdapter({ onRelease: () => { releaseCount += 1; } }),
        });
        assert.equal(captured.status, 'captured');
        assert.equal(captured.blocker, null);
        assert.equal(captured.released, true);
        assert.equal(releaseCount, 1);
        assert.equal(captured.evidence?.recording?.durationSeconds, 3_600);
        assert.equal(captured.evidence?.recording?.screenOff, true);
        assert.equal(captured.evidence?.battery?.delta, 0.14);
        assert.equal(captured.evidence?.handoff?.received, true);
        assert.equal(captured.evidence?.deferredTransfer?.pendingCountAfter, 0);
        assert.equal(captured.evidence?.termination?.lowBatteryCode, 'low_battery');
        assert.equal(captured.evidence?.termination?.lowStorageCode, 'low_storage');
        assert.equal(captured.evidence?.independentAudio?.gapCount, 0);
        assert.equal(captured.evidence?.independentAudio?.sttVerified, true);
        assert.equal(existsSync(join(ctx.universeRoot, 'c1-sandbox', 'harness.lock')), false);

        // Missing access -> structured blocker (never 0 / passed / done).
        const noAccess = await captureWatchRecordDeviceEvidence({
          universeRoot: ctx.universeRoot,
          sandboxName: 'no-access-sandbox',
          adapter: createFakeRealDeviceAdapter({ available: false }),
        });
        assert.equal(noAccess.status, 'blocked');
        assert.equal(noAccess.blocker?.kind, 'missing-access');
        assert.equal(noAccess.released, true);

        // Missing / simulator-only evidence -> structured missing-evidence blocker.
        const badEvidence = await captureWatchRecordDeviceEvidence({
          universeRoot: ctx.universeRoot,
          sandboxName: 'bad-evidence-sandbox',
          adapter: createFakeRealDeviceAdapter({ batteryStart: -1, gapCount: 2 }),
        });
        assert.equal(badEvidence.status, 'blocked');
        assert.equal(badEvidence.blocker?.kind, 'missing-evidence');
        assert.ok(badEvidence.blocker?.missing.includes('battery'));
        assert.ok(badEvidence.blocker?.missing.includes('independentAudio'));
        assert.equal(badEvidence.released, true);

        // E1: Throw inside C1 check -> resources/env/cwd/bridge/timer restored and WATCH-STANDALONE-RECORD runs green.
        const savedCwd = process.cwd();
        const prevVoiceEnv = process.env.ELANOUS_WATCH_MADE_VOICE;
        let bridgeClosed = false;
        let timerCleared = false;
        let caughtMessage = '';
        try {
          await withSandboxedWatchHarness(
            {
              universeRoot: ctx.universeRoot,
              sandboxName: 'throw-sandbox',
              envOverrides: { ELANOUS_WATCH_MADE_VOICE: join(ctx.universeRoot, 'throw-sandbox', 'voice.m4a') },
              adapter: createFakeRealDeviceAdapter({}),
            },
            async ({ sandboxDir, registerResource }) => {
              const workDir = join(sandboxDir, 'work');
              mkdirSync(workDir, { recursive: true });
              process.chdir(workDir);
              registerResource({
                name: 'fake-bridge',
                release: () => {
                  bridgeClosed = true;
                },
              });
              const timer = setTimeout(() => {}, 60_000);
              registerResource({
                name: 'health-timer',
                release: () => {
                  clearTimeout(timer);
                  timerCleared = true;
                },
              });
              throw new Error('simulated C1 check failure');
            },
          );
        } catch (err) {
          caughtMessage = err instanceof Error ? err.message : String(err);
        }
        assert.equal(caughtMessage, 'simulated C1 check failure');
        assert.equal(process.cwd(), savedCwd);
        assert.equal(process.env.ELANOUS_WATCH_MADE_VOICE, prevVoiceEnv);
        assert.equal(bridgeClosed, true);
        assert.equal(timerCleared, true);
        assert.equal(existsSync(join(ctx.universeRoot, 'throw-sandbox', 'harness.lock')), false);

        const standaloneScenario = watchStandaloneScenarios.find((s) => s.id === 'WATCH-STANDALONE-RECORD');
        assert.ok(standaloneScenario, 'WATCH-STANDALONE-RECORD scenario must exist');
        const standaloneResult = await standaloneScenario.run(ctx);
        assert.equal(standaloneResult.ok, true);

        // Concurrency & stale-lock recovery.
        const lockSandbox = join(ctx.universeRoot, 'lock-sandbox');
        mkdirSync(lockSandbox, { recursive: true });
        writeFileSync(
          join(lockSandbox, 'harness.lock'),
          JSON.stringify({ ownerId: 'other-proc', acquiredAtMs: 1_000, expiresAtMs: 9_999_999_999_999 }),
          'utf8',
        );
        const concurrent = await captureWatchRecordDeviceEvidence({
          universeRoot: ctx.universeRoot,
          sandboxName: 'lock-sandbox',
          nowMs: () => 2_000,
          adapter: createFakeRealDeviceAdapter({}),
        });
        assert.equal(concurrent.status, 'blocked');
        assert.equal(concurrent.blocker?.kind, 'concurrent-acquisition');

        // Expired stale lock is reclaimed cleanly.
        const staleRecovered = await captureWatchRecordDeviceEvidence({
          universeRoot: ctx.universeRoot,
          sandboxName: 'lock-sandbox',
          nowMs: () => 10_000_000_000_000,
          adapter: createFakeRealDeviceAdapter({}),
        });
        assert.equal(staleRecovered.status, 'captured');

        // One failing resource release must not prevent remaining resources from releasing.
        let innerReleased = false;
        let stuckErr = '';
        try {
          await withSandboxedWatchHarness(
            {
              universeRoot: ctx.universeRoot,
              sandboxName: 'stuck-release-sandbox',
              adapter: createFakeRealDeviceAdapter({ onRelease: () => { innerReleased = true; } }),
            },
            async ({ registerResource }) => {
              registerResource({
                name: 'broken-cleanup',
                release: () => {
                  throw new Error('release failed');
                },
              });
              throw new Error('outer check threw');
            },
          );
        } catch (err) {
          stuckErr = err instanceof Error ? err.message : String(err);
        }
        assert.equal(stuckErr, 'outer check threw');
        assert.equal(innerReleased, true);

        ctx.recorder.event('watch-record-device-evidence', {
          capturedDuration: captured.evidence?.recording?.durationSeconds,
          releaseCount,
          standaloneOkAfterThrow: standaloneResult.ok,
        });
        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
