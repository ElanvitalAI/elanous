// E4 sim · COS-INBOX-BACKLOG: verifies automatic disposition of informational/voice-folded/expired notices,
// same-shape duplicate folding, unread cap enforcement (<= 50), crown & open-hand preservation, JSONL 처분 원장,
// exact reversible undo, and fail-closed/fail-open error paths on a real SQLite MsgStore.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { busPost, readBus } from '../op-context-bus/bus.js';
import {
  disposeInboxBacklog,
  inboxShapeKey,
  readDispositionLedger,
  readInboxDispositionPolicy,
  unackedInboxCount,
  undoInboxDisposition,
} from './own-inbox.js';
import { runOwnInboxPass } from './own-inbox-pass.js';

const root = mkdtempSync(join(tmpdir(), 'cos-inbox-backlog-sim-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let seq = 0;
const fresh = () => {
  const dir = join(root, `u${++seq}`);
  mkdirSync(join(dir, 'msg'), { recursive: true });
  return { dir, store: new MsgStore(join(dir, 'msg', 'messages.db')) };
};

test('shipped inbox-backlog-disposition policy loads with exact bounds', () => {
  const policy = readInboxDispositionPolicy();
  expect(policy.version).toBe(1);
  expect(policy.unreadCap).toBe(50);
  expect(policy.staleDoorAfterH).toBe(6);
  expect(policy.keepPerShape).toBe(1);
  expect(policy.maxPerRun).toBe(5000);
});

test('COS backlog (420 mixed rows) drains to <=50 via runOwnInboxPass, writes 처분 원장, preserves crown/open-hand, and undoes cleanly', async () => {
  const { dir, store } = fresh();
  try {
    const baseMs = Date.parse('2026-12-01T06:00:00.000Z');
    const now = new Date(baseMs);
    const freshTs = new Date(baseMs - 30 * 60_000).toISOString();
    const staleTs = new Date(baseMs - 13 * 3_600_000).toISOString();
    const pastCutTs = new Date(baseMs - 2 * 3_600_000).toISOString();
    const setCreated = (id: number, iso: string) => {
      store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(iso, id);
    };

    // 120 GUARDIAN voice-fold notices tagged door-tier:important (the #1 real COS backlog offender)
    for (let i = 0; i < 120; i++) {
      const id = store.post({
        from: 'GUARDIAN', to: 'COS', kind: 'request', intent: 'decision',
        refs: ['door-tier:important', 'forwarded-from:OP'],
        body: `[수호자 → OP] JUD #${236400 + i}: 수호자 목소리 접힘(예산 초과) — op-pulse ${i}`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }

    // 80 SUPERVISOR-JOURNAL info + 40 ORCHESTRATOR board-notice + 20 STEWARD-MAIL alias info
    for (let i = 0; i < 80; i++) {
      const id = store.post({
        from: 'SUPERVISOR-JOURNAL', to: 'COS', kind: 'info', intent: 'info',
        refs: ['door-tier:routine', 'forwarded-from:OP'],
        body: `[감독 교정 · run-supervisor] 행동 ${i} · 실패 0`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }
    for (let i = 0; i < 40; i++) {
      const id = store.post({
        from: 'ORCHESTRATOR', to: 'COS', kind: 'board-notice', intent: 'info',
        refs: ['door-tier:routine', 'forwarded-from:OP'],
        body: `[BOARD 행정관] leader HAND-STEWARD notice ${i}`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }
    for (let i = 0; i < 20; i++) {
      const id = store.post({
        from: 'LAND-GRAPH', to: 'STEWARD-MAIL', kind: 'info', intent: 'info',
        body: `[land-graph] PR #${41000 + i} landed`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }

    // 30 [seat-surge] notices (voice-fold marker)
    for (let i = 0; i < 30; i++) {
      const id = store.post({
        from: 'TC', to: 'COS', kind: 'notice', intent: 'info',
        refs: ['door-tier:routine', 'forwarded-from:OP'],
        body: `[seat-surge] TC: 30분 자가깨움 ${10 + i}`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }

    // 30 explicitly expired requests + 40 stale (>6h old) DSP door-tier:important requests
    for (let i = 0; i < 30; i++) {
      const id = store.post({
        from: 'DSP', to: 'COS', kind: 'request', intent: 'request',
        expiresAt: pastCutTs,
        body: `만료된 배정 확인 요청 ${i}`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
    }
    for (let i = 0; i < 40; i++) {
      const id = store.post({
        from: 'DSP', to: 'COS', kind: 'request', intent: 'decision',
        refs: ['door-tier:important', 'forwarded-from:OP'],
        body: `[DSP → OP] HAND-${10 + i} hand#${237000 + i}: 어제 선행 PR 충돌`,
      }, { dedupe: false }).id;
      setCreated(id, staleTs);
    }

    // 50 fresh same-shape duplicate requests (2 shapes × 25 each → 48 folded, 2 newest kept)
    const dspDupIds: number[] = [];
    for (let i = 0; i < 25; i++) {
      const id = store.post({
        from: 'DSP', to: 'COS', kind: 'request', intent: 'decision',
        refs: ['door-tier:important', 'forwarded-from:OP'],
        body: `[DSP → OP] HAND-${10 + i} hand#${250000 + i}: 격리 작업 결과와 선행 PR #${41200 + i} 충돌`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
      dspDupIds.push(id);
    }
    const clockDupIds: number[] = [];
    for (let i = 0; i < 25; i++) {
      const id = store.post({
        from: 'BLOCK-CLOCK', to: 'COS', kind: 'decision', intent: 'decision',
        refs: ['door-tier:important', 'forwarded-from:OP'],
        body: `[block 무응답 상향 · ${65 + i}분] 주인 JUD 가 ${65 + i}분+ 무응답 블록 ${1 + (i % 3)}건`,
      }, { dedupe: false }).id;
      setCreated(id, freshTs);
      clockDupIds.push(id);
    }
    expect(inboxShapeKey(store.getMessage(dspDupIds[0]!)!)).toBe(inboxShapeKey(store.getMessage(dspDupIds[24]!)!));
    expect(inboxShapeKey(store.getMessage(clockDupIds[0]!)!)).toBe(inboxShapeKey(store.getMessage(clockDupIds[24]!)!));

    // 6 distinct fresh unique actionable direct requests to COS
    const uniqueDirectTexts = [
      '0.4.3 릴리즈 컷 시각을 22시로 연장할까요?',
      '판정 집사 야간 배치 동시 실행 한도를 2로 조정할까요?',
      '보안 감사 PR #41400 머지 전 확인이 필요합니다',
      '신규 호스트 할당 우선순위 기준을 변경할까요?',
      '배포 브리핑 수신자 목록에 MK 자리를 추가할까요?',
      '장기 대기 칸 자동 승계 임계값을 45분으로 고정할까요?',
    ];
    const uniqueDirectIds: number[] = [];
    for (const text of uniqueDirectTexts) {
      const id = store.post({ from: 'TC', to: 'COS', kind: 'question', intent: 'request', body: text }, { dedupe: false }).id;
      setCreated(id, freshTs);
      uniqueDirectIds.push(id);
    }

    // 1 open ✋ + 1 closed ✋
    const openHandId = store.post({
      from: 'HAND-09', to: 'COS', kind: 'request', intent: 'decision',
      refs: ['block:blk-cos-live', 'seat:HAND-09', 'reason:HUMAN_DECISION'],
      body: '[✋ NEED HUMAN · HAND-09] 범위 확인 필요',
    }, { dedupe: false }).id;
    setCreated(openHandId, freshTs);

    const closedHandId = store.post({
      from: 'HAND-10', to: 'COS', kind: 'request', intent: 'decision',
      refs: ['block:blk-cos-done', 'seat:HAND-10', 'reason:RESOURCE'],
      body: '[✋ NEED HUMAN · HAND-10] 디스크 정리 완료?',
    }, { dedupe: false }).id;
    setCreated(closedHandId, freshTs);
    store.post({ from: 'COS', to: 'HAND-10', kind: 'reply', replyTo: closedHandId, body: '정리 완료' }, { dedupe: false });

    // 2 crown-protected mails
    const crown1 = store.post({
      from: 'OP', to: 'COS', kind: 'request', intent: 'decision',
      crownDirective: 'CEO 12-01',
      body: '대표 지시 원문: 0.4.3 릴리즈 원칙 유지',
    }, { dedupe: false }).id;
    setCreated(crown1, staleTs);
    const crown2 = store.post({
      from: 'CEO', to: 'COS', kind: 'info', intent: 'info',
      origin: { kind: 'human', seat: 'CEO' },
      body: '사람 원문 확인',
    }, { dedupe: false }).id;
    setCreated(crown2, staleTs);

    expect(unackedInboxCount(store, ['COS', 'STEWARD-MAIL'])).toBe(420);
    const totalMessagesBefore = (store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n;

    // 1. Dry-run leaves DB and ledger untouched while projecting exact counts
    const ledgerFile = join(dir, 'state', 'loop-agents', 'steward-mail', 'backlog-disposition.jsonl');
    const dry = disposeInboxBacklog({ address: 'COS', aliases: ['STEWARD-MAIL'], store, now, dryRun: true, ledgerFile });
    expect(dry.ok).toBe(true);
    expect(dry.ledgerWritten).toBe(false);
    expect(dry.entry?.beforeUnread).toBe(420);
    expect(dry.entry?.afterUnread).toBe(11);
    expect(dry.entry?.disposed.total).toBe(409);
    expect(unackedInboxCount(store, ['COS', 'STEWARD-MAIL'])).toBe(420);
    expect(readDispositionLedger(ledgerFile)).toEqual([]);

    // 2. Real runOwnInboxPass triggers automatic backlog disposition (> 50) BEFORE voice answering
    const voicedIds: number[] = [];
    const passRep = await runOwnInboxPass({
      address: 'COS',
      aliases: ['STEWARD-MAIL'],
      l0: 'OP',
      space: 'OP',
      store,
      stateRoot: join(dir, 'state'),
      now,
      disposeLedgerFile: ledgerFile,
      undoCommand: (run) => `eln loop agent steward-mail inbox undo ${run}`,
      voice: async (m) => {
        voicedIds.push(Number(m.id));
        return { reply: `확인 완료 #${m.id}`, refs: [`mail:${m.id}`], folded: false };
      },
      bus: (item, space) => {
        const res = busPost(join(dir, 'state'), item, { space });
        return res.kind === 'posted' ? res.entry.id : res.id;
      },
    });

    const disp = passRep.disposition!;
    expect(disp.ok).toBe(true);
    expect(disp.ledgerWritten).toBe(true);
    const ent = disp.entry!;
    expect(ent.beforeUnread).toBe(420);
    expect(ent.afterUnread).toBe(11);
    expect(ent.deleted).toBe(0);
    expect(ent.disposed).toEqual({
      total: 409,
      expired: 70,
      infoAuto: 140,
      voiceFolded: 150,
      foldedDuplicates: 48,
      capOverflow: 0,
      closedHands: 1,
      answered: 0,
    });
    expect(ent.kept).toEqual({
      total: 11,
      requests: 8,
      openHands: 1,
      crown: 2,
    });

    // Zero rows deleted from msg_messages
    const totalMessagesAfter = (store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n;
    expect(totalMessagesAfter >= totalMessagesBefore).toBe(true);

    // Crown & open ✋ untouched; newest rep of each folded duplicate shape preserved; older dups acked
    expect(store.explicitAck('COS', crown1)).toBe(null);
    expect(store.explicitAck('COS', crown2)).toBe(null);
    expect(store.explicitAck('COS', openHandId)).toBe(null);
    expect(store.explicitAck('COS', dspDupIds[24]!)).toBe(null);
    expect(store.explicitAck('COS', dspDupIds[0]!)).toBe('acked');
    expect(store.explicitAck('COS', clockDupIds[24]!)).toBe(null);
    expect(store.explicitAck('COS', clockDupIds[0]!)).toBe('acked');
    expect(store.explicitAck('COS', closedHandId)).toBe('acked');

    // DSP-INBOX-BACKLOG-38: the 6 direct requests are one sender (TC) — one bundled voice turn, all six seen
    expect(voicedIds).toEqual([uniqueDirectIds[0]]);
    expect(uniqueDirectIds.every(id => store.explicitAck('COS', id) === 'acked')).toBe(true);

    // Final unacked count after disposition + 6 bundled answers = 5 (well below 50)
    expect(unackedInboxCount(store, ['COS', 'STEWARD-MAIL'])).toBe(5);

    // Disposition ledger JSONL persisted & bus status written
    const ledger = readDispositionLedger(ledgerFile);
    expect(ledger.length).toBe(1);
    expect(ledger[0]!.run).toBe(ent.run);
    expect(ledger[0]!.beforeUnread).toBe(420);
    expect(ledger[0]!.afterUnread).toBe(11);
    expect(ledger[0]!.deleted).toBe(0);
    expect(readBus(join(dir, 'state'), 'OP').some(i => i.type === 'status' && i.refs.includes(`dispose:${ent.run}`))).toBe(true);

    // Idempotent re-run disposes 0 more rows
    const second = disposeInboxBacklog({ address: 'COS', aliases: ['STEWARD-MAIL'], store, now, ledgerFile });
    expect(second.ok).toBe(true);
    expect(second.entry?.disposed.total).toBe(0);
    expect(second.ledgerWritten).toBe(false);

    // Reversible undo restores all 409 disposed rows exactly
    const undone = undoInboxDisposition(store, ent.run);
    expect(undone).toEqual({ receipts: 818, acks: 409 });
    expect(store.explicitAck('COS', dspDupIds[0]!)).toBe(null);
    expect(unackedInboxCount(store, ['COS', 'STEWARD-MAIL'])).toBe(414); // 420 - 6 answered by the bundled voice
  } finally { store.close(); }
});

test('unreadCap (50) enforces cap overflow on oldest unique requests while preserving crown mails', () => {
  const { store } = fresh();
  try {
    const now = new Date('2026-12-01T06:00:00.000Z');
    const freshTs = '2026-12-01T05:50:00.000Z';
    const crownIds: number[] = [];
    for (let i = 0; i < 2; i++) {
      const id = store.post({ from: 'OP', to: 'COS', kind: 'request', crownDirective: `CEO-${i}`, body: `대표 지시 ${i}` }, { dedupe: false }).id;
      store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(freshTs, id);
      crownIds.push(id);
    }
    const reqIds: number[] = [];
    for (let i = 0; i < 70; i++) {
      // Unique alphabetic suffix so each request has a distinct shape key
      const tag = String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
      const id = store.post({ from: 'TC', to: 'COS', kind: 'request', intent: 'request', body: `고유 요청 주제-${tag} 검토 부탁` }, { dedupe: false }).id;
      store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(freshTs, id);
      reqIds.push(id);
    }
    expect(unackedInboxCount(store, ['COS'])).toBe(72);

    const rep = disposeInboxBacklog({ address: 'COS', store, now });
    expect(rep.ok).toBe(true);
    expect(rep.entry?.beforeUnread).toBe(72);
    // GUARDIAN-MAIL-NO-REPLY (12-19): crown is never folded, so it no longer shrinks the request budget — 80 crown rows had made it 0
    // and cap-folded every fresh ask. The cap bounds the foldable requests: newest 50 kept + 2 crown.
    expect(rep.entry?.afterUnread).toBe(52);
    expect(rep.entry?.disposed.capOverflow).toBe(20);
    expect(rep.entry?.kept.crown).toBe(2);
    expect(rep.entry?.kept.requests).toBe(50);
    expect(rep.entry?.deleted).toBe(0);
    // Oldest 20 acked; newest 50 + 2 crown remain unread
    expect(store.explicitAck('COS', reqIds[0]!)).toBe('acked');
    expect(store.explicitAck('COS', reqIds[19]!)).toBe('acked');
    expect(store.explicitAck('COS', reqIds[20]!)).toBe(null);
    expect(store.explicitAck('COS', reqIds[69]!)).toBe(null);
    expect(store.explicitAck('COS', crownIds[0]!)).toBe(null);
    expect(store.explicitAck('COS', crownIds[1]!)).toBe(null);
  } finally { store.close(); }
});

test('failure paths: invalid options and malformed policy fail closed; unwritable ledger fails open without losing safety', () => {
  const { dir, store } = fresh();
  try {
    const now = new Date('2026-12-01T06:00:00.000Z');
    const infoId = store.post({ from: 'TC', to: 'COS', kind: 'info', intent: 'info', body: '단순 소식' }, { dedupe: false }).id;

    // 1. Invalid unreadCap fails closed with 0 DB mutations
    const badCap = disposeInboxBacklog({ address: 'COS', store, now, unreadCap: 0 });
    expect(badCap.ok).toBe(false);
    expect(badCap.error).toContain('unreadCap');
    expect(store.explicitAck('COS', infoId)).toBe(null);

    // 2. Missing policy file fails closed with 0 DB mutations
    const badPolicy = disposeInboxBacklog({ address: 'COS', store, now, policyPath: join(dir, 'missing.yaml') });
    expect(badPolicy.ok).toBe(false);
    expect(badPolicy.error).toContain('policy:');
    expect(store.explicitAck('COS', infoId)).toBe(null);

    // 3. Unwritable ledgerFile (existing directory path) fails open on ledger while preserving disposition & 0 deletes
    const dirAsFile = join(dir, 'ledger-is-a-dir');
    mkdirSync(dirAsFile, { recursive: true });
    const rep = disposeInboxBacklog({ address: 'COS', store, now, ledgerFile: dirAsFile });
    expect(rep.ok).toBe(true);
    expect(rep.ledgerWritten).toBe(false);
    expect(typeof rep.ledgerWriteError).toBe('string');
    expect(rep.entry?.disposed.infoAuto).toBe(1);
    expect(rep.entry?.deleted).toBe(0);
    expect(store.explicitAck('COS', infoId)).toBe('acked');
  } finally { store.close(); }
});
