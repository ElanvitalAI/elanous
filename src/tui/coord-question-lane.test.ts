// COORD-QUESTION-LANE — policy · who asks · the queue rank right after a person · the 10-min SLA reply to the asker (never COS ·
// never «from OP»). Literal expectations (rule 11): seats, ranks and minutes are written out.
import { describe, expect, test, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { liveLoopCardSenders } from '../kit/mail-route/system-senders.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMsgStore } from '../msg/msg-store.js';
import { replyMatch } from '../msg/msg-wait-contract.js';
import { createNextTuiQueue } from './core/queue.js';
import { coordQuestionPolicyFrom, isCoordQuestion, isLiveCoordQuestion, readCoordQuestionPolicy, sweepCoordQuestionSla, type CoordSenders } from './coord-question-lane.js';

const SENDERS: CoordSenders = { subCoordinators: new Set(['TC', 'BRD', 'JUD', 'UX', 'MK']), loopAgents: new Set(['GUARDIAN', 'DSP']) };

describe('policy', () => {
  test('the shipped file: hq OP · sla 10 min · window 120 min · reply sender OP-QUEUE · COS extra', () => {
    const p = readCoordQuestionPolicy()!;
    expect([p.hq, p.slaMs, p.sweepWindowMs, p.replySender, [...p.extraSenders]]).toEqual(['OP', 600_000, 7_200_000, 'OP-QUEUE', ['COS']]);
  });
  test('a missing field / a reply «from OP» → the lane is off', () => {
    const base = { hq: 'OP', sla_min: 10, sweep_window_min: 120, question: { kinds: ['request'] }, reply: { sender: 'OP-QUEUE', body: 'x' } };
    expect(coordQuestionPolicyFrom(base)).not.toBeNull();
    expect(coordQuestionPolicyFrom({ ...base, sla_min: 0 })).toBeNull();
    expect(coordQuestionPolicyFrom({ ...base, reply: { sender: 'OP', body: 'x' } })).toBeNull();
    expect(coordQuestionPolicyFrom({ ...base, question: {} })).toBeNull();
  });
});

describe('isCoordQuestion', () => {
  test('sub-coordinator · loop agent · COS asking OP = yes · a hand · info · another recipient = no', () => {
    const p = readCoordQuestionPolicy();
    const q = (from: string, kind: string | null, intent: string | null, to = 'OP') => isCoordQuestion({ from, to, kind, intent }, p, SENDERS);
    expect([q('TC', 'request', null), q('GUARDIAN', null, 'decision'), q('cos', 'question', null), q('BRD', 'consult', null)]).toEqual([true, true, true, true]);
    expect([q('HAND-04', 'request', null), q('TC', 'info', 'info'), q('TC', 'request', null, 'UX'), q('OP-QUEUE', 'request', null), q('OP', 'request', null)]).toEqual([false, false, false, false, false]);
  });
});

describe('live card reads', () => {
  test('ordinary mail does not read cards; 100 candidate mails enumerate at most once', () => {
    const reads = spyOn(fs, 'readdirSync');
    try {
      const cardReads = () => reads.mock.calls.filter(([path]) => String(path).includes('graphs/loop-agents')).length;
      for (let i = 0; i < 100; i++) expect(isLiveCoordQuestion({ from: 'HAND-04', to: 'OP', kind: 'info' })).toBe(false);
      expect(cardReads()).toBe(0);
      for (let i = 0; i < 100; i++) isLiveCoordQuestion({ from: 'GUARDIAN', to: 'OP', kind: 'request' });
      const rootReads = reads.mock.calls.filter(([path]) => String(path).endsWith('/graphs/loop-agents')).length;
      expect([0, 1]).toContain(rootReads);
    } finally { reads.mockRestore(); }
  });

  test('card edits, additions, and removals invalidate the snapshot immediately', () => {
    const root = mkdtempSync(join(tmpdir(), 'cql-cards-'));
    const dir = join(root, 'graphs/loop-agents');
    fs.mkdirSync(dir, { recursive: true });
    const card = join(dir, 'one.yaml');
    const added = join(dir, 'two.yaml');
    try {
      fs.writeFileSync(card, 'address: FIRST\n');
      expect([...liveLoopCardSenders(root)]).toContain('FIRST');
      fs.writeFileSync(card, 'address: SECOND\n');
      expect([...liveLoopCardSenders(root)]).toContain('SECOND');
      expect([...liveLoopCardSenders(root)]).not.toContain('FIRST');
      fs.writeFileSync(added, 'address: THIRD\n');
      expect([...liveLoopCardSenders(root)]).toContain('THIRD');
      fs.unlinkSync(added);
      expect([...liveLoopCardSenders(root)]).not.toContain('THIRD');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('a single-card stat error keeps healthy cards and does not cache a partial snapshot', () => {
    const root = mkdtempSync(join(tmpdir(), 'cql-broken-card-'));
    const dir = join(root, 'graphs/loop-agents');
    fs.mkdirSync(dir, { recursive: true });
    const card = join(dir, 'healthy.yaml');
    const broken = join(dir, 'broken.yaml');
    try {
      fs.writeFileSync(card, 'address: HEALTHY\n');
      fs.symlinkSync(join(dir, 'missing-target.yaml'), broken);
      expect([...liveLoopCardSenders(root)]).toContain('HEALTHY');
      fs.unlinkSync(broken);
      fs.writeFileSync(broken, 'address: RECOVERED\n');
      expect([...liveLoopCardSenders(root)]).toEqual(expect.arrayContaining(['HEALTHY', 'RECOVERED']));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('queue rank', () => {
  test('a coordinator question + 3 machine notices → the next turn is the question · a person still goes first', () => {
    const q = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {} });
    q.enqueueNotice('wake 06:00', 'scheduled-wake');
    q.enqueueNotice('watch line', 'event-watch');
    q.enqueueNotice('🚨 machine alert', 'seat-mail', { urgent: true, msgId: 1 });
    q.enqueueNotice('TC asks', 'seat-mail', { msgId: 2, mailRank: 2 });
    q.enqueue('person line');
    const order: string[] = [];
    for (let r = q.dequeue(); r.kind === 'submit'; r = q.dequeue()) order.push(r.text);
    expect(order).toEqual(['person line', 'TC asks', '🚨 machine alert', 'wake 06:00', 'watch line']);
  });
  test('proxy (1) stays ahead of the lane (2)', () => {
    const q = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {} });
    q.enqueueNotice('TC asks', 'seat-mail', { msgId: 2, mailRank: 2 });
    q.enqueueNotice('proxy', 'seat-mail', { msgId: 3, mailRank: 1 });
    const r = q.dequeue();
    expect(r.kind === 'submit' ? r.text : '').toBe('proxy');
  });
});

describe('SLA sweep', () => {
  test('10 min unanswered → ONE reply to the asker from OP-QUEUE (not COS · not «from OP») · answered / early / other seat → none', () => {
    const store = openMsgStore(join(mkdtempSync(join(tmpdir(), 'cql-')), 'm.db'));
    try {
      const p = readCoordQuestionPolicy()!;
      const asked = store.post({ from: 'TC', to: 'OP', kind: 'request', body: 'TC 질문: 칸 A 를 먼저 할까?' });
      const answered = store.post({ from: 'BRD', to: 'OP', kind: 'question', body: 'BRD 질문' });
      store.post({ from: 'OP', to: 'BRD', kind: 'reply', replyTo: answered.id, body: '답' });
      const t0 = Date.parse(asked.createdAt);
      expect(sweepCoordQuestionSla(store, 'OP', t0 + 5 * 60_000, { policy: p, senders: SENDERS })).toEqual([]);
      expect(sweepCoordQuestionSla(store, 'UX', t0 + 11 * 60_000, { policy: p, senders: SENDERS })).toEqual([]);
      const r = sweepCoordQuestionSla(store, 'OP', t0 + 11 * 60_000, { policy: p, senders: SENDERS });
      expect(r.map(x => `${x.id}:${x.asker}:${x.waitedMin}`)).toEqual([`${asked.id}:TC:11`]);
      const reply = store.getMessage(r[0]!.replyId)!;
      expect([reply.from, reply.to, reply.replyTo, reply.kind]).toEqual(['OP-QUEUE', 'TC', asked.id, 'info']);
      expect(reply.body).toContain('OP 가 아직 못 봄(대기 11분)');
      expect(sweepCoordQuestionSla(store, 'OP', t0 + 12 * 60_000, { policy: p, senders: SENDERS })).toEqual([]);
      expect(store.list('COS', 0, 100).length).toBe(0);
      // the lane's reply is not OP's answer: the asker's wait and OP's own banner stay open
      expect(replyMatch(store, { id: asked.id, from: 'TC', to: 'OP' })).toBeNull();
    } finally { store.close(); }
  });
});
