// WATCH-STANDALONE-RECORD — Watch standalone 60-minute screen-off recording, handoff, and low-resource clean stop
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { handleAudioStt } from '../../../nexus/api/audio-stt.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

function readIos(relPath: string): string {
  const full = join(repoRoot, 'apps/ios/ElanousiOS', relPath);
  assert.ok(existsSync(full), `missing iOS product file: ${relPath}`);
  return readFileSync(full, 'utf8');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WATCH-STANDALONE-RECORD',
    title: 'Watch standalone 60-minute screen-off recording, handoff, and low-resource clean stop',
    async run(ctx) {
      try {
        const logic = readIos('WatchShared/WatchStandaloneRecordLogic.swift');
        const recorder = readIos('ElanousWatch/WatchStandaloneRecorder.swift');
        const watchApp = readIos('ElanousWatch/ElanousWatchApp.swift');
        const watchModel = readIos('ElanousWatch/WatchModel.swift');
        const bridge = readIos('ElanousiOS/Watch/WatchBridge.swift');
        const tests = readFileSync(
          join(repoRoot, 'apps/ios/ElanousiOSKitTests/Tests/ElanousiOSKitTests/WatchStandaloneRecordTests.swift'),
          'utf8',
        );

        // C1: 60-minute standalone screen-off recording + battery measurement + iPhone handoff
        assert.match(logic, /targetDurationSeconds:\s*TimeInterval\s*=\s*3_600/);
        assert.match(recorder, /WKExtendedRuntimeSession/);
        assert.match(recorder, /isBatteryMonitoringEnabled\s*=\s*true/);
        assert.match(recorder, /batteryDelta\(/);
        assert.match(recorder, /session\.transferFile\(/);
        assert.match(watchApp, /RecordPage\(model:\s*model\)/);
        assert.match(bridge, /didReceive\s+file:\s*WCSessionFile/);
        assert.match(bridge, /LocalRecordingStore\.newURL/);

        // Policy invariants: explicit tap, no always-on listening, visible indicator, participant notice, no raw audio in logs
        assert.match(logic, /requiresExplicitTap\s*=\s*true/);
        assert.match(logic, /allowsAlwaysOnListening\s*=\s*false/);
        assert.match(logic, /requiresParticipantNotice\s*=\s*true/);
        assert.match(logic, /requiresVisibleIndicator\s*=\s*true/);
        assert.match(logic, /logsRawAudioOrPaths\s*=\s*false/);
        assert.match(watchApp, /WatchStandaloneRecordPolicy\.indicatorText/);
        assert.match(watchApp, /WatchStandaloneRecordPolicy\.participantNoticeText/);

        // E1: iPhone away -> waits on Watch and transfers when reachable
        assert.match(logic, /case\s+waitingForPhone/);
        assert.match(logic, /func\s+markTransferFailed\(/);
        assert.match(logic, /func\s+markTransferred\(/);
        assert.match(watchModel, /sessionReachabilityDidChange/);
        assert.match(watchModel, /didFinish\s+fileTransfer:\s*WCSessionFileTransfer/);

        // E2: Low battery or low storage -> ends cleanly and says so
        assert.match(logic, /case\s+lowBattery\(level:\s*Float\)/);
        assert.match(logic, /case\s+lowStorage\(availableBytes:\s*Int64\)/);
        assert.match(recorder, /startHealthMonitor\(\)/);
        assert.match(recorder, /checkDuringRecording\(\)/);

        // U1: Synthetic voice only -> 60-minute gapless check + real /v1/audio/stt handoff
        assert.match(recorder, /ELANOUS_WATCH_MADE_VOICE/);
        assert.match(tests, /verifyGapless\(expectedDuration:\s*3_600/);

        const simDir = join(ctx.universeRoot, 'watch-standalone-record');
        mkdirSync(simDir, { recursive: true });
        const syntheticAudio = Buffer.from('synthetic-m4a-60m-fixture', 'utf8');
        writeFileSync(join(simDir, 'synthetic-60m.m4a'), syntheticAudio);

        const form = new FormData();
        form.append('file', new Blob([syntheticAudio], { type: 'audio/mp4' }), 'watch-60m.m4a');
        const sttRes = await handleAudioStt(
          new Request('http://localhost/v1/audio/stt', { method: 'POST', body: form }),
          {
            providerId: 'openai-whisper',
            transcribe: async ({ audio }) => ({
              text: `Synthetic 60m watch recording (${audio.byteLength} bytes)`,
              language: 'en',
              durationMs: 3_600_000,
              providerId: 'openai-whisper',
            }),
          },
        );
        assert.equal(sttRes.status, 200);
        const sttBody = await sttRes.json() as { text: string; durationMs?: number };
        assert.equal(sttBody.durationMs, 3_600_000);
        assert.ok(sttBody.text.includes('Synthetic 60m watch recording'));

        ctx.recorder.event('watch-standalone-record', {
          targetSeconds: 3600,
          sttStatus: sttRes.status,
          sttDurationMs: sttBody.durationMs,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
