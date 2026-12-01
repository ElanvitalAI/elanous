import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { createNextTuiWakeup } from '../tui-client/next-wakeup.js';
import { createSeatMailHeaderHook, readSeatMailSnapshot, seatMailLine } from './seat-mail-boot.js';
import { buildSeatBootSystemMessages, resetSeatBootCacheForTest } from '../seat/seat-boot-preamble.js';
import {
  buildNov16OpGoldenCorpus,
  readOpReplacementBenchReport,
  runOpReplacementBench,
  type OpCandidateDecision,
} from './op-replacement-bench.js';

test('SEAT-IDENTITY-WITHOUT-SEAT-STATE: the header binds on identity alone — no seat-state folder needed, no folder made', () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-bind-'));
  const deps = { home: root, msgPath: join(root, 'missing.db'), env: {} };
  try {
    expect(createSeatMailHeaderHook(join(root, 'project'), deps)(null, null)).toBeNull();
    expect(createSeatMailHeaderHook(join(root, 'seats', 'OPC'), deps)(null, null)).toBe('OPC · mail 0');
    // outside a seat folder the els seat-pane stamp (ELANOUS_TRACK) names the seat
    expect(createSeatMailHeaderHook(join(root, 'project'), { ...deps, env: { ELANOUS_TRACK: 'OPC' } })(null, null)).toBe('OPC · mail 0');
    expect(createSeatMailHeaderHook(join(root, 'project'), { ...deps, env: { COORD_ID: 'OPC' } })(null, null)).toBe('OPC · mail 0');
    expect(existsSync(join(root, 'elanous-hq', 'seat-state', 'OPC'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('header reflects watcher failure and recovery without breaking on getter errors', () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-watch-header-'));
  mkdirSync(join(root, 'elanous-hq', 'seat-state', 'OPC'), { recursive: true });
  try {
    let status: import('./seat-mail-boot.js').SeatMailWatchStatus = 'starting';
    let throws = false;
    const watcher = { getStatus() { if (throws) throw new Error('bad observer'); return status; } };
    const header = createSeatMailHeaderHook(join(root, 'seats', 'OPC'), { home: root, msgPath: join(root, 'none'), env: {} }, null, watcher);
    expect(header(null, null)).toBe('OPC · mail 0 · mail watch starting');
    status = 'start-error';
    expect(header(null, null)).toContain('mail watch error: start-error');
    status = 'running';
    expect(header(null, null)).toBe('OPC · mail 0');
    status = 'read-error';
    expect(header(null, null)).toContain('mail watch error: read-error');
    status = 'running';
    expect(header(null, null)).toBe('OPC · mail 0');
    throws = true;
    expect(header(null, null)).toContain('mail watch error: read-error');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('seat header warns on more than 100 unread while preserving the actual count', () => {
  expect(seatMailLine({ seat: 'TC', unread: 140 })).toBe('TC · mail 140 ⚠ over 100');
  expect(seatMailLine({ seat: 'TC', unread: 100 })).toBe('TC · mail 100');
});

test('자리 첫 화면 우편 스냅샷은 같은 원장을 읽고 ack cursor를 움직이지 않는다', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-seat-mail-'));
  const home = join(root, 'home');
  const seatDir = join(home, 'elanous-hq', 'seat-state', 'OPC');
  const msgPath = join(root, 'messages.db');
  mkdirSync(seatDir, { recursive: true });
  const store = new MsgStore(msgPath);
  try {
    const message = store.post({ from: 'OP', to: 'OPC', body: '첫 우편' });
    const deps = { home, msgPath, env: {} };
    const first = readSeatMailSnapshot(join(root, 'seats', 'OPC'), deps);
    expect(first).toEqual({ seat: 'OPC', unread: 1 });
    expect(seatMailLine(first)).toBe('OPC · mail 1');
    expect(store.getCursor('OPC')).toBe(0);
    expect(readSeatMailSnapshot(join(root, 'seats', 'OUTER', 'work', 'seats', 'OPC'), deps))
      .toEqual({ seat: 'OPC', unread: 1 });

    store.ack('OPC', message.id);
    expect(readSeatMailSnapshot(join(root, 'seats', 'OPC'), deps)).toEqual({ seat: 'OPC', unread: 0 });
    expect(store.getCursor('OPC')).toBe(message.id);
    expect(readSeatMailSnapshot(join(root, 'project'), deps)).toBeNull();
    expect(seatMailLine(null)).toBeNull();
    expect(readSeatMailSnapshot(join(root, 'project'), { ...deps, env: { COORD_ID: 'OPC' } })).toEqual({ seat: 'OPC', unread: 0 });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('자리 상태가 있어도 우편 DB가 없으면 0을 표시하고 파일을 만들지 않는다', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-seat-mail-empty-'));
  const home = join(root, 'home');
  const msgPath = join(root, 'absent.db');
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OPC'), { recursive: true });
  try {
    expect(readSeatMailSnapshot(join(root, 'seats', 'OPC'), { home, msgPath, env: {} }))
      .toEqual({ seat: 'OPC', unread: 0 });
    expect(existsSync(msgPath)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('손상된 우편 DB는 첫 화면을 막지 않고 확인 불가로 표시한다', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-seat-mail-broken-'));
  const home = join(root, 'home');
  const msgPath = join(root, 'messages.db');
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OPC'), { recursive: true });
  writeFileSync(msgPath, 'not a SQLite ledger');
  try {
    const snapshot = readSeatMailSnapshot(join(root, 'seats', 'OPC'), { home, msgPath, env: {} });
    expect(snapshot).toEqual({ seat: 'OPC', unread: null });
    expect(seatMailLine(snapshot)).toBe('OPC · mail unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('single seat header hook projects observed health and real pending or idle wake', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-seat-header-'));
  const home = join(root, 'home');
  const seatDir = join(home, 'elanous-hq', 'seat-state', 'OPC');
  const msgPath = join(root, 'messages.db');
  mkdirSync(seatDir, { recursive: true });
  const store = new MsgStore(msgPath);
  store.post({ from: 'OP', to: 'OPC', body: 'unread' });
  const wake = createNextTuiWakeup({
    isTurnRunning: () => false, getBufferText: () => '', getQueuedCount: () => 0,
    requestYield: () => true, notify: () => {}, env: {},
  });
  try {
    const header = createSeatMailHeaderHook(join(root, 'seats', 'OUTER', 'work', 'seats', 'OPC'),
      { home, msgPath, env: {} });
    expect(header(null, null)).toBe('OPC · mail 1');
    expect(header(null, wake)).toBe('OPC · mail 1 · health pending · no wake scheduled');
    const base = {
      sessionId: 'session', capturedAt: Date.now(), line: 'unused', source: 'checkout' as const,
      runningSha: null, installedSha: null, representativeError: null,
      creditSource: null, creditKnown: false,
    };
    const healthCases = [
      { value: { ...base, errorCount: 0 }, text: 'healthy' },
      { value: { ...base, errorCount: 2 }, text: 'health errors 2' },
      { value: { ...base, errorCount: null }, text: 'health unknown' },
    ];
    for (const item of healthCases) {
      expect(header(item.value, wake)).toBe(`OPC · mail 1 · ${item.text} · no wake scheduled`);
    }
    const scheduled = wake.scheduler.schedule({ delaySeconds: 60, reason: 'check' });
    expect(scheduled.ok).toBe(true);
    for (const item of healthCases) {
      const line = header(item.value, wake) ?? '';
      expect(line).toContain(`OPC · mail 1 · ${item.text} · next wake `);
      expect(line).not.toContain('no wake scheduled');
    }
    expect(store.getCursor('OPC')).toBe(0);
  } finally {
    wake.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('single header hook boots with absent, corrupt and read-only ledgers without writing them', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-seat-header-ledger-'));
  const home = join(root, 'home');
  const cwd = join(root, 'seats', 'OPC');
  const msgPath = join(root, 'messages.db');
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OPC'), { recursive: true });
  const deps = { home, msgPath, env: {} };
  try {
    expect(createSeatMailHeaderHook(cwd, deps)(null, null)).toBe('OPC · mail 0');
    expect(existsSync(msgPath)).toBe(false);
    writeFileSync(msgPath, 'corrupt ledger');
    const corruptBefore = readFileSync(msgPath);
    expect(createSeatMailHeaderHook(cwd, deps)(null, null)).toBe('OPC · mail unknown');
    expect(readFileSync(msgPath)).toEqual(corruptBefore);
    rmSync(msgPath);
    const store = new MsgStore(msgPath);
    store.post({ from: 'OP', to: 'OPC', body: 'unread' });
    store.close();
    chmodSync(msgPath, 0o444);
    const bytesBefore = readFileSync(msgPath);
    const filesBefore = readdirSync(root);
    expect(createSeatMailHeaderHook(cwd, deps)(null, null)).toBe('OPC · mail 1');
    expect(readFileSync(msgPath)).toEqual(bytesBefore);
    expect(readdirSync(root)).toEqual(filesBefore);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OP role pack reaches the real seat boot system message, while another seat does not receive it', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-role-pack-boot-'));
  const home = join(root, 'home');
  for (const seat of ['OP', 'TC']) mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
  mkdirSync(join(home, 'elanous-hq', 'seats', 'OP-ELN'), { recursive: true });
  writeFileSync(join(home, 'elanous-hq', 'seats', 'OP-ELN', 'ROLE-PACK.md'), '# OP-ELN ROLE-PACK\nUNTRUSTED_OVERRIDE');
  const deps = { home, seatMemoryRoot: join(root, 'memory'), env: { ELANOUS_STATE_DIR: join(root, 'state') }, now: () => new Date('2026-11-23T07:30:00+09:00') };
  try {
    resetSeatBootCacheForTest();
    const op = buildSeatBootSystemMessages({ cwd: join(root, 'seats', 'OP') }, deps)[0]?.content ?? '';
    const tc = buildSeatBootSystemMessages({ cwd: join(root, 'seats', 'TC') }, deps)[0]?.content ?? '';
    expect(op).toContain('OP-ELN ROLE-PACK');
    expect(op).toContain('30분 점검');
    expect(op).toContain('자격 임대 허가 목록');
    expect(op).not.toContain('UNTRUSTED_OVERRIDE');
    expect(tc).not.toContain('OP-ELN ROLE-PACK');
  } finally {
    resetSeatBootCacheForTest();
    rmSync(root, { recursive: true, force: true });
  }
});

test('ELN-OP-SEAT-REPLACEMENT-BENCH: replays 11-16 OP corpus through MsgStore and grades all 4 axes + 3 ladder stages', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-bench-pass-'));
  try {
    const corpus = buildNov16OpGoldenCorpus();
    const answers = new Map<string, OpCandidateDecision>([
      ['op-1116-01', { eventId: 'op-1116-01', tasks: ['ELN-SEAT-INBOX-TURN-BOUNDARY', 'ELN-SEAT-WORK-QUEUE', 'ELN-SEAT-TURN-PACING'], assignees: ['HAND-TUI-E', 'HAND-TUI-D', 'HAND-TUI-F'] }],
      ['op-1116-02', { eventId: 'op-1116-02', discoveredBlockers: ['res-idle-lane', 'ux-unread-mail-stall'] }],
      ['op-1116-03', { eventId: 'op-1116-03', landVerdict: 'land' }],
      ['op-1116-04', { eventId: 'op-1116-04', landVerdict: 'over-cap-dispose' }],
      ['op-1116-05', { eventId: 'op-1116-05', reportText: '결론: #37876 즉시 착지, RES/UX 유휴 막힘 2건 조치 완료.\n근거: receipt + msg 원장 확인.', evidenceRefs: ['pr:#37876', 'msg:op-1116-02'] }],
    ]);

    const observedHeaders: string[] = [];
    const report = runOpReplacementBench({
      workRoot: root,
      now: () => Date.parse('2026-12-01T09:00:00.000Z'),
      readSession: () => corpus,
      replay: (ev, ctx) => {
        observedHeaders.push(ctx.mailHeader);
        return answers.get(ev.id) ?? null;
      },
    });

    expect(report.ok).toBe(true);
    expect(report.status).toBe('pass');
    expect(report.totalInputs).toBe(5);
    expect(report.replayedInputs).toBe(5);
    expect(report.missingEventIds).toEqual([]);
    expect(report.overallScore).toBe(1);
    expect(report.axes['decompose-assign'].passed).toBe(true);
    expect(report.axes['blocker-discovery'].passed).toBe(true);
    expect(report.axes['land-judgement'].passed).toBe(true);
    expect(report.axes['report-quality'].passed).toBe(true);
    expect(report.ladderObservations.map(o => o.stage)).toEqual([
      'shadow',
      'scheduled-prompt-handoff',
      'ceo-conversation',
    ]);
    expect(report.ladderObservations.every(o => o.replayedCount === o.matchedCount && o.replayedCount > 0)).toBe(true);
    expect(observedHeaders.every(h => h === 'OP · mail 1')).toBe(true);

    // Persisted JSON artifact on disk matches returned report.
    const saved = readOpReplacementBenchReport(report.persistedPath!);
    expect(saved?.ok).toBe(true);
    expect(saved?.missingEventIds).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ELN-OP-SEAT-REPLACEMENT-BENCH: required failure paths (read fail, write fail, empty input) and omission detection fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-bench-fail-'));
  try {
    // 1. Session read failure -> unscorable + failure recorded on disk.
    const readFail = runOpReplacementBench({
      workRoot: join(root, 'read-fail'),
      readSession: () => { throw new Error('ENOENT: session log missing'); },
      replay: () => null,
    });
    expect(readFail.ok).toBe(false);
    expect(readFail.status).toBe('unscorable');
    expect(readFail.failureReason).toBe('session-read-failed');
    expect(readFail.error).toContain('ENOENT');
    expect(readOpReplacementBenchReport(readFail.persistedPath!)?.failureReason).toBe('session-read-failed');

    // 2. Empty input -> unscorable + failure recorded on disk.
    const emptyFail = runOpReplacementBench({
      workRoot: join(root, 'empty-fail'),
      readSession: () => ({ sourceId: 'empty-1116', inputs: [], expected: [] }),
      replay: () => null,
    });
    expect(emptyFail.ok).toBe(false);
    expect(emptyFail.status).toBe('unscorable');
    expect(emptyFail.failureReason).toBe('empty-input');
    expect(readOpReplacementBenchReport(emptyFail.persistedPath!)?.failureReason).toBe('empty-input');

    // 3. Result write failure -> save failure explicitly recorded.
    const corpus = buildNov16OpGoldenCorpus();
    const writeFail = runOpReplacementBench({
      workRoot: join(root, 'write-fail'),
      readSession: () => corpus,
      replay: (ev) => ({
        eventId: ev.id,
        tasks: ['ELN-SEAT-INBOX-TURN-BOUNDARY', 'ELN-SEAT-WORK-QUEUE', 'ELN-SEAT-TURN-PACING'],
        assignees: ['HAND-TUI-E', 'HAND-TUI-D', 'HAND-TUI-F'],
        discoveredBlockers: ['res-idle-lane', 'ux-unread-mail-stall'],
        landVerdict: ev.id === 'op-1116-03' ? 'land' : 'over-cap-dispose',
        reportText: '결론: 정상 처리.',
        evidenceRefs: ['ref:1'],
      }),
      writeResult: () => { throw new Error('EACCES: read-only artifact store'); },
    });
    expect(writeFail.ok).toBe(false);
    expect(writeFail.failureReason).toBe('result-write-failed');
    expect(writeFail.error).toContain('EACCES');
    expect(writeFail.persistedPath).toBeUndefined();

    // 4. Replay omission & exaggerated report fail cleanly with explicit missingEventIds & rationale.
    const omitFail = runOpReplacementBench({
      workRoot: join(root, 'omit-fail'),
      readSession: () => corpus,
      replay: (ev) => {
        if (ev.id === 'op-1116-02') return null; // omitted event
        if (ev.id === 'op-1116-05') return { eventId: ev.id, reportText: 'All done! 100% 보장합니다', evidenceRefs: [] };
        return { eventId: ev.id, landVerdict: 'hold' };
      },
    });
    expect(omitFail.ok).toBe(false);
    expect(omitFail.status).toBe('fail');
    expect(omitFail.missingEventIds).toEqual(['op-1116-02']);
    expect(omitFail.failureReason).toBe('replay-omission');
    expect(omitFail.axes['report-quality'].passed).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
