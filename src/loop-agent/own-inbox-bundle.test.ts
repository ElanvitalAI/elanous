// DSP-INBOX-BACKLOG-38 — the own-inbox door's same-hand bundling + per-tick cap (senders), proven by a
// convergence sim of the live symptom: 38 unanswered assignment requests to DSP across 12 hands (oldest
// 183 min) must drain to <=5 unanswered · oldest <=15 min within a bounded tick count, one bundled reply
// per hand per tick (the reply lists each item), and the voice-turn budget policy parses fail-closed.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import type { Message, MsgStore } from '../msg/msg-store.js';
import { answerOwnInbox, loadOwnInboxPolicy, ownInboxPolicyPath, parseOwnInboxPolicy, pendingOwnMail } from './own-inbox.js';
import type { OwnInboxDeps, OwnInboxVoice } from './own-inbox.js';
import type { VoiceMessage } from './runtime.js';
import { loadSuperTurnsPolicy, parseSuperTurnsPolicy, voiceGradeFor } from './voice-turns-budget.js';

interface Row {
  readonly id: number; readonly from: string; readonly to: string; readonly body: string;
  readonly kind: string | null; readonly intent: string | null; readonly priority: string | null;
  readonly refs: readonly string[] | null; readonly createdAt: string; readonly replyTo: number | null; readonly doneWhen: string | null;
}
interface Reply { readonly id: number; readonly from: string; readonly to: string; readonly replyTo: number; readonly refs: readonly string[] }

/** Exactly the MsgStore surface the door touches, in memory: the two pending/ack SQL reads reproduced in
 *  plain JS (questions first, newest first, 6 h window, replies excluded) so the sim drives the REAL door. */
function fakeStore(): { store: MsgStore; rows: Row[]; replies: Reply[]; receipts: Array<{ id: number; state: string }> } {
  const rows: Row[] = [];
  const replies: Reply[] = [];
  const receipts: Array<{ id: number; state: string }> = [];
  let next = 1;
  const pendingOf = (addresses: string[], cutoff: string | null, limit: number): Row[] => {
    const answered = (id: number): boolean => replies.some(rep => addresses.includes(rep.from) && rep.replyTo === id) || receipts.some(x => x.id === id && x.state === 'seen'); // DSP-INBOX-BACKLOG-38: seen (= acked) mails are not pending
    return rows.filter(r => addresses.includes(r.to) && !addresses.includes(r.from)
        && (cutoff === null || r.createdAt >= cutoff)
        && !(r.kind === 'reply' && r.replyTo !== null && rows.some(o => o.id === r.replyTo && addresses.includes(o.from)))
        && !answered(r.id)
        && !(r.refs ?? []).some(x => x.startsWith('block:') || x.startsWith('door-tier:')))
      .sort((a, b) => {
        const q = (x: Row): number => (['request', 'decision'].includes(x.intent ?? '') || ['request', 'question', 'decision'].includes(x.kind ?? '')) ? 0 : 1;
        return q(a) - q(b) || b.id - a.id;
      }).slice(0, limit);
  };
  const store = {
    db: { query: (sql: string): { get: (...params: unknown[]) => undefined; all: (...params: unknown[]) => Array<{ id: number }> } => ({
      get: () => undefined,
      all: (...params: unknown[]): Array<{ id: number }> => {
        if (sql.includes('ORDER BY m.id ASC')) return []; // ackInboundReplies: no inbound tab replies in the sim
        const addresses = JSON.parse(String(params[0])) as string[]; // pendingOwnMail binds the complete recipient set
        const cutoff = String(params[2]);
        const max = Number(params.at(-1)); // the final SQL parameter is the LIMIT, after any policy parameters
        return pendingOf(addresses, cutoff, max).map(r => ({ id: r.id }));
      },
    }) },
    getMessage: (id: number): Message | null => {
      const r = rows.find(x => x.id === id) ?? replies.find(x => x.id === id);
      return (r ?? null) as unknown as Message | null;
    },
    post: (m: { from: string; to: string; replyTo?: number; refs?: readonly string[] }): { id: number } => {
      const id = next++;
      replies.push({ id, from: m.from, to: m.to, replyTo: m.replyTo ?? 0, refs: m.refs ?? [] });
      return { id };
    },
    recordReceipts(inputs: Parameters<MsgStore['recordReceipts']>[0]) {
      return inputs.map(input => store.recordReceipt(input));
    },
    recordReceipt: (r: { messageId: number; state: string }): { recorded: boolean } => {
      receipts.push({ id: r.messageId, state: r.state });
      return { recorded: true };
    },
  } as unknown as MsgStore;
  return { store, rows, replies, receipts };
}

const seedMail = (rows: Row[], id: number, from: string, ageMin: number, body: string, startMs: number): Row => {
  const r: Row = { id, from, to: 'DSP', body, kind: 'request', intent: 'request', priority: 'P1',
    refs: [`cell:DSP-${id}`], createdAt: new Date(startMs - ageMin * 60_000).toISOString(), replyTo: null, doneWhen: 'reply + seen receipt' };
  rows.push(r);
  return r;
};

const mkDeps = (store: MsgStore, now: Date, log: Array<{ id: VoiceMessage['id']; from: string; body: string }>, bus: string[], max?: number): OwnInboxDeps => ({
  address: 'DSP', store, l0: 'DSP', now, ...(max === undefined ? {} : { max }),
  voice: async (m: VoiceMessage): Promise<OwnInboxVoice> => {
    log.push({ id: m.id, from: m.from, body: m.body });
    return { reply: `#${m.id} 받았다 — 배정 검토 후 회신`, refs: [], folded: false };
  },
  bus: (item: { type: 'decision' | 'commitment' | 'status'; from: string; body: string; refs: readonly string[]; key: string; owner?: string; doneWhen?: string }, _space: string): string => {
    bus.push(`${item.type}:${item.key}`);
    return item.key;
  },
});

test('policy recovery returns non-actor PR requests to the voice path', () => {
  const root = mkdtempSync(join(tmpdir(), 'inbox-policy-recovery-'));
  try {
    const child = spawnSync(process.execPath, ['-e', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      let broken = true;
      fs.readFileSync = function(path, ...args) {
        if (broken && String(path).endsWith('/graphs/policies/request-cells.yaml')) throw new Error('policy unavailable');
        return read.call(fs, path, ...args);
      };
      syncBuiltinESMExports();
      const { MsgStore } = await import(${JSON.stringify(resolve(import.meta.dir, '../msg/msg-store.ts'))});
      const { liveOwnInboxPass } = await import(${JSON.stringify(resolve(import.meta.dir, 'own-inbox-pass.ts'))});
      const { pendingOwnMail } = await import(${JSON.stringify(resolve(import.meta.dir, 'own-inbox.ts'))});
      const { budget, withTickBudget } = await import(${JSON.stringify(resolve(import.meta.dir, '../kit/tick-clock/index.ts'))});
      const root = ${JSON.stringify(root)};
      let store = new MsgStore(root + '/messages.db'), voices = 0;
      const { id } = store.post({ from: 'OP', to: 'TC', kind: 'request', intent: 'request', body: 'Please review #49104' }, { dedupe: false });
      const tick = () => withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('tc', {
        stateRoot: root, now: new Date(), fallback: { address: 'TC', l0: 'OP' }, l0: 'OP',
        openStore: () => ({ store, close() {} }),
        voice: async () => { voices++; return { reply: 'Reviewed', refs: [], folded: false, model: 'test' }; },
      }));
      const snapshot = () => ({ voices, pending: pendingOwnMail(store, 'TC', Date.now()).some(m => m.id === id),
        replies: store.db.query("SELECT body FROM msg_messages WHERE sender = 'TC' AND reply_to = ?").all(id).map(r => r.body),
        retries: store.db.query('SELECT count(*) AS n FROM msg_inbox_durable_retries WHERE message_id = ?').get(id).n });
      await tick(); await tick();
      const held = snapshot();
      store.close(); store = new MsgStore(root + '/messages.db');
      broken = false;
      await tick(); await tick();
      const recovered = snapshot();
      store.close();
      console.log(JSON.stringify({ held, recovered }));
    `], { encoding: 'utf8', timeout: 30000 });
    expect(child.status).toBe(0);
    const result = JSON.parse(child.stdout.trim().split('\n').at(-1)!);
    expect(result.held).toEqual({ voices: 0, pending: true, replies: [], retries: 1 });
    expect(result.recovered.voices).toBe(1);
    expect(result.recovered.pending).toBe(false);
    expect(result.recovered.replies).toHaveLength(1);
    expect(result.recovered.replies[0]).toContain('Reviewed');
    expect(result.recovered.retries).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const HANDS = Array.from({ length: 12 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
const START = Date.parse('2026-12-01T09:00:00Z');

describe('DSP-INBOX-BACKLOG-38 · own-inbox same-hand bundling + per-tick cap', () => {
  test('pendingOwnMail slice semantics: default = the per-tick cap, explicit fetch window = the whole backlog', () => {
    const { store, rows } = fakeStore();
    for (let j = 0; j < 8; j++) seedMail(rows, 100 + j, 'HAND-07', 183 - j, `cell T-91${j} claim request`, START);
    const policy = loadOwnInboxPolicy();
    expect(pendingOwnMail(store, 'DSP', START).length).toBe(Math.min(8, policy.maxBundledRepliesPerTick)); // default = the per-tick cap
    expect(pendingOwnMail(store, 'DSP', START, policy.pendingFetchMax).length).toBe(8); // the fetch window = the whole backlog
  });

  test('convergence: 38 unanswered requests across 12 hands (oldest 183 min) drain to unanswered <=5 · oldest <=15 min in a bounded tick count, one bundled reply per hand per tick', async () => {
    const { store, rows, replies, receipts } = fakeStore();
    let id = 1;
    let oldest = 0;
    for (const [i, hand] of HANDS.entries()) {
      const per = i < 2 ? 4 : 3;
      for (let j = 0; j < per; j++) {
        const age = i === 0 && j === 0 ? 183 : i * 15 + j * 4 + 3;
        oldest = Math.max(oldest, age);
        const mid = id++;
        seedMail(rows, mid, hand, age, `assignment request cell DSP-${mid} — claim-request`, START);
      }
    }
    expect(rows.length).toBe(38);
    expect(oldest).toBe(183);
    const voiceLog: Array<{ id: number; from: string; body: string }> = [];
    const bus: string[] = [];
    const TICK = 3; // minutes — the wake-trigger cadence the door rides
    let ticks = 0;
    let answeredTotal = 0;
    for (; ticks < 8; ticks += 1) {
      const before = voiceLog.length;
      const rep = await answerOwnInbox(mkDeps(store, new Date(START + ticks * TICK * 60_000), voiceLog, bus));
      expect(rep.failed).toEqual([]);
      answeredTotal += rep.answered;
      const perSender = new Map<string, number>();
      for (const v of voiceLog.slice(before)) perSender.set(v.from, (perSender.get(v.from) ?? 0) + 1);
      for (const turns of perSender.values()) expect(turns).toBe(1); // same-hand bundling: ONE voice turn per hand per tick
      expect(perSender.size).toBeLessThanOrEqual(loadOwnInboxPolicy().maxBundledRepliesPerTick); // the cap bounds senders
      if (voiceLog.length === before && rep.answered === 0) break; // drained
    }
    expect(answeredTotal).toBe(38);
    expect(ticks).toBeLessThan(8);
    const pending = rows.filter(r => !replies.some(rep => rep.from === 'DSP' && rep.replyTo === r.id) && !receipts.some(x => x.id === r.id && x.state === 'seen')); // DSP-INBOX-BACKLOG-38: seen (= acked, answered inside a bundle) is not pending
    expect(pending.length).toBeLessThanOrEqual(5);
    const nowFinal = START + ticks * TICK * 60_000;
    const oldestPendingMin = pending.length ? Math.max(...pending.map(r => (nowFinal - Date.parse(r.createdAt)) / 60_000)) : 0;
    expect(oldestPendingMin).toBeLessThanOrEqual(15);
    for (const hand of HANDS) {
      const mails = rows.filter(r => r.from === hand);
      const reps = replies.filter(rep => rep.from === 'DSP' && rep.to === hand);
      const oldestId = Math.min(...mails.map(m => m.id));
      const voiced = reps.filter(rep => rep.replyTo === oldestId);
      expect(voiced.length).toBe(1); // ONE bundled (voiced) reply per hand for the whole drain, anchored on the sender's oldest
      for (const m of mails) expect(voiced[0]!.refs).toContain(`msg:${m.id}`); // the reply lists each item
      // TM-VOICE-REPLY-THREADED: every other bundled mail gets exactly one pointer reply on its own thread, citing the bundled reply
      const pointers = reps.filter(rep => rep.replyTo !== oldestId);
      expect(pointers.map(rep => rep.replyTo).sort((x, y) => x - y)).toEqual(mails.map(m => m.id).filter(x => x !== oldestId).sort((x, y) => x - y));
      for (const rep of pointers) expect(rep.refs).toEqual([`msg:${rep.replyTo}`, `msg:${voiced[0]!.id}`]);
      expect(receipts.some(x => x.id === mails[0]!.id && x.state === 'seen')).toBe(true); // acked (= seen)
    }
    expect(bus.length).toBe(38); // one bus commitment per answered request mail (idempotent keys)
  });

  test('the per-tick cap bounds bundled replies (senders), not mails: max 2 drains 12 hands x 2 mails in 6 ticks', async () => {
    const { store, rows, replies, receipts } = fakeStore();
    let id = 1;
    for (const hand of HANDS) {
      seedMail(rows, id++, hand, 120, `request A from ${hand}`, START);
      seedMail(rows, id++, hand, 60, `request B from ${hand}`, START);
    }
    const voiceLog: Array<{ id: number; from: string; body: string }> = [];
    const bus: string[] = [];
    const perTickVoice: number[] = [];
    const perTickAnswered: number[] = [];
    for (let t = 0; t < 7; t += 1) {
      const before = voiceLog.length;
      const rep = await answerOwnInbox(mkDeps(store, new Date(START + t * 3 * 60_000), voiceLog, bus, 2));
      expect(rep.failed).toEqual([]);
      perTickAnswered.push(rep.answered);
      perTickVoice.push(voiceLog.length - before);
    }
    expect(perTickVoice).toEqual([2, 2, 2, 2, 2, 2, 0]); // 2 bundled replies per tick — not 2 mails
    expect(perTickAnswered).toEqual([4, 4, 4, 4, 4, 4, 0]); // BOTH mails of each hand answer in ONE turn
    expect(rows.filter(r => !replies.some(rep => rep.from === 'DSP' && rep.replyTo === r.id) && !receipts.some(x => x.id === r.id && x.state === 'seen')).length).toBe(0);
  });

  for (const route of ['voice', 'door', 'bundled door']) {
    test(`${route} keeps a consumed reply pending until the next tick`, async () => {
      const { store, rows, replies } = fakeStore();
      const target = seedMail(rows, 501, HANDS[0]!, 1, 'Retry this request', START);
      const sibling = route === 'bundled door' ? 1 : 0;
      if (sibling) seedMail(rows, 502, target.from, 1, 'Answer this request', START);
      const bus: string[] = [];
      const deps = { ...mkDeps(store, new Date(START), [], bus),
        door: async () => route === 'voice' ? null : { reply: 'Done', refs: [] } };
      const post = store.post.bind(store);
      store.post = (input, options) => input.replyTo === target.id
        ? { id: 0 } as ReturnType<MsgStore['post']> : post(input, options);
      const pending = () => pendingOwnMail(store, target.to, START).map(m => m.id);
      const first = await answerOwnInbox(deps);
      expect({ ...first, pending: pending(), published: [...bus] }).toMatchObject({
        answered: sibling, seen: sibling, failed: [target.id], pending: [target.id], bus: [], published: [],
      });

      store.post = post;
      const retry = await answerOwnInbox({ ...deps, now: new Date(START + 60_000) });
      expect(retry).toMatchObject({ answered: 1, seen: 1, failed: [] });
      expect(pending()).toEqual([]);
      expect(replies.filter(r => r.replyTo === target.id)).toHaveLength(1);
      expect(bus).toHaveLength(route === 'voice' ? 1 : 0);
    });
  }

  test('a lone mail keeps the one-mail path: one voice turn, reply_to the mail, seen receipt, one bus item', async () => {
    const { store, rows, replies, receipts } = fakeStore();
    seedMail(rows, 501, 'HAND-03', 10, 'lone assignment request', START);
    const voiceLog: Array<{ id: number; from: string; body: string }> = [];
    const bus: string[] = [];
    const rep = await answerOwnInbox(mkDeps(store, new Date(START), voiceLog, bus));
    expect(rep).toEqual({ read: 1, answered: 1, seen: 1, bus: ['commitment:own-inbox:DSP:501'], failed: [] });
    expect(voiceLog.length).toBe(1);
    expect(replies[0]!.replyTo).toBe(501);
    expect(receipts).toContainEqual({ id: 501, state: 'seen' });
  });

  test('a voice that throws fails soft: the mail stays pending, the next tick answers it', async () => {
    const { store, rows, replies } = fakeStore();
    seedMail(rows, 601, 'HAND-04', 5, 'request the broken voice cannot answer', START);
    let throwing = true;
    const deps: OwnInboxDeps = { address: 'DSP', store, l0: 'DSP', now: new Date(START),
      voice: async (_m: VoiceMessage): Promise<OwnInboxVoice> => { if (throwing) throw new Error('llm down'); return { reply: 'ok', refs: [], folded: false }; } };
    const rep1 = await answerOwnInbox(deps);
    expect(rep1.failed).toEqual([601]);
    expect(rep1.answered).toBe(0);
    expect(replies.length).toBe(0);
    throwing = false;
    const rep2 = await answerOwnInbox({ ...deps, now: new Date(START + 3 * 60_000) });
    expect(rep2.answered).toBe(1);
    expect(rep2.failed).toEqual([]);
  });

  test('voice-turn budget policy (uses.yaml loop-voice): graded agent x super_turns_factor, fail-closed factor 1, hand-steward aliases dsp, live row verified', () => {
    const row = { super_turns_factor: 2.0, grades: { super: ['opus'] }, agents: { dsp: 'super', guardian: 'super' } };
    expect(parseSuperTurnsPolicy(row).superTurnsFactor).toBe(2);
    expect(parseSuperTurnsPolicy('junk').superTurnsFactor).toBe(1); // malformed row -> fail-closed 1
    expect(parseSuperTurnsPolicy(null).superTurnsFactor).toBe(1);
    expect(parseSuperTurnsPolicy({ super_turns_factor: 0 }).superTurnsFactor).toBe(1); // non-positive -> 1
    const pol = parseSuperTurnsPolicy(row);
    expect(voiceGradeFor('dsp', { policy: pol })).toBe('super');
    expect(voiceGradeFor('hand-steward', { policy: pol })).toBe('super'); // alias hand-steward -> dsp
    expect(voiceGradeFor('tc', { policy: pol })).toBe(null); // ungraded -> the L0's, not a silent super
    expect(loadSuperTurnsPolicy().superTurnsFactor).toBe(1); // live row: 대표 12-01 super_turns_factor 2 → 1 (no extra turns)
  });

  test('own-inbox policy pack (DSP-INBOX-BACKLOG-38): the live knobs are the pack values · a malformed knob throws · a missing pack fails closed to the same values', () => {
    const policy = parseOwnInboxPolicy(readFileSync(ownInboxPolicyPath(), 'utf8'));
    expect(policy.maxBundledRepliesPerTick).toBe(12);
    expect(policy.pendingFetchMax).toBe(40);
    expect(loadOwnInboxPolicy()).toEqual(policy);
    expect(loadOwnInboxPolicy('/nonexistent/own-inbox-policy-pack.yaml')).toEqual({ maxBundledRepliesPerTick: 12, pendingFetchMax: 40, selfInfoAckPerTick: 200 }); // missing file → fail closed (the same values)
    expect(() => parseOwnInboxPolicy('version: 2\nmax_bundled_replies_per_tick: 12\npending_fetch_max: 40')).toThrow(/version/);
    expect(() => parseOwnInboxPolicy('max_bundled_replies_per_tick: 12\npending_fetch_max: 40')).toThrow(/version/);
    expect(() => parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 0\npending_fetch_max: 40')).toThrow(/max_bundled_replies_per_tick/);
    expect(() => parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 1.5\npending_fetch_max: 40')).toThrow(/max_bundled_replies_per_tick/);
    expect(() => parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 12\npending_fetch_max: forty')).toThrow(/pending_fetch_max/);
  });
});
