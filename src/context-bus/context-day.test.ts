import { expect, test, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openSurfaceEventsDb, recordEvent } from '../domains/surface-events.js';
import { emitSessionEvent } from './session-events.js';
import { recordExternalEvent } from './external-events.js';
import { recordCoordEvent } from './coord-events.js';
import { contextDay, contextDayHours, contextDayTimeline, renderContextDay, renderContextDayTimeline } from './context-day.js';

// The CLI test spawns `bin/elanous.mjs` three times; under gate load that passed Bun's 5 s default once (10-06 export run).
setDefaultTimeout(60_000);

const now = '2026-10-04T12:00:00.000Z';

test('fake bus events count per seat and external origin, boundary, latest time and absent origins without writing on read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-'));
  const path = join(dir, 'events.db');
  const db = openSurfaceEventsDb(path);
  try {
    emitSessionEvent({ seat: 'OP', kind: 'task-claimed', text: 'claim', at: '2026-10-03T12:00:00.000Z' }, { db });
    emitSessionEvent({ seat: 'OP', kind: 'task-done', text: 'done', at: '2026-10-04T08:00:00.000Z' }, { db });
    emitSessionEvent({ seat: 'TC', kind: 'asked', text: 'ask', at: '2026-10-04T10:00:00.000Z' }, { db });
    emitSessionEvent({ seat: 'MK', kind: 'guidance-changed', text: 'guide', at: '2026-10-04T09:00:00.000Z' }, { db });
    recordCoordEvent({ seat: 'UX', kind: '요청', headline: 'help', recipients: [], all: false, slot: null, deadline: null, url: 'https://example.org/ux', at: '2026-10-04T11:00:00.000Z' }, { db });
    recordExternalEvent({ origin: 'claude-code', kind: 'claimed', summary: 'claim', source: 'elanous://test/claim', at: '2026-10-04T07:00:00.000Z' }, { db });
    recordExternalEvent({ origin: 'claude-code', kind: 'guide-changed', summary: 'guide', source: 'elanous://test/guide', at: '2026-10-04T11:30:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'started', summary: 'start', source: 'elanous://test/start', at: '2026-10-04T05:00:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'finished', summary: 'result observed', source: 'elanous://test/start', at: '2026-10-04T05:30:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'exit', summary: 'process exited', source: 'elanous://test/start', at: '2026-10-04T05:31:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'started', summary: 'reused locator start', source: 'elanous://test/start', at: '2026-10-04T05:32:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'exit', summary: 'exit-only completion', source: 'elanous://test/start', at: '2026-10-04T05:33:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'started', summary: 'cross-window start', source: 'elanous://test/cross-window', at: '2026-10-03T11:59:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'finished', summary: 'cross-window result', source: 'elanous://test/cross-window', at: '2026-10-04T05:34:00.000Z' }, { db });
    recordExternalEvent({ origin: 'codex-agent-mission', kind: 'exit', summary: 'cross-window exit', source: 'elanous://test/cross-window', at: '2026-10-04T05:35:00.000Z' }, { db });
    recordExternalEvent({ origin: 'harness-child', kind: 'finished', summary: 'finish', source: 'elanous://test/finish', at: '2026-10-04T06:00:00.000Z' }, { db });
    recordExternalEvent({ origin: 'harness-child', kind: 'exit', summary: 'legacy exit completion', source: 'elanous://test/finish', at: '2026-10-04T06:30:00.000Z' }, { db });
    emitSessionEvent({ seat: 'TC', kind: 'task-done', text: 'old', at: '2026-10-03T11:59:59.999Z' }, { db });
    emitSessionEvent({ seat: 'OP', kind: 'asked', text: 'future', at: '2026-10-04T12:00:00.001Z' }, { db });
    recordEvent(db, { surface: 'unrelated', direction: 'outbound', kind: 'asked', text: 'noise', ts: '2026-10-04T10:00:00.000Z' });
    recordEvent(db, { surface: 'context:session', direction: 'outbound', kind: 'unknown', text: 'seat activity', refs: JSON.stringify({ seat: 'TC' }), ts: '2026-10-04T10:30:00.000Z' });
    const before = (db.prepare('SELECT count(*) AS n, sum(recall_count) AS recalls FROM events').get() as { n: number; recalls: number });
    const report = contextDay('24h', { now: () => new Date(now), dbPath: path });
    expect(report.since).toBe('2026-10-03T12:00:00.000Z');
    expect(report.until).toBe(now);
    expect(report.rows.map(row => [row.source, row.counts, row.lastAt, row.status])).toEqual([
      ['OP', { 'task-claimed': 1, done: 1, asked: 0, 'guidance-changed': 0 }, '2026-10-04T08:00:00.000Z', '들어옴'],
      ['TC', { 'task-claimed': 0, done: 0, asked: 1, 'guidance-changed': 0 }, '2026-10-04T10:30:00.000Z', '들어옴'],
      ['MK', { 'task-claimed': 0, done: 0, asked: 0, 'guidance-changed': 1 }, '2026-10-04T09:00:00.000Z', '들어옴'],
      ['UX', { 'task-claimed': 0, done: 0, asked: 1, 'guidance-changed': 0 }, '2026-10-04T11:00:00.000Z', '들어옴'],
      ['claude-code', { 'task-claimed': 1, done: 0, asked: 0, 'guidance-changed': 1 }, '2026-10-04T11:30:00.000Z', '들어옴'],
      ['codex-agent-mission', { 'task-claimed': 2, done: 3, asked: 0, 'guidance-changed': 0 }, '2026-10-04T05:35:00.000Z', '들어옴'],
      ['harness-child', { 'task-claimed': 0, done: 2, asked: 0, 'guidance-changed': 0 }, '2026-10-04T06:30:00.000Z', '들어옴'],
    ]);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    const memberEvents = contextDayTimeline('24h', { now: () => new Date(now), dbPath: path }).events
      .filter(event => event.source === 'codex-agent-mission');
    expect(memberEvents.map(({ kind }) => kind)).toEqual(['task-claimed', 'done', 'other', 'task-claimed', 'done', 'done', 'other']);
    expect(memberEvents[2]?.summary).toBe('process exited');
    expect(memberEvents[4]?.summary).toBe('exit-only completion');
    expect(memberEvents[5]?.summary).toBe('cross-window result');
    expect(memberEvents[6]?.summary).toBe('cross-window exit');
    const harnessEvents = contextDayTimeline('24h', { now: () => new Date(now), dbPath: path }).events
      .filter(event => event.source === 'harness-child');
    expect(harnessEvents.map(({ kind }) => kind)).toEqual(['done', 'done']);
    expect(renderContextDay(report)).toContain('| OP | 1 | 1 | 0 | 0 | 2026-10-04T08:00:00.000Z | 들어옴 |');
    expect((db.prepare('SELECT count(*) AS n, sum(recall_count) AS recalls FROM events').get())).toEqual(before);
    const short = contextDay('1h', { now: () => new Date(now), dbPath: path });
    expect(short.rows.find(row => row.source === 'claude-code')).toMatchObject({ status: '들어옴', lastAt: '2026-10-04T11:30:00.000Z' });
    expect(short.rows.find(row => row.source === 'harness-child')).toMatchObject({ status: '안 들어옴', lastAt: null });
    expect(renderContextDay(short)).toContain('| harness-child | 0 | 0 | 0 | 0 | — | 안 들어옴 |');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('missing bus remains absent and does not create a store; invalid windows fail closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-empty-'));
  try {
    const path = join(dir, 'missing.db');
    const report = contextDay(undefined, { now: () => new Date(now), dbPath: path });
    expect(report.rows).toHaveLength(7);
    expect(report.rows.every(row => row.status === '안 들어옴' && row.lastAt === null)).toBe(true);
    expect(() => statSync(path)).toThrow();
    for (const bad of ['0h', '-1h', '1.5h', '24', '99999999999999999999h']) expect(() => contextDayHours(bad)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('timeline orders five events from seat, channel and external sources in KST, and filters TC', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-timeline-'));
  const path = join(dir, 'events.db');
  const db = openSurfaceEventsDb(path);
  try {
    recordExternalEvent({ origin: 'claude-code', kind: 'claimed', summary: 'external work', source: 'elanous://work/1', at: '2026-10-04T09:00:00.000Z' }, { db });
    emitSessionEvent({ seat: 'TC', kind: 'asked', text: 'question', ref: 'item-1', at: '2026-10-04T07:00:00.000Z' }, { db });
    recordCoordEvent({ seat: 'OP', kind: '요청', headline: 'coord request', recipients: [], all: false, slot: null, deadline: null, url: 'https://example.org/coord', at: '2026-10-04T08:00:00.000Z' }, { db });
    emitSessionEvent({ seat: 'TC', kind: 'task-done', text: 'completed', at: '2026-10-04T10:00:00.000Z' }, { db });
    recordEvent(db, { surface: 'context:session', direction: 'outbound', kind: 'unrecognized', text: 'PRIVATE TEXT', summary: 'public summary', refs: JSON.stringify({ seat: 'MK', url: 'file:///private' }), ts: '2026-10-04T11:00:00.000Z' });
    const before = db.prepare('SELECT count(*) AS n, sum(recall_count) AS recalls FROM events').get();
    const report = contextDayTimeline('24h', { now: () => new Date(now), dbPath: path });
    expect(report).toEqual({ since: '2026-10-03T12:00:00.000Z', until: now, events: [
      { at: '2026-10-04T07:00:00.000Z', source: 'TC', kind: 'asked', summary: 'question', link: 'elanous://context/ref/item-1' },
      { at: '2026-10-04T08:00:00.000Z', source: 'OP', kind: 'asked', summary: 'coord request', link: 'https://example.org/coord' },
      { at: '2026-10-04T09:00:00.000Z', source: 'claude-code', kind: 'task-claimed', summary: 'external work', link: 'elanous://work/1' },
      { at: '2026-10-04T10:00:00.000Z', source: 'TC', kind: 'done', summary: 'completed', link: null },
      { at: '2026-10-04T11:00:00.000Z', source: 'MK', kind: 'other', summary: 'public summary', link: null },
    ] });
    const rendered = renderContextDayTimeline(report, path);
    expect(rendered).toContain('2026-10-03 21:00 KST ~ 2026-10-04 21:00 KST');
    expect(rendered).toContain('16:00 KST · TC · asked · question · elanous://context/ref/item-1');
    expect(rendered).toContain('5건 · 출처 4곳');
    expect(rendered.split('\n').slice(1, -1).map(line => line.slice(0, 11))).toEqual([
      '16:00 KST ·', '17:00 KST ·', '18:00 KST ·', '19:00 KST ·', '20:00 KST ·',
    ]);
    expect(rendered).not.toContain('PRIVATE TEXT');
    expect(contextDayTimeline('24h', { now: () => new Date(now), dbPath: path, seat: 'TC' }).events).toEqual([report.events[0], report.events[3]]);
    expect(db.prepare('SELECT count(*) AS n, sum(recall_count) AS recalls FROM events').get()).toEqual(before);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('timeline renders control characters in a journal summary as one event line without changing its JSON value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-summary-'));
  const path = join(dir, 'events.db');
  const db = openSurfaceEventsDb(path);
  try {
    const summary = 'first\nsecond\rthird\tpart\u0000end\u007fmore\u0085next\u2028last\u2029done';
    recordEvent(db, { surface: 'context:session', direction: 'outbound', kind: 'asked', text: 'PRIVATE TEXT',
      summary, refs: JSON.stringify({ seat: 'TC' }), ts: '2026-10-04T09:00:00.000Z' });
    const report = contextDayTimeline('24h', { now: () => new Date(now), dbPath: path });
    expect(report.events).toHaveLength(1);
    expect(report.events[0]?.summary).toBe(summary);
    const rendered = renderContextDayTimeline(report, path);
    expect(rendered.split('\n')).toHaveLength(3);
    expect(rendered.split('\n')[1]).toBe('18:00 KST · TC · asked · first second third part end more next last done · —');
    expect(rendered).toEndWith('1건 · 출처 1곳');
    expect(rendered).not.toContain('PRIVATE TEXT');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('external events never become seat events and missing store renders its inspected path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-timeline-empty-'));
  const path = join(dir, 'missing.db');
  try {
    const empty = contextDayTimeline('24h', { now: () => new Date(now), dbPath: path });
    expect(empty.events).toEqual([]);
    expect(renderContextDayTimeline(empty, path)).toContain(`이 창에 사건 0건 — 원장 경로: ${path}`);
    expect(existsSync(path)).toBe(false);
    const db = openSurfaceEventsDb(path);
    try {
      recordEvent(db, { surface: 'context:external', direction: 'outbound', kind: 'asked', text: 'secret', summary: 'external only', refs: JSON.stringify({ seat: 'TC', origin: 'claude-code' }), ts: '2026-10-04T09:00:00.000Z' });
      recordEvent(db, { surface: 'context:external', direction: 'outbound', kind: 'asked', text: 'secret', summary: 'false seat', refs: JSON.stringify({ seat: 'TC', origin: 'TC' }), ts: '2026-10-04T09:01:00.000Z' });
      recordEvent(db, { surface: 'context:session', direction: 'outbound', kind: 'asked', text: 'secret', summary: 'false external', refs: JSON.stringify({ seat: 'claude-code', origin: 'claude-code' }), ts: '2026-10-04T09:02:00.000Z' });
      expect(contextDayTimeline('24h', { now: () => new Date(now), dbPath: path, seat: 'TC' }).events).toEqual([]);
      expect(contextDayTimeline('24h', { now: () => new Date(now), dbPath: path }).events.map(event => event.summary)).toEqual(['external only']);
      expect(() => contextDayTimeline('24h', { now: () => new Date(now), dbPath: path, seat: 'unknown' as 'TC' })).toThrow('unknown --seat: unknown');
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI JSON reads an isolated fake bus without altering its store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-cli-'));
  const path = join(dir, 'surface_events.db');
  const db = openSurfaceEventsDb(path);
  try {
    emitSessionEvent({ seat: 'OP', kind: 'task-done', text: 'done' }, { db });
    const root = resolve(import.meta.dir, '../..');
    const result = Bun.spawnSync(['bun', 'bin/elanous.mjs', '--config-dir', dir, 'context', 'day', '--json'], {
      cwd: root, env: { ...process.env, ELANOUS_STATE_DIR: dir }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(new TextDecoder().decode(result.stdout)) as ReturnType<typeof contextDay>;
    expect(report.rows.find(row => row.source === 'OP')).toMatchObject({ status: '들어옴', counts: { done: 1 } });
    expect(report.rows.find(row => row.source === 'claude-code')).toMatchObject({ status: '안 들어옴', lastAt: null });
    expect(report.rows).toHaveLength(7);
    expect(existsSync(join(dir, 'config.json'))).toBe(false);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('CLI exposes the context day options in the real command tree', () => {
  const root = resolve(import.meta.dir, '../..');
  const result = Bun.spawnSync(['bun', 'bin/elanous.mjs', '--test', 'context', 'day', '--help'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(0);
  const output = new TextDecoder().decode(result.stdout);
  expect(output).toContain('Usage: elanous context day [options]');
  expect(output).toContain('--since <hours>');
  expect(output).toContain('--json');
  expect(output).toContain('--timeline');
  expect(output).toContain('--seat <source>');
});

test('CLI timeline JSON filters one source and rejects unknown seats with exit 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-day-timeline-cli-'));
  const path = join(dir, 'surface_events.db');
  const db = openSurfaceEventsDb(path);
  try {
    emitSessionEvent({ seat: 'TC', kind: 'asked', text: 'ask' }, { db });
    recordExternalEvent({ origin: 'claude-code', kind: 'claimed', summary: 'work', source: 'elanous://work/1' }, { db });
    const root = resolve(import.meta.dir, '../..');
    const invoke = (...args: string[]) => Bun.spawnSync(['bun', 'bin/elanous.mjs', '--config-dir', dir, 'context', 'day', ...args], {
      cwd: root, env: { ...process.env, ELANOUS_STATE_DIR: dir }, stdout: 'pipe', stderr: 'pipe',
    });
    const result = invoke('--timeline', '--seat', 'TC', '--json');
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(new TextDecoder().decode(result.stdout)) as ReturnType<typeof contextDayTimeline>;
    expect(Object.keys(report)).toEqual(['since', 'until', 'events']);
    expect(report.events.map(event => [event.source, event.kind, event.summary])).toEqual([['TC', 'asked', 'ask']]);
    const human = invoke('--timeline', '--seat', 'TC');
    expect(human.exitCode).toBe(0);
    const humanText = new TextDecoder().decode(human.stdout);
    expect(humanText).toContain('KST · TC · asked · ask · —');
    expect(humanText).toContain('1건 · 출처 1곳');
    expect(humanText).not.toContain('claude-code');
    const unknown = invoke('--timeline', '--seat', 'unrecognized');
    expect(unknown.exitCode).toBe(2);
    expect(new TextDecoder().decode(unknown.stderr)).toContain('unknown --seat: unrecognized');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
