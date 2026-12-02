import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  alignScheduleTable,
  isCronInQuietWindow,
  isHourlyZeroCron,
  isNowInQuietWindow,
  loadReleaseWindowQuietPolicy,
  parseReleaseWindowQuietPolicy,
  parseScheduleTimeMap,
  verifyScheduleAgainstTimeMap,
  type ScheduleEntry,
} from './release-window-quiet.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl } from './trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const tempRoots: string[] = [];
afterEach(() => {
  for (const r of tempRoots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const CANONICAL_TIME_MAP = [
  '# SCHEDULE-TIME-MAP',
  '- 컷 T-1h(03:00) ~ 발행+30분(06:30) 창 비우기',
  '- 야간 사슬 03:00 -> 00:30 시작',
  '- backup 04:20 -> 02:20',
  '- publish-internal-dist 04:50 -> 설치 사건 (installed-version changed)',
  '- 월요일 06:00 verify-restore · buzz-dict-evolve -> 07:30 / 07:45',
  '- 정각 폭주(:00) 한 분 35~38개 오프셋 분산',
].join('\n');

function buildFixtureSchedule(hourlyZeroCount: number): ScheduleEntry[] {
  const base: ScheduleEntry[] = [
    { id: 'memory-lifecycle', cron: '0 3 * * *' },
    { id: 'knowhow-sweep', cron: '0 3 * * *' },
    { id: 'orphan-pty-observe', cron: '10 3 * * *' },
    { id: 'nightly-condense', cron: '30 3 * * *' },
    { id: 'nightly-docops', cron: '30 3 * * *' },
    { id: 'doc-gen-daily', cron: '40 4 * * *' },
    { id: 'image-bake', cron: '40 3 * * *' },
    { id: 'elanous-backup', cron: '20 4 * * *' },
    { id: 'publish-internal-dist', cron: '50 4 * * *' },
    { id: 'verify-restore', cron: '0 6 * * 1' },
    { id: 'buzz-dict-evolve', cron: '0 6 * * 1' },
    { id: 'release-rocket', cron: '0 4 * * *' },
  ];
  for (let i = 1; i <= hourlyZeroCount; i++) {
    base.push({ id: `hourly-job-${String(i).padStart(2, '0')}`, cron: '0 * * * *' });
  }
  return base;
}

describe('RELEASE-WINDOW-QUIET policy & shipped nightly graphs', () => {
  test('loads canonical policy and verifies shipped nightly graphs moved out of 03:00–06:30', () => {
    const policy = loadReleaseWindowQuietPolicy(REPO);
    expect(policy.quietWindow.start).toBe('03:00');
    expect(policy.quietWindow.end).toBe('06:30');
    expect(policy.quietWindow.timezone).toBe('Asia/Seoul');

    const mem = parseYaml(readFileSync(join(REPO, 'graphs/memory/memory-lifecycle.yaml'), 'utf8')) as {
      phases: { deny: string[] };
      loop: { trigger: { cron: string } };
    };
    expect(mem.loop.trigger.cron).toBe('30 0 * * *');
    expect(mem.phases.deny).toContain('release-window');
    expect(isCronInQuietWindow(mem.loop.trigger.cron, policy)).toBe(false);

    const condense = parseYaml(readFileSync(join(REPO, 'graphs/context/nightly-condense.yaml'), 'utf8')) as {
      loop: { trigger: { cron: string } };
    };
    expect(condense.loop.trigger.cron).toBe('0 1 * * *');
    expect(isCronInQuietWindow(condense.loop.trigger.cron, policy)).toBe(false);

    const docGen = parseYaml(readFileSync(join(REPO, 'graphs/doc-gen/doc-gen.yaml'), 'utf8')) as {
      loop: { trigger: { cron: string } };
    };
    expect(docGen.loop.trigger.cron).toBe('40 1 * * *');
    expect(isCronInQuietWindow(docGen.loop.trigger.cron, policy)).toBe(false);
  });

  test('aligns night chain (00:30), backup (02:20), internal-dist (install event), Mon 06:00 (07:30/07:45), and spreads 38 :00 jobs', () => {
    const policy = loadReleaseWindowQuietPolicy(REPO);
    const schedule = buildFixtureSchedule(38);
    const verdict = verifyScheduleAgainstTimeMap({
      scheduleEntries: schedule,
      timeMapText: CANONICAL_TIME_MAP,
      policy,
    });

    expect(verdict.pass).toBe(true);
    expect(verdict.verdict).toBe('pass');
    expect(verdict.mismatches).toEqual([]);
    expect(verdict.aligned).not.toBeNull();

    const aligned = verdict.aligned!;
    const byId = new Map(aligned.entries.map((e) => [e.id, e]));
    expect(aligned.quietWindowViolations).toEqual([]);
    expect(byId.get('memory-lifecycle')?.cron).toBe('30 0 * * *');
    expect(byId.get('elanous-backup')?.cron).toBe('20 2 * * *');
    expect(byId.get('publish-internal-dist')).toEqual({
      id: 'publish-internal-dist',
      kind: 'event',
      cron: null,
      events: ['installed-version.changed', 'version.published'],
      exempt: undefined,
    });
    expect(byId.get('verify-restore')?.cron).toBe('30 7 * * 1');
    expect(byId.get('buzz-dict-evolve')?.cron).toBe('45 7 * * 1');
    expect(byId.get('release-rocket')?.cron).toBe('0 4 * * *');

    expect(aligned.hourlyZeroCountBefore).toBe(38);
    expect(aligned.hourlyZeroCountAfter).toBe(0);
    expect(aligned.spreadOffsets).toHaveLength(38);
    expect(aligned.maxMinuteBucketAfter <= policy.hourlyZeroSpread.maxPerMinute).toBe(true);
    expect(isHourlyZeroCron('0 * * * *')).toBe(true);
    expect(isHourlyZeroCron('17 * * * *')).toBe(false);
  });

  test('fails closed (hold-uncomparable) when schedule table or SCHEDULE-TIME-MAP.md read fails', () => {
    const policy = loadReleaseWindowQuietPolicy(REPO);
    const schedule = buildFixtureSchedule(36);

    const noSched = verifyScheduleAgainstTimeMap({
      scheduleEntries: null,
      scheduleReadError: 'EACCES schedule table unreadable',
      timeMapText: CANONICAL_TIME_MAP,
      policy,
    });
    expect(noSched.pass).toBe(false);
    expect(noSched.verdict).toBe('hold-uncomparable');
    expect(noSched.reason).toContain('schedule-read-failed');

    const noMap = verifyScheduleAgainstTimeMap({
      scheduleEntries: schedule,
      timeMapText: null,
      timeMapReadError: 'ENOENT SCHEDULE-TIME-MAP.md missing',
      policy,
    });
    expect(noMap.pass).toBe(false);
    expect(noMap.verdict).toBe('hold-uncomparable');
    expect(noMap.reason).toContain('time-map-read-failed');

    const badMap = verifyScheduleAgainstTimeMap({
      scheduleEntries: schedule,
      timeMapText: '# incomplete map without required times\n',
      policy,
    });
    expect(badMap.pass).toBe(false);
    expect(badMap.verdict).toBe('hold-uncomparable');
    expect(badMap.reason).toContain('time-map-malformed');

    expect(() => parseScheduleTimeMap('')).toThrow('time-map-empty');
    expect(() => parseReleaseWindowQuietPolicy('version: 2\n')).toThrow('version must be 1');
  });

  test('trigger registry suppresses non-exempt crons during 03:00–06:30 KST while allowing release-window graphs', async () => {
    const policy = loadReleaseWindowQuietPolicy(REPO);
    const dir = mkdtempSync(join(tmpdir(), 'rwq-registry-'));
    tempRoots.push(dir);
    mkdirSync(join(dir, 'seat'), { recursive: true });
    const db = openTriggerRegistry(join(dir, 'state'));
    try {
      const makeDecl = (graphId: string, cron: string): TriggerDecl => ({
        graphId,
        file: `graphs/triggers/${graphId}.yaml`,
        owner: 'REL',
        cron,
        // Source: #41245 fixture-only trigger decl metadata for quiet-window tick verification.
        goal: { kind: 'file-mtime', path: '{seatState}/ok.md' },
        goalDeadlineMin: 20, // Source: #41245 fixture-only trigger decl metadata.
        maxAttempts: 2, // Source: #41245 fixture-only trigger decl metadata.
        backoffSec: [60],
        cutoverAfter: 0,
        staleAfterMin: 20, // Source: #41245 fixture-only trigger decl metadata.
        timeZone: 'Asia/Seoul',
      });

      registerTrigger(db, makeDecl('nightly-condense', '*/5 * * * *'));
      registerTrigger(db, makeDecl('release-rocket', '*/5 * * * *'));

      // 04:05 KST = 19:05 UTC previous day (inside 03:00–06:30 KST quiet window).
      const quietInstant = new Date(Date.UTC(2026, 11, 1, 19, 5, 0));
      expect(isNowInQuietWindow(quietInstant, policy)).toBe(true);

      const fired: string[] = [];
      const events = await tickTriggers(db, {
        now: () => quietInstant,
        runGraph: async (d, _input, runId) => {
          fired.push(d.graphId);
          return { status: 'done', runId };
        },
        postCard: async () => 'card#1',
        scheduleAction: async () => {},
        vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
        quietWindowPolicy: policy,
      });

      expect(fired).toEqual(['release-rocket']);
      expect(events.some((e) => e.graphId === 'nightly-condense' && e.event === 'quiet-window-skipped')).toBe(true);
      expect(events.some((e) => e.graphId === 'release-rocket' && e.event === 'fired')).toBe(true);

      // 07:35 KST = 22:35 UTC previous day (outside quiet window): non-exempt cron fires normally.
      const normalInstant = new Date(Date.UTC(2026, 11, 1, 22, 35, 0));
      expect(isNowInQuietWindow(normalInstant, policy)).toBe(false);
      fired.length = 0;
      const normalEvents = await tickTriggers(db, {
        now: () => normalInstant,
        runGraph: async (d, _input, runId) => {
          fired.push(d.graphId);
          return { status: 'done', runId };
        },
        postCard: async () => 'card#2',
        scheduleAction: async () => {},
        vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
        quietWindowPolicy: policy,
      });

      expect(fired.sort()).toEqual(['nightly-condense', 'release-rocket']);
      expect(normalEvents.some((e) => e.event === 'quiet-window-skipped')).toBe(false);
    } finally {
      db.close();
    }
  });

  test('alignScheduleTable leaves already-aligned schedules clean with zero violations', () => {
    const policy = loadReleaseWindowQuietPolicy(REPO);
    const res = alignScheduleTable([
      { id: 'memory-lifecycle', cron: '30 0 * * *' },
      { id: 'elanous-backup', cron: '20 2 * * *' },
      { id: 'verify-restore', cron: '30 7 * * 1' },
      { id: 'buzz-dict-evolve', cron: '45 7 * * 1' },
    ], policy);
    expect(res.quietWindowViolations).toEqual([]);
    expect(res.hourlyZeroCountAfter).toBe(0);
  });
});
