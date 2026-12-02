// HQ-STANDBY-ALWAYS-READY (0.4.3 P1) —
//   - Folds all 7 standby HQ readiness items into Guardian host-baseline kit:
//     agy-login · claude-login · els-registered · mirror-accounts · colorterm · fence-binary · trigger-defs-synced
//   - Situation board `hq_standby` row stays green with 0 CEO manual steps
//   - Auto-remediation heals transient drift in-pulse; unresolved red opens `hq-standby-not-ready:<host>`
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResidentPulse, type PulseDeps } from '../../guardian-agent/pulse.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { evaluateStandbyBaseline, type StandbyBaselineProbe } from './baseline.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const STANDBY_HOST = 'standby-node';

function makePulseDeps(
  stateRoot: string,
  probeFn: () => StandbyBaselineProbe | null,
  posts: Array<{ key: string; to: string; body: string }>,
  remediateStandbyItem?: PulseDeps['remediateStandbyItem'],
): PulseDeps {
  const memory = fileMemory(stateRoot, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP', 'SIM']) });
  memory.setLevel('L1', 'OP', 'standby baseline test', new Date('2026-12-01T00:00:00Z'));
  return {
    stateRoot,
    now: new Date('2026-12-01T02:30:00Z'),
    memory,
    probes: () => [],
    fuelSnapshot: () => null,
    refreshFuel: () => {},
    credentials: () => [],
    scanSecrets: () => [],
    supervisors: () => [],
    post: (key, to, body) => {
      posts.push({ key, to, body });
      return posts.length;
    },
    heavy: () => {
      throw new Error('heavy view should not be built for standby-baseline-only test');
    },
    beat: () => {},
    standbyBaseline: probeFn,
    ...(remediateStandbyItem ? { remediateStandbyItem } : {}),
  };
}

describe('HQ-STANDBY-ALWAYS-READY', () => {
  test('all 7 standby baseline items green and 0 CEO manual steps -> green situation line & 0 incidents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardian-standby-green-'));
    temps.push(dir);
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const probe: StandbyBaselineProbe = {
      host: STANDBY_HOST,
      agyLogin: true,
      claudeLogin: true,
      elsRegistered: true,
      mirrorAccountCount: 3, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
      expectedMirrorAccountCount: 3, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
      colorterm: 'truecolor',
      fenceBinary: true,
      triggerDefsSynced: true,
      ceoManualSteps: [],
    };

    const report = runResidentPulse(makePulseDeps(dir, () => probe, posts));
    expect(report.standbyBaseline).toBeDefined();
    expect(report.standbyBaseline!.ready).toBe(true);
    expect(report.standbyBaseline!.status).toBe('green');
    expect(report.standbyBaseline!.redItems).toEqual([]);
    expect(report.standbyBaseline!.ceoManualStepsRemaining).toBe(0);
    expect(report.standbyBaseline!.incidentKey).toBeNull();
    expect(report.standbyBaseline!.situationLine).toContain('7/7 초록 · 대표 손 단계 0');
    expect(posts.filter((p) => p.key.startsWith('hq-standby-not-ready'))).toEqual([]);
  });

  test('missing baseline items or remaining CEO manual steps open hq-standby-not-ready incident', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardian-standby-red-'));
    temps.push(dir);
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const probe: StandbyBaselineProbe = {
      host: STANDBY_HOST,
      agyLogin: true,
      claudeLogin: false,
      elsRegistered: true,
      mirrorAccountCount: 1,
      expectedMirrorAccountCount: 3, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
      colorterm: null,
      fenceBinary: false,
      triggerDefsSynced: false,
      ceoManualSteps: ['claude second-device login'],
    };

    const report = runResidentPulse(makePulseDeps(dir, () => probe, posts));
    expect(report.standbyBaseline!.ready).toBe(false);
    expect(report.standbyBaseline!.status).toBe('red');
    expect(report.standbyBaseline!.redItems).toEqual([
      'claude-login',
      'mirror-accounts',
      'colorterm',
      'fence-binary',
      'trigger-defs-synced',
    ]);
    expect(report.standbyBaseline!.ceoManualStepsRemaining).toBe(1);
    expect(report.standbyBaseline!.incidentKey).toBe(`hq-standby-not-ready:${STANDBY_HOST}`);
    expect(report.standbyBaseline!.incidentKey).toMatch(/^hq-standby-not-ready(:|$)/);
    const standbyIncidents = posts.filter((p) => p.key === `hq-standby-not-ready:${STANDBY_HOST}`);
    expect(standbyIncidents).toHaveLength(1);
    expect(standbyIncidents[0]!.body).toContain('fence-binary');
    expect(standbyIncidents[0]!.body).toContain('trigger-defs-synced');
  });

  test('bounded auto-remediation heals drifted baseline items in-pulse and clears incident to green', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardian-standby-heal-'));
    temps.push(dir);
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const liveState = {
      host: STANDBY_HOST,
      agyLogin: true,
      claudeLogin: true,
      elsRegistered: true,
      mirrorAccountCount: 1,
      expectedMirrorAccountCount: 3, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
      colorterm: null as string | null,
      fenceBinary: false,
      triggerDefsSynced: false,
      ceoManualSteps: [] as string[],
    };
    const remediated: string[] = [];

    const report = runResidentPulse(
      makePulseDeps(dir, () => ({ ...liveState }), posts, (_host, itemId) => {
        remediated.push(itemId);
        if (itemId === 'mirror-accounts') liveState.mirrorAccountCount = 3; // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
        if (itemId === 'colorterm') liveState.colorterm = 'truecolor';
        if (itemId === 'fence-binary') liveState.fenceBinary = true;
        if (itemId === 'trigger-defs-synced') liveState.triggerDefsSynced = true;
        return { ok: true, detail: `fixed ${itemId}` };
      }),
    );

    expect(remediated).toEqual(['mirror-accounts', 'colorterm', 'fence-binary', 'trigger-defs-synced']);
    expect(report.standbyBaseline!.status).toBe('green');
    expect(report.standbyBaseline!.ready).toBe(true);
    expect(report.standbyBaseline!.ceoManualStepsRemaining).toBe(0);
    expect(posts.filter((p) => p.key.startsWith('hq-standby-not-ready'))).toEqual([]);

    // Direct pure check: 24bit COLORTERM is also accepted.
    expect(evaluateStandbyBaseline({ ...liveState, colorterm: '24bit' }).ready).toBe(true);
  });
});
