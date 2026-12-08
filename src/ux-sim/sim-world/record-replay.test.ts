// SIM-RECORD-REPLAY (0.4.9 P0): unit & roundtrip tests for incident recording,
// zero-secret/zero-PII de-identification, device-fidelity shape reuse, and orphan-chrome replay.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  loadRecordedScene,
  parseRecordWindow,
  recordIncidentScene,
  replayRecordedScene,
  verifyZeroSecretsOrPii,
  type RawRuntimeEvent,
} from './record-replay.js';
import { canonicalJson } from './recorder.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const ORPHAN_CHROME_SCENE_PATH = join(
  REPO_ROOT,
  'src/ux-sim/sim-world/recordings/orphan-chrome-incident.json',
);

describe('SIM-RECORD-REPLAY incident recording, de-identification, and replay', () => {
  test('parseRecordWindow parses relative durations and ISO start..end ranges', () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    const rel = parseRecordWindow('30m', undefined, now);
    expect(rel.durationMs).toBe(30 * 60_000);
    expect(rel.toMs).toBe(now.getTime());
    expect(rel.fromMs).toBe(now.getTime() - 30 * 60_000);

    const range = parseRecordWindow('2026-12-01T08:00:00.000Z..2026-12-01T08:15:00.000Z');
    expect(range.durationMs).toBe(15 * 60_000);
  });

  test('records a windowed event stream, strips all secrets and PII (0 DLP findings), preserves fidelity shape, and replays PASS', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-record-replay-'));
    temps.push(dir);

    const sourceFile = join(dir, 'events.jsonl');
    const outFile = join(dir, 'recorded-scene.json');

    const syntheticPhone = ['010', '1234', '5678'].join('-');
    const sampleEvents: RawRuntimeEvent[] = [
      {
        ts: '2026-12-01T07:50:00.000Z',
        kind: 'out.of.window',
        host: 'worker-alpha-9',
        note: 'before window',
      },
      {
        ts: '2026-12-01T08:01:00.000Z',
        kind: 'host.resource.sample',
        actor: 'resource-monitor',
        host: 'worker-alpha-9',
        email: 'operator@example.test',
        phone: syntheticPhone,
        token: 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB',
        note: 'Bearer superSecretTokenValue123456 from /Users/alice/work at 10.20.30.40',
        orphanCount: 4,
        outcome: 'alert-raised',
        state: 'degraded',
        deviceResponse: {
          host: 'worker-alpha-9',
          orphanCount: 4,
          rssMb: 3100,
        },
      },
      {
        ts: '2026-12-01T08:02:00.000Z',
        kind: 'remediation.exec',
        actor: 'guardian',
        host: 'worker-alpha-9',
        orphanCount: 0,
        collateralKills: 0,
        outcome: 'orphans-terminated',
        terminalState: 'resolved',
      },
    ];

    writeFileSync(sourceFile, `${sampleEvents.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');

    const scene = recordIncidentScene({
      from: '2026-12-01T08:00:00.000Z..2026-12-01T08:10:00.000Z',
      id: 'orphan-browser-capture',
      sourceFiles: [sourceFile],
      outPath: outFile,
      fidelitySamples: [
        {
          deviceId: 'fake-process-table',
          label: 'process-snapshot',
          response: { host: 'worker-alpha-9', orphanCount: 4, rssMb: 3100 },
        },
      ],
    });

    expect(existsSync(outFile)).toBe(true);
    expect(scene.steps).toHaveLength(2);
    expect(scene.anonymization.dlpFindings).toBe(0);
    expect(scene.anonymization.secretCountRedacted).not.toBe(0);
    expect(scene.anonymization.piiCountRedacted).not.toBe(0);
    expect(scene.anonymization.hostAliasCount).toBe(1);

    const diskText = readFileSync(outFile, 'utf8');
    expect(diskText).not.toContain('worker-alpha-9');
    expect(diskText).not.toContain('operator@example.test');
    expect(diskText).not.toContain(syntheticPhone);
    expect(diskText).not.toContain('ghp_0123456789');
    expect(diskText).not.toContain('superSecretTokenValue');
    expect(diskText).not.toContain('/Users/alice');
    expect(diskText).not.toContain('10.20.30.40');
    expect(verifyZeroSecretsOrPii(diskText)).toEqual({ clean: true, findings: [] });

    const loaded = loadRecordedScene(outFile);
    const replay = await replayRecordedScene(loaded);
    expect(replay.ok).toBe(true);
    expect(replay.dlpClean).toBe(true);
    expect(replay.fidelityPassed).toBe(true);
    expect(replay.stepsReplayed).toBe(2);
    expect(replay.terminalState).toBe('resolved');
    expect(replay.finalOrphanCount).toBe(0);
    expect(replay.collateralKills).toBe(0);
  });

  test('replayRecordedScene refuses a tainted scene containing raw secrets or PII fail-closed', async () => {
    const clean = loadRecordedScene(ORPHAN_CHROME_SCENE_PATH);
    const tainted = {
      ...clean,
      title: 'Leak operator@example.test ghp_0123456789abcdefghijklmnopqrstuvwxyzAB',
    };
    const replay = await replayRecordedScene(tainted);
    expect(replay.ok).toBe(false);
    expect(replay.dlpClean).toBe(false);
    expect(replay.terminalState).toBe('refused-dlp');
    expect(replay.failures[0]).toContain('dlp-violation');
  });

  test('checked-in de-identified orphan-chrome incident fixture has 0 secrets/PII and replays PASS', async () => {
    const raw = readFileSync(ORPHAN_CHROME_SCENE_PATH, 'utf8');
    expect(verifyZeroSecretsOrPii(raw)).toEqual({ clean: true, findings: [] });

    const scene = loadRecordedScene(ORPHAN_CHROME_SCENE_PATH);
    expect(scene.id).toBe('orphan-chrome-incident');
    expect(scene.fidelity).toHaveLength(1);
    expect(canonicalJson(scene, 2)).toBe(raw.trim());

    const replay = await replayRecordedScene(scene);
    expect(replay.ok).toBe(true);
    expect(replay.dlpClean).toBe(true);
    expect(replay.fidelityPassed).toBe(true);
    expect(replay.stepsReplayed).toBe(5);
    expect(replay.terminalState).toBe('resolved');
    expect(replay.finalOrphanCount).toBe(0);
    expect(replay.collateralKills).toBe(0);
  });
});
