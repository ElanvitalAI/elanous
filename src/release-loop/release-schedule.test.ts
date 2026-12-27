import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { formatSchedule, getSchedule, listSchedules, setSchedule, dueReleaseCutEvents, emitDueReleaseCutEvents, planIncrementalSweepTick } from './release-schedule.js';
import { addItem } from './checklist.js';
import { absentCutScheduleFacts } from '../loops/trigger-facts.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../loops/trigger-conditions.js';
import { runGraph } from '../graph-runner/runner.js';
import { writeReleaseGraphFixture } from '../../test/helpers/release-graph-fixture.js';
import { runUnattendedRelease } from '../../scripts/release-loop/unattended-release.js';
import { graphScheduleEntries } from '../workflow-runtime/triggers/registry.js';
import { parse as yaml } from 'yaml';

let dir = '';
function setup() { dir = mkdtempSync(join(tmpdir(), 'release-schedule-')); setElanousConfigDir(dir); }
afterEach(() => { resetElanousConfigDir(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

test('SWEEP-INCREMENTAL-CRON: three fake-clock sweeps report certificate age and dirty count, then pre-cut once', () => {
  const start = Date.parse('2026-11-11T00:00:00Z');
  const cutAt = new Date(start + 11 * 3_600_000).toISOString();
  let lastSweepAt: string | null = null;
  for (const [hours, dirty] of [[0, 2], [3, 1], [6, 0]]) {
    const now = new Date(start + hours * 3_600_000).toISOString();
    expect(planIncrementalSweepTick({ now, cutAt, lastSweepAt, certificateMeasuredAt: start, dirtyFiles: dirty }))
      .toMatchObject({ reason: 'cadence', certificateAgeMs: hours * 3_600_000, dirtyFiles: dirty });
    lastSweepAt = now;
  }
  const preCut = new Date(start + 9.5 * 3_600_000).toISOString();
  expect(planIncrementalSweepTick({ now: preCut, cutAt, lastSweepAt, certificateMeasuredAt: start, dirtyFiles: 1 }))
    .toMatchObject({ reason: 'pre-cut', dueAt: preCut, dirtyFiles: 1 });
  expect(planIncrementalSweepTick({ now: preCut, cutAt, lastSweepAt: preCut, certificateMeasuredAt: start, dirtyFiles: 1 })).toBeNull();
  expect(planIncrementalSweepTick({ now: new Date(start + 4 * 3_600_000).toISOString(), cutAt,
    lastSweepAt: new Date(start).toISOString(), certificateMeasuredAt: start, dirtyFiles: 1 }))
    .toMatchObject({ reason: 'cadence', dueAt: new Date(start + 3 * 3_600_000).toISOString() });
  expect(planIncrementalSweepTick({ now: cutAt, cutAt, lastSweepAt, certificateMeasuredAt: start, dirtyFiles: 1 })).toBeNull();
});

test('판별 UTC 저장 · KST 표시 · 순서 · 이력의 from/to 및 관측', () => {
  setup();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const first = setSchedule('0.2.10', { cutAt: '2026-10-03T08:00+09:00', landBy: '2026-10-03T06:30+09:00' }, 'OP');
    expect(first).toMatchObject({ version: '0.2.10', cutAt: '2026-10-02T23:00:00.000Z', landBy: '2026-10-02T21:30:00.000Z', updatedBy: 'OP' });
    expect(formatSchedule(first)).toBe('0.2.10 컷 10-03(토) 08:00 KST · 착지 마감 06:30');
    expect(formatSchedule({ ...first, landBy: '2026-10-01T21:30:00.000Z' })).toBe('0.2.10 컷 10-03(토) 08:00 KST · 착지 마감 10-02(금) 06:30 KST');
    expect(getSchedule('0.2.10')).toEqual(first);
    const second = setSchedule('0.2.10', { cutAt: '2026-10-03T09:00+09:00', landBy: '2026-10-03T07:00+09:00' }, 'TC');
    expect(listSchedules()).toEqual([second]);
    const db = new Database(join(dir, 'release/features.sqlite'));
    try {
      expect(db.query('SELECT feature_id, field, "from", "to", by FROM events WHERE version = ? ORDER BY seq').all('0.2.10')).toEqual([
        { feature_id: '@version', field: 'cut_at', from: 'null', to: '"2026-10-02T23:00:00.000Z"', by: 'OP' },
        { feature_id: '@version', field: 'land_by', from: 'null', to: '"2026-10-02T21:30:00.000Z"', by: 'OP' },
        { feature_id: '@version', field: 'cut_at', from: '"2026-10-02T23:00:00.000Z"', to: '"2026-10-03T00:00:00.000Z"', by: 'TC' },
        { feature_id: '@version', field: 'land_by', from: '"2026-10-02T21:30:00.000Z"', to: '"2026-10-02T22:00:00.000Z"', by: 'TC' },
      ]);
      expect(db.query('SELECT version, cut_at, land_by, updated_by FROM release_schedules').all()).toEqual([
        { version: '0.2.10', cut_at: second.cutAt, land_by: second.landBy, updated_by: 'TC' },
      ]);
      setSchedule('0.2.10', { cutAt: '2026-10-03T09:00+09:00' }, 'TC');
      expect(db.query('SELECT COUNT(*) AS n FROM events').get()).toEqual({ n: 4 });
    } finally { db.close(); }
    expect(log).toHaveBeenCalledWith('release.schedule', 'set', { version: '0.2.10', cutAt: first.cutAt, landBy: first.landBy });
    expect(log).toHaveBeenCalledWith('release.schedule', 'read', { version: '0.2.10', cutAt: first.cutAt, landBy: first.landBy });
  } finally { log.mockRestore(); }
});

test('rehearsal time persists across reads and rejects a time at or after cut', () => {
  setup();
  const first = setSchedule('0.2.11', { cutAt: '2026-10-03T09:00+09:00', rehearsalAt: '2026-10-03T08:00+09:00' }, 'OP');
  expect(first.rehearsalAt).toBe('2026-10-02T23:00:00.000Z');
  expect(formatSchedule(first)).toContain('리허설 10-03(토) 08:00 KST');
  expect(getSchedule('0.2.11')?.rehearsalAt).toBe(first.rehearsalAt);
  expect(listSchedules().find(s => s.version === '0.2.11')?.rehearsalAt).toBe(first.rehearsalAt);
  expect(() => setSchedule('0.2.11', { rehearsalAt: '2026-10-03T09:00+09:00' }, 'OP')).toThrow();
  expect(() => setSchedule('0.2.11', { cutAt: '2026-10-03T08:00+09:00' }, 'OP')).toThrow();
  expect(getSchedule('0.2.11')?.rehearsalAt).toBe(first.rehearsalAt);
  expect(getSchedule('0.2.11')?.cutAt).toBe(first.cutAt);
  const db = new Database(join(dir, 'release/features.sqlite'));
  try {
    expect(db.query('SELECT rehearsal_at FROM release_schedules WHERE version = ?').get('0.2.11')).toEqual({ rehearsal_at: first.rehearsalAt });
    expect(db.query('SELECT field, "from", "to" FROM events WHERE version = ? AND field = ?').all('0.2.11', 'rehearsal_at')).toEqual([
      { field: 'rehearsal_at', from: 'null', to: JSON.stringify(first.rehearsalAt) },
    ]);
  } finally { db.close(); }
});

test('시각은 오프셋 포함 ISO 만 · 잘못된 날짜나 비어 있는 첫 컷 거부', () => {
  setup();
  for (const value of ['2026-10-03T08:00', '2026-10-03 08:00', '2026-10-03T08:00+24:00', '2026-02-30T08:00+09:00']) {
    expect(() => setSchedule('0.2.10', { cutAt: value }, 'OP')).toThrow();
  }
  expect(() => setSchedule('0.2.10', { landBy: '2026-10-03T06:30+09:00' }, 'OP')).toThrow('--cut-at');
  expect(getSchedule('0.2.10')).toBeNull();
});

test('setSchedule rejects a landing-day change that overloads scheduled CEO work', () => {
  setup();
  const day = '2026-10-03';
  const day2 = '2026-10-04';
  const landing = (date: string) => `${date}T06:30:00+09:00`;
  setSchedule('0.2.10', { cutAt: landing(day), landBy: landing(day) }, 'OP');
  setSchedule('0.2.11', { cutAt: landing(day2), landBy: landing(day2) }, 'OP');
  addItem('0.2.10', { id: 'first', title: 'first', owner: 'TC', ceoMinutes: 20 });
  addItem('0.2.11', { id: 'second', title: 'second', owner: 'UX', ceoMinutes: 20 });

  expect(() => setSchedule('0.2.11', { landBy: landing(day) }, 'OP')).toThrow('대표 손 과부하');
  expect(getSchedule('0.2.11')?.landBy).toBe('2026-10-03T21:30:00.000Z');
});

test('옛 피처 DB 는 기존 칸·이벤트 보존한 채 판 표만 추가한다', () => {
  setup();
  mkdirSync(join(dir, 'release'));
  const db = new Database(join(dir, 'release/features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL REFERENCES features(id), version TEXT NOT NULL, status TEXT NOT NULL, disposition TEXT, evidence TEXT, title_override TEXT, owner TEXT, kind TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY(feature_id, version));
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, by TEXT NOT NULL, feature_id TEXT NOT NULL, version TEXT NOT NULL, field TEXT NOT NULL, "from" TEXT, "to" TEXT, released TEXT NOT NULL, dev TEXT NOT NULL);
    CREATE TABLE evidence (feature_id TEXT NOT NULL, version TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL);
    CREATE TABLE imported_versions (version TEXT PRIMARY KEY, json_hash TEXT, imported_at TEXT);
    INSERT INTO features VALUES ('K1', '보존', NULL, NULL, '2026-10-01T00:00:00Z');`);
  db.close();
  expect(listSchedules()).toEqual([]);
  const row = setSchedule('0.2.11', { cutAt: '2026-10-04T08:00+09:00' }, 'OP');
  expect(row.landBy).toBeNull();
  const migrated = new Database(join(dir, 'release/features.sqlite'));
  expect(migrated.query('SELECT title FROM features WHERE id = ?').get('K1')).toEqual({ title: '보존' });
  expect(migrated.query('SELECT name FROM sqlite_master WHERE name = ?').get('release_schedules')).toEqual({ name: 'release_schedules' });
  migrated.close();
});

test('컷 일정 사건이 구독한 그래프를 손 명령 없이 한 번 시작한다', async () => {
  setup();
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  mkdirSync(join(dir, 'release', '0.2.9'), { recursive: true });
  writeFileSync(join(dir, 'release', '0.2.9', 'release.json'), JSON.stringify({ version: '0.2.9', publishedAt: '2026-10-01T00:00:00Z' }));
  const cutAt = '2026-10-03T08:00+09:00';
  setSchedule('0.2.10', { cutAt }, 'OP');
  const graphFile = join(dir, 'release-event.yaml');
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  writeReleaseGraphFixture(graphFile, `graph_id: release-loop
loop:
  trigger:
    events: [manual, release.cut.due]
version: 1
entry_node: done
terminal_nodes: [done]
nodes:
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges: []
`);
  expect(dueReleaseCutEvents('2026-10-02T22:59:59Z', dir)).toEqual([]);
  const now = '2026-10-02T23:00:01Z';
  const started: string[] = [];
  const emit = async (event: { type: string; id: string; version: string }) => {
    const fired = await runUnattendedRelease({ version: event.version,
      triggerEvent: event as { id: string; type: 'release.cut.due'; version: string; cutAt: string; at: string } }, {
      ledgerRoot: dir, assertCliCurrent: () => {}, config: { gatePodPool: 'test-pool' },
      checklist: () => ({ ok: true, red: [], undecided: [], blocked: [] }),
      graph: (_path, options) => runGraph(graphFile, options),
    });
    expect(fired.state?.status).toBe('done');
    started.push(fired.state!.runId);
  };
  const first = await emitDueReleaseCutEvents(now, emit, dir);
  expect(first).toMatchObject([{ type: 'release.cut.due', version: '0.2.10' }]);
  expect(log).toHaveBeenCalledWith('release.schedule', 'cut-event-emitted', expect.objectContaining({ version: '0.2.10', eta: null }));
  expect(log).not.toHaveBeenCalledWith('release.schedule', 'countdown-started', expect.anything());
  log.mockRestore();
  expect(started).toHaveLength(1);
  expect(await emitDueReleaseCutEvents(now, emit, dir)).toEqual([]);
  expect(readdirSync(join(dir, 'graph-runs', 'release-loop')).filter(name => name.endsWith('.json'))).toHaveLength(1);
  const run = JSON.parse(readFileSync(join(dir, 'graph-runs', 'release-loop', `${started[0]}.json`), 'utf8'));
  expect(run.input.triggerEvent.id).toBe(first[0]!.id);
  const claims = join(dir, 'release', 'cut-events');
  const claim = join(claims, readdirSync(claims)[0]!);
  writeFileSync(claim, JSON.stringify({ status: 'pending', pid: 999999 }));
  expect(await emitDueReleaseCutEvents(now, emit, dir)).toEqual([]);
  expect(JSON.parse(readFileSync(claim, 'utf8'))).toMatchObject({ status: 'emitted', recovered: true });
  expect(started).toHaveLength(1);
});

test('missing scheduled release produces absent facts; a matching release run suppresses them', () => {
  setup();
  setSchedule('0.4.7', { cutAt: '2026-12-06T19:00:00Z' }, 'OP');
  expect(absentCutScheduleFacts(dir, new Date('2026-12-06T18:59:00Z'))).toEqual({});
  expect(absentCutScheduleFacts(dir, new Date('2026-12-06T19:10:00Z'))).toMatchObject({
    'release.absentCut.version': '0.4.7', 'release.absentCut.cutAt': '2026-12-06T19:00:00.000Z',
  });
  mkdirSync(join(dir, 'release-graph', '0.4.7'), { recursive: true });
  writeFileSync(join(dir, 'release-graph', '0.4.7', 'state.json'), '{}');
  expect(absentCutScheduleFacts(dir, new Date('2026-12-06T19:10:00Z'))).toEqual({});
});

test('scheduled missing run meets the real trigger at cut plus ten minutes, but an existing run does not', async () => {
  setup();
  setSchedule('0.4.7', { cutAt: '2026-12-06T19:00:00Z' }, 'OP');
  const graph = readGraphFile(join(import.meta.dir, '../../graphs/triggers/outcome-cut-run-absent.yaml'));
  const predicate = parsePredicate(graph.loop.trigger.condition.predicate);
  const evaluate = (iso: string) => {
    const now = new Date(iso);
    return evaluatePredicate(predicate, { now: () => now } as ConditionProbes, {
      expand: s => s, sinceIso: '', facts: absentCutScheduleFacts(dir, now),
    });
  };
  expect((await evaluate('2026-12-06T19:09:59Z')).met).toBe(false);
  expect((await evaluate('2026-12-06T19:10:00Z')).met).toBe(true);
  mkdirSync(join(dir, 'release-graph', '0.4.7'), { recursive: true });
  writeFileSync(join(dir, 'release-graph', '0.4.7', 'state.json'), '{}');
  expect((await evaluate('2026-12-06T19:10:00Z')).met).toBe(false);
});

test('실제 릴리스 그래프는 컷 사건과 스케줄러 tick을 모두 선언한다', () => {
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
    loop: { trigger: { events: string[] } } };
  expect(graph.loop.trigger.events).toContain('release.cut.due');
  expect(graphScheduleEntries(graph)).toMatchObject([{
    workflowName: 'graph:release-loop', trigger: { type: 'cron', cron: '* * * * *' },
  }]);
});
