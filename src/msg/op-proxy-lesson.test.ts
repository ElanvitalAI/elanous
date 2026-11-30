import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from './msg-store.js';
import { recordProxyLesson, rescanProxyLessons, fillProxyLesson, proxyLessonReport } from './op-proxy-lesson.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('proxy lesson draft', () => {
  test('does not create a lesson from another recipient’s mail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-recipient-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const mail = store.post({ from: 'CLAUDE-OP', to: 'TC', body: '[Claude OP 대행] 복구' }, { dedupe: false });
    const db = new Database(path);
    try {
      expect(rescanProxyLessons(db)).toBe(0);
      expect(recordProxyLesson(db, { id: mail.id, from: 'CLAUDE-OP', body: '[Claude OP 대행] 복구', createdAt: '2026-01-01T00:00:00Z' })).toBe(false);
      expect(db.query('SELECT message_id FROM op_proxy_lesson_drafts WHERE message_id=?').get(mail.id)).toBeNull();
    } finally { db.close(); store.close(); }
  });

  test('a one-line proxy notice does not invent a signal or action', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-no-inference-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const mail = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] seat-assign TC' }, { dedupe: false });
    const db = new Database(path);
    try {
      const row = db.query('SELECT structural_hypothesis, next_signal, action FROM op_proxy_lesson_drafts WHERE message_id=?').get(mail.id) as any;
      expect([row.structural_hypothesis, row.next_signal, row.action]).toEqual([null, null, null]);
    } finally { db.close(); store.close(); }
  });
  test('commits one blank draft per matching mail and is idempotent by id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const mail = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 실제 요청' }, { dedupe: false });
    store.post({ from: 'OP', to: 'TC', body: '[Claude OP 대행] 아님' }, { dedupe: false });
    store.close();
    const db = new Database(path);
    expect(recordProxyLesson(db, { id: mail.id, from: 'CLAUDE-OP', body: mail.body, createdAt: mail.createdAt })).toBe(false);
    const rows = db.query('SELECT * FROM op_proxy_lesson_drafts').all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].evidence).toBe(`msg:${mail.id}`);
    expect(rows[0].next_signal).toBeNull();
    db.close();
  });
  test('retro readback excludes signals after the review time', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-review-time-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const proxy = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 복구\n놓친 이유: 누락\n다음 감지 신호: test-signal\n행동: 확인' }, { dedupe: false });
    const later = store.post({ from: 'A', to: 'OP', body: 'test-signal' }, { dedupe: false });
    const db = new Database(path);
    try {
      db.query('UPDATE msg_messages SET created_at=? WHERE id=?').run('2030-01-01T00:00:00.000Z', later.id);
      expect(proxyLessonReport(db, new Date('2029-01-01T00:00:00.000Z')).join('\n')).not.toContain(`관측 msg:${later.id}`);
      expect(proxyLessonReport(db, new Date('2031-01-01T00:00:00.000Z')).join('\n')).toContain(`관측 msg:${later.id}`);
      expect((db.query('SELECT count(*) AS n FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as { n: number }).n).toBe(1);
    } finally { db.close(); store.close(); }
  });
  test('rescans missed committed messages idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-rescan-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const mail = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 복구' }, { dedupe: false });
    store.close();
    const db = new Database(path);
    db.query('DELETE FROM op_proxy_lesson_drafts WHERE message_id = ?').run(mail.id);
    expect(rescanProxyLessons(db)).toBe(1);
    expect(rescanProxyLessons(db)).toBe(0);
    expect((db.query('SELECT count(*) AS n FROM op_proxy_lesson_drafts').get() as { n: number }).n).toBe(1);
    db.close();
  });
  test('extracts only explicitly labelled source evidence and recovers old drafts without overwriting a judgement', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-source-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const before = store.post({ from: 'A', to: 'OP', body: 'queue stalled' }, { dedupe: false });
    const proxy = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 조치\n놓친 이유: 큐 알림 누락\n다음 감지 신호: queue stalled\n행동: 큐 점검' }, { dedupe: false });
    const vague = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 큐가 막혔다고 추측한다' }, { dedupe: false });
    const db = new Database(path);
    try {
      const row = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as any;
      expect([row.structural_hypothesis, row.next_signal, row.action, row.outcome]).toEqual(['큐 알림 누락', 'queue stalled', '큐 점검', `after:${proxy.id}`]);
      const blank = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(vague.id) as any;
      expect(blank.structural_hypothesis).toBeNull();
      expect(blank.next_signal).toBeNull();
      expect(proxyLessonReport(db).join('\n')).not.toContain(`관측 msg:${before.id}`);
      const privateSignal = store.post({ from: 'A', to: 'TC', body: 'queue stalled' }, { dedupe: false });
      expect(proxyLessonReport(db).join('\n')).not.toContain(`관측 msg:${privateSignal.id}`);
      const later = store.post({ from: 'A', to: 'ALL', body: 'queue stalled' }, { dedupe: false });
      expect(proxyLessonReport(db).join('\n')).toContain(`관측 msg:${later.id}`);
      fillProxyLesson(db, proxy.id, '사람 판단', 'new signal', '재점검');
      rescanProxyLessons(db);
      const judged = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as any;
      expect([judged.structural_hypothesis, judged.next_signal, judged.action]).toEqual(['사람 판단', 'new signal', '재점검']);
      db.query('DELETE FROM op_proxy_lesson_drafts WHERE message_id=?').run(proxy.id);
      rescanProxyLessons(db);
      const recovered = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as any;
      expect([recovered.structural_hypothesis, recovered.next_signal, recovered.outcome]).toEqual(['큐 알림 누락', 'queue stalled', `after:${proxy.id}`]);
    } finally { db.close(); store.close(); }
  });
  test('builds from explicitly linked accessible earlier evidence, never private or unsupported text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-linked-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const accessible = store.post({ from: 'TC', to: 'OP', body: '놓친 이유: 큐 알림이 꺼져 있었다\n다음 감지 신호: queue stalled\n행동: 큐 점검' }, { dedupe: false });
    const privateMail = store.post({ from: 'A', to: 'TC', body: '놓친 이유: private reason\n다음 감지 신호: private signal' }, { dedupe: false });
    const proxy = store.post({ from: 'CLAUDE-OP', to: 'OP', body: `[Claude OP 대행] seat-assign TC · msg:${accessible.id} · msg:${privateMail.id}` }, { dedupe: false });
    const unsupported = store.post({ from: 'CLAUDE-OP', to: 'OP', body: `[Claude OP 대행] seat-assign TC · msg:${privateMail.id}` }, { dedupe: false });
    const db = new Database(path);
    try {
      const row = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as any;
      expect([row.structural_hypothesis, row.next_signal, row.action, row.evidence]).toEqual(['큐 알림이 꺼져 있었다', 'queue stalled', '큐 점검', `msg:${proxy.id} · msg:${accessible.id}`]);
      const blank = db.query('SELECT * FROM op_proxy_lesson_drafts WHERE message_id=?').get(unsupported.id) as any;
      expect([blank.structural_hypothesis, blank.next_signal, blank.action, blank.evidence]).toEqual([null, null, null, `msg:${unsupported.id}`]);
      expect(proxyLessonReport(db).join('\n')).toContain(`근거 msg:${proxy.id} · msg:${accessible.id}`);
      rescanProxyLessons(db);
      expect((db.query('SELECT evidence FROM op_proxy_lesson_drafts WHERE message_id=?').get(proxy.id) as any).evidence).toBe(`msg:${proxy.id} · msg:${accessible.id}`);
    } finally { db.close(); store.close(); }
  });
  test('marks a judged lesson incomplete until prior action and result have evidence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-prior-')); dirs.push(dir);
    const store = new MsgStore(join(dir, 'msg.db'));
    const incomplete = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 조치\n원인: 알림 누락\n다음 신호: queue stalled\n행동: 큐 점검' }, { dedupe: false });
    const complete = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] 조치\n원인: 알림 누락\n다음 신호: queue stalled\n행동: 큐 점검\n이전 행동: 알림 복구\n이전 결과: 전달 확인' }, { dedupe: false });
    const db = new Database(join(dir, 'msg.db'));
    try {
      const report = proxyLessonReport(db).join('\n');
      expect(report).toContain(`msg:${incomplete.id}: 미작성`);
      expect(report).not.toContain(`msg:${complete.id}: 미작성`);
    } finally { db.close(); store.close(); }
  });
  test('card write failure rolls back the source mail and allows a clean retry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-failure-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] initialize' }, { dedupe: false });
    const db = new Database(path);
    try {
      db.exec("CREATE TRIGGER fail_proxy_card BEFORE INSERT ON op_proxy_lesson_drafts BEGIN SELECT RAISE(ABORT, 'injected card failure'); END");
      expect(() => store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] failure test' }, { dedupe: false })).toThrow('injected card failure');
      expect((db.query("SELECT count(*) AS n FROM msg_messages WHERE body = ?").get('[Claude OP 대행] failure test') as any).n).toBe(0);
      db.exec('DROP TRIGGER fail_proxy_card');
      const retried = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] failure test' }, { dedupe: false });
      expect((db.query('SELECT count(*) AS n FROM op_proxy_lesson_drafts WHERE message_id=?').get(retried.id) as any).n).toBe(1);
    } finally { db.close(); store.close(); }
  });
  test('concurrent processes rescan one card and a restarted process reads it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-concurrent-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const mail = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] concurrent' }, { dedupe: false });
    store.close();
    const db = new Database(path);
    db.query('DELETE FROM op_proxy_lesson_drafts WHERE message_id=?').run(mail.id);
    db.close();
    const source = new URL('./op-proxy-lesson.ts', import.meta.url).pathname;
    const script = `import { Database } from 'bun:sqlite'; import { rescanProxyLessons } from ${JSON.stringify(source)}; const db = new Database(process.argv[1]); db.exec('PRAGMA busy_timeout=5000'); console.log(JSON.stringify({ inserted: rescanProxyLessons(db), count: db.query('SELECT count(*) AS n FROM op_proxy_lesson_drafts WHERE message_id=?').get(Number(process.argv[2])).n })); db.close();`;
    const run = () => Bun.spawn([process.execPath, '-e', script, path, String(mail.id)], { stdout: 'pipe', stderr: 'pipe' });
    const first = run(); const second = run();
    const read = async (proc: ReturnType<typeof run>) => ({ code: await proc.exited, out: await new Response(proc.stdout).text(), err: await new Response(proc.stderr).text() });
    const results = await Promise.all([read(first), read(second)]);
    expect(results.map(r => [r.code, r.err])).toEqual([[0, ''], [0, '']]);
    expect(results.reduce((sum, r) => sum + JSON.parse(r.out).inserted, 0)).toBe(1);
    const restart = await read(run());
    expect([restart.code, restart.err, JSON.parse(restart.out).count]).toEqual([0, '', 1]);
  });
  test('rolls back a draft with its transaction', () => {
    const db = new Database(':memory:');
    db.exec('BEGIN');
    recordProxyLesson(db, { id: 1, from: 'CLAUDE-OP', body: '[Claude OP 대행] 예시', createdAt: '2026-01-01' });
    db.exec('ROLLBACK');
    expect(db.query("SELECT name FROM sqlite_master WHERE name='op_proxy_lesson_drafts'").get()).toBeNull();
    db.close();
  });
  test('filled lesson reads only signals after judgement and rescan supplies KPI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'op-proxy-report-')); dirs.push(dir);
    const path = join(dir, 'msg.db');
    const store = new MsgStore(path);
    const early = store.post({ from: 'A', to: 'OP', body: 'signal-x' }, { dedupe: false });
    const proxy = store.post({ from: 'CLAUDE-OP', to: 'OP', body: '[Claude OP 대행] blocked' }, { dedupe: false });
    const privateProxy = store.post({ from: 'CLAUDE-OP', to: 'TC', body: '[Claude OP 대행] private proxy content' }, { dedupe: false });
    const db = new Database(path);
    try {
      expect(proxyLessonReport(db).join('\n')).toContain(`msg:${proxy.id}: 미작성`);
      expect(proxyLessonReport(db).join('\n')).not.toContain(`msg:${privateProxy.id}`);
      expect(proxyLessonReport(db).join('\n')).not.toContain('private proxy content');
      expect(() => fillProxyLesson(db, privateProxy.id, 'private', 'signal-x', 'check')).toThrow();
      expect(() => fillProxyLesson(db, proxy.id, '', 'signal-x', 'check')).toThrow();
      fillProxyLesson(db, proxy.id, 'missed queue', 'signal-x', 'inspect');
      const noSignal = proxyLessonReport(db).join('\n');
      expect(noSignal).toContain('누적 1건');
      expect(noSignal).toContain('관측 아직 없음');
      expect(noSignal).not.toContain(`관측 msg:${early.id}`);
      const privateMail = store.post({ from: 'B', to: 'TC', body: 'signal-x private' }, { dedupe: false });
      expect(proxyLessonReport(db).join('\n')).toContain('관측 아직 없음');
      expect(proxyLessonReport(db).join('\n')).not.toContain(`관측 msg:${privateMail.id}`);
      const later = store.post({ from: 'B', to: 'ALL', body: 'signal-x observed' }, { dedupe: false });
      expect(proxyLessonReport(db).join('\n')).toContain(`관측 msg:${later.id}`);
    } finally { db.close(); store.close(); }
  });

});
