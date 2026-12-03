import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  auditAbsorbedSilenceScripts,
  collectSilenceSources,
  evaluateMainRedSilence,
  evaluateReleasePhaseSilence,
  loadSilenceSourcesPolicy,
  mainRedStatePath,
  readMainRedSilence,
  readReleasePhaseSilence,
  releasePhaseStatePath,
} from './index.js';

const dirs: string[] = [];
const tmpDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'silence-sources-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const NOW = new Date('2026-12-01T12:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe('SILENCE-WATCH-SOURCES policy & 4 observation source adapters', () => {
  test('loadSilenceSourcesPolicy parses YAML SSOT and fails closed on missing source or invalid version', () => {
    const policy = loadSilenceSourcesPolicy();
    expect(policy.version).toBe(1);
    expect(policy.sources.mail.slaMin).toBe(30);
    expect(policy.sources.mail.slaMinOp).toBe(15);
    expect(policy.sources.seats.stalledSupervisorSlaMin).toBe(15);
    expect(policy.sources.releasePhase.silenceMin).toBe(30);
    expect(policy.sources.mainRed.silenceMin).toBe(20);
    expect(policy.absorbedHqScripts.map((s) => s.id)).toEqual([
      'op-overdue-doorbell',
      'op-mail-coverage-watch',
      'seat-stall-watch',
      'release-phase-silence',
      'main-red-silence',
    ]);

    const dir = tmpDir();
    const badPath = join(dir, 'bad.yaml');
    writeFileSync(badPath, 'version: 2\nsources: {}\n', 'utf8');
    expect(() => loadSilenceSourcesPolicy(badPath)).toThrow(/unsupported version 2/);
  });

  test('release-phase adapter detects stall past SLA, respects explicit hold, and ignores fresh phase', () => {
    const stalled = evaluateReleasePhaseSilence(
      { version: '0.4.7', phase: 'rehearsal', enteredAt: ago(45), ownerSeat: 'REL' },
      NOW,
    );
    expect(stalled).toMatchObject({
      source: 'release-phase',
      version: '0.4.7',
      phase: 'rehearsal',
      ageMin: 45,
      silent: true,
      held: false,
      ownerSeat: 'REL',
    });

    const held = evaluateReleasePhaseSilence(
      { version: '0.4.7', phase: 'cut', enteredAt: ago(90), holdReason: 'OP manual hold' },
      NOW,
    );
    expect(held?.silent).toBe(false);
    expect(held?.held).toBe(true);

    const fresh = evaluateReleasePhaseSilence(
      { version: '0.4.7', phase: 'publish', enteredAt: ago(60), lastProgressAt: ago(10) },
      NOW,
    );
    expect(fresh?.silent).toBe(false);
    expect(fresh?.ageMin).toBe(10);
  });

  test('main-red adapter detects unclaimed red past SLA, suppresses when claimed or fix PR open, and clears on green', () => {
    const silentRed = evaluateMainRedSilence(
      { status: 'red', head: 'abc1234567890def', redSince: ago(25), failingChecks: ['changed-tsc', 'rules-and-ratchets'] },
      NOW,
    );
    expect(silentRed).toMatchObject({
      source: 'main-red',
      status: 'red',
      ageMin: 25,
      silent: true,
      claimed: false,
      failingChecks: ['changed-tsc', 'rules-and-ratchets'],
    });

    const claimedRed = evaluateMainRedSilence(
      { status: 'red', head: 'abc1234567890def', redSince: ago(40), claimedBy: 'TC-H-1', fixPr: 41999 },
      NOW,
    );
    expect(claimedRed?.silent).toBe(false);
    expect(claimedRed?.claimed).toBe(true);

    const green = evaluateMainRedSilence({ status: 'green', head: 'def9876543210abc' }, NOW);
    expect(green?.silent).toBe(false);
    expect(green?.ageMin).toBe(0);
  });

  test('live filesystem readers load state-root JSON and fail safe to null when absent or malformed', () => {
    const stateRoot = tmpDir();
    expect(readReleasePhaseSilence(stateRoot, NOW)).toBeNull();
    expect(readMainRedSilence(stateRoot, NOW)).toBeNull();

    const rpPath = releasePhaseStatePath(stateRoot);
    const mrPath = mainRedStatePath(stateRoot);
    mkdirSync(join(stateRoot, 'release-loop'), { recursive: true });
    mkdirSync(join(stateRoot, 'land-rail'), { recursive: true });
    writeFileSync(rpPath, JSON.stringify({ version: '0.4.7', phase: 'preauth-go', enteredAt: ago(38), ownerSeat: 'OP' }), 'utf8');
    writeFileSync(mrPath, JSON.stringify({ status: 'red', head: 'deadbeef12345678', redSince: ago(22), failingChecks: ['focused'] }), 'utf8');

    expect(readReleasePhaseSilence(stateRoot, NOW)?.silent).toBe(true);
    expect(readMainRedSilence(stateRoot, NOW)?.silent).toBe(true);

    writeFileSync(mrPath, '{broken json', 'utf8');
    expect(readMainRedSilence(stateRoot, NOW)).toBeNull();
  });

  test('collectSilenceSources aggregates all 4 sources, sorts alerts by age, and isolates per-source faults', () => {
    const snap = collectSilenceSources(NOW, {
      mail: () => ({ source: 'mail', overdueCount: 2, noticeCount: 1, oldestAgeMin: 40, byRecipient: { TC: 2 } }),
      seats: () => ({ source: 'seats', dormantRecipients: ['ORCHESTRATOR'], stalledSupervisors: [{ name: 'loop:release-rocket', ageMin: 35 }] }),
      releasePhase: () => evaluateReleasePhaseSilence({ version: '0.4.7', phase: 'cut', enteredAt: ago(50) }, NOW),
      mainRed: () => evaluateMainRedSilence({ status: 'red', head: '1122334455667788', redSince: ago(25) }, NOW),
    });
    expect(snap.failedSources).toEqual([]);
    expect(snap.alerts.map((a) => a.id)).toEqual([
      'silence:seat-dormant:ORCHESTRATOR',
      'silence:release-phase:0.4.7:cut',
      'silence:mail',
      'silence:supervisor:loop:release-rocket',
      'silence:main-red:112233445566',
    ]);

    const partial = collectSilenceSources(NOW, {
      mail: () => { throw new Error('db locked'); },
      seats: () => ({ source: 'seats', dormantRecipients: [], stalledSupervisors: [] }),
      releasePhase: () => null,
      mainRed: () => evaluateMainRedSilence({ status: 'red', head: '9988776655443322', redSince: ago(30) }, NOW),
    });
    expect(partial.failedSources).toEqual(['mail', 'release-phase']);
    expect(partial.alerts.map((a) => a.id)).toEqual(['silence:main-red:998877665544']);
  });

  test('auditAbsorbedSilenceScripts flags any still-active absorbed HQ silence script and passes when clean', () => {
    const dirty = auditAbsorbedSilenceScripts(['cron:op-overdue-doorbell.py', 'cron:seat-stall-watch.sh', 'cron:unrelated-job']);
    expect(dirty.clean).toBe(false);
    expect(dirty.stillActive).toEqual(['op-overdue-doorbell', 'seat-stall-watch']);

    const clean = auditAbsorbedSilenceScripts(['graph:silence-watch-agent', 'graph:guardian']);
    expect(clean.clean).toBe(true);
    expect(clean.stillActive).toEqual([]);
  });
});
