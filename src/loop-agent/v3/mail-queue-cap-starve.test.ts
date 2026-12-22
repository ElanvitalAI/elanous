import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import type { AgentPorts } from '../runtime.js';
import { supervisorTick } from './supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from './mail-queue-kind.js';
import { MsgStore, type MessageEnvelope } from '../../msg/msg-store.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';

const MIN = 60_000; // 출처: 내부 문서 `CONDUCTOR` (unit conversion: 1 minute in ms)
// several real supervisor ticks (agent.yaml lint ⊕ the kind ⊕ the msg ledger) — over bun's 5 s default on a loaded host; the
// sibling sim tests (op-chief-of-staff · cos-parity · cos-mail-tick-v4) carry the same bound
setDefaultTimeout(240_000);
const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupWorld(opts: { refuseClose?: boolean; jevWake?: Set<number>; recommend?: MailQueueDeps["recommend"] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cos-cap-starve-'));
  temps.push(root);
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const storePath = join(root, 'msg', 'messages.db');
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = new MsgStore(storePath);
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'UX', 'MK'] }] });
  const card = loadCard('steward-mail');
  const live = liveMailQueueDeps(
    { stateRoot, card },
    {
      storePath,
      ladder,
      writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] },
    },
  );
  const deps: MailQueueDeps = {
    ...live,
    queue: (recipient, now) => live.queue(recipient, now)?.map(item =>
      opts.jevWake?.has(item.id) ? { ...item, reason: 'jev-wake' } : item) ?? null,
    ...(opts.refuseClose
      ? { close: (_r, ids) => ({ closed: [], refused: ids.map(id => ({ id, why: 'refused-for-test' })) }) }
      : {}),
    jev: async () => ({ word: 'decision', p: 0.9 }),
    stewardTick: async () => 'sorting tick (test)',
    recommend: opts.recommend ?? (async () => null),
  };
  const body = createMailQueueBody({ stateRoot, card }, deps);
  const ports: AgentPorts = {
    memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor),
    post: () => 1,
    beat: () => {},
  };
  const T0 = Date.now() + 2_000; // 출처: 내부 문서 `CONDUCTOR` (clock offset past synchronous post timestamps)
  const post = (m: MessageEnvelope) => store.post(m, { dedupe: false }).id;
  const opQueue = () => store.list('OP', store.getCursor('OP'), 1000);
  const tick = (min: number) => supervisorTick(card, body, ports, new Date(T0 + min * MIN));
  return { store, card, post, opQueue, tick, close: () => store.close() };
}

// The senders are seats, not hands: a hand's question goes to its owner as its own mail (COS-FOLDS-REQUEST-WITHOUT-ANSWER), never into this card.
describe('COS-CARD-CAP-STARVE — 30-min guaranteed bundle card & no next-tick starvation loop', () => {
  test('agent.yaml & goal.yaml declare bundle_guarantee_min: 30 in policies and limits', () => {
    const card = loadCard('steward-mail');
    expect(card.policies?.bundle_guarantee_min).toBe(30); // 출처: 내부 문서 `CONDUCTOR`
    expect(card.authority?.limits).toContain('bundle_guarantee_min');
  });

  test('under saturated hourly cap (6+ COS->OP mails), brief:OP & fold:OP deliver 1 guaranteed card every 30 min with zero next-tick loops', async () => {
    const w = setupWorld();
    try {
      // Saturate COS->OP hourly cap (6 cards at T0)
      for (let i = 0; i < 6; i++) {
        w.post({ from: 'COS', to: 'OP', kind: 'info', intent: 'info', refs: ['steward-mail:card'], body: `prior card ${i}` });
      }
      // Pending decisions & info fold rows
      const decisions = Array.from({ length: 12 }, (_, i) =>
        w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:BUDGET'], body: `결정 필요 ${i}` }),
      );
      const infos = Array.from({ length: 8 }, (_, i) =>
        w.post({ from: 'MK', to: 'OP', kind: 'status', intent: 'info', body: `진행 보고 ${i}` }),
      );

      // At T0 (0m after prior 6 cards): waits for 30m guarantee window, zero "다음 틱에" lines
      const t0 = await w.tick(0);
      expect(t0.report.failed).toEqual([]);
      for (const act of t0.report.acted) {
        expect(act).not.toContain('다음 틱에');
      }
      expect(w.opQueue().filter(m => m.from === 'COS').length).toBe(6);

      // At T0+30m (still within 60m rolling hour -> sentCount is STILL 6 -> capLeft <= 0):
      // BOTH brief:OP and fold:OP get 1 guaranteed bundle card!
      const t30 = await w.tick(30);
      expect(t30.report.failed).toEqual([]);
      for (const act of t30.report.acted) {
        expect(act).not.toContain('다음 틱에');
      }
      const q30 = w.opQueue();
      const briefs30 = q30.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      const folds30 = q30.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:card'));
      expect(briefs30.length).toBe(1);
      expect(briefs30[0]!.body).toContain(`결정 대기 ${decisions.length}건`);
      expect(folds30.length).toBe(6); // COS-LOOP-V4 S13: the news card is hourly (fold_guarantee_min 60) — it waits, no «다음 틱에» loop
      expect(decisions.some(id => q30.some(m => m.id === id))).toBe(false);
      // the news rows wait (held) for the hourly news card — closed at T0+60m

      // At T0+45m: saturate hourly cap again with fresh COS mails & add new decisions
      for (let i = 0; i < 6; i++) {
        w.post({ from: 'COS', to: 'OP', kind: 'info', intent: 'info', refs: ['steward-mail:misc'], body: `mid-hour mail ${i}` });
      }
      const wave2 = Array.from({ length: 5 }, (_, i) =>
        w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:SECURITY'], body: `2차 결정 ${i}` }),
      );
      const t45 = await w.tick(45);
      expect(t45.report.failed).toEqual([]);
      for (const act of t45.report.acted) {
        expect(act).not.toContain('다음 틱에');
      }
      // Still inside 30m since T0+30m brief -> holds cleanly until T0+60m
      expect(w.opQueue().filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief')).length).toBe(1);

      // At T0+60m (30m after T0+30m brief, even with 6+ mails in rolling hour): guaranteed 2nd brief arrives!
      const t60 = await w.tick(60);
      expect(t60.report.failed).toEqual([]);
      for (const act of t60.report.acted) {
        expect(act).not.toContain('다음 틱에');
      }
      const q60 = w.opQueue();
      const briefs60 = q60.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      expect(briefs60.length).toBe(2);
      expect(q60.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:card')).length).toBe(7); // the hourly news card at T0+60m
      expect(infos.some(id => q60.some(m => m.id === id))).toBe(false);
      expect(wave2.some(id => q60.some(m => m.id === id))).toBe(false);
    } finally {
      w.close();
    }
  });

  test('answered decisions are excluded, including door-held mail, without hiding unanswered or third-party replies', async () => {
    const w = setupWorld();
    try {
      const answered = w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'decision', body: 'answered direct' });
      const held = w.post({ from: 'UX', to: 'COS', kind: 'request', intent: 'decision', refs: ['door-tier:held', 'forwarded-from:OP'], body: 'answered held' });
      const pending = w.post({ from: 'MK', to: 'OP', kind: 'request', intent: 'decision', body: 'still pending' });
      w.post({ from: 'OP', to: 'UX', kind: 'info', intent: 'info', replyTo: answered, body: 'decided' });
      w.post({ from: 'OP', to: 'UX', kind: 'info', intent: 'info', replyTo: held, body: 'decided held' });
      w.post({ from: 'UX', to: 'MK', kind: 'info', intent: 'info', replyTo: pending, body: 'not the decision maker' });
      await w.tick(40);
      const briefs = w.opQueue().filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      expect(briefs.length).toBe(1);
      expect(briefs[0]!.refs).toContain(`msg:${pending}`);
      expect(briefs[0]!.refs).not.toContain(`msg:${answered}`);
      expect(briefs[0]!.refs).not.toContain(`msg:${held}`);
    } finally { w.close(); }
  });

  test('COS omits answered Jev decisions and replies received during recommendation', async () => {
    const jevWake = new Set<number>();
    let replyDuringRecommendation: (() => void) | undefined;
    const w = setupWorld({
      jevWake,
      recommend: async () => {
        await Promise.resolve();
        replyDuringRecommendation?.();
        return 'Recommendation for the original bundle';
      },
    });
    try {
      const alreadyAnswered = w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'request', body: 'Jev decision already answered' });
      jevWake.add(alreadyAnswered);
      w.post({ from: 'OP', to: 'UX', kind: 'info', replyTo: alreadyAnswered, body: 'Approved' });
      const late = w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'decision', body: 'Decision answered during recommendation' });
      const pending = w.post({ from: 'MK', to: 'OP', kind: 'request', intent: 'decision', body: 'Decision still pending' });
      replyDuringRecommendation = () => {
        w.post({ from: 'OP', to: 'UX', kind: 'info', replyTo: late, body: 'Approved during recommendation' });
      };

      const tick = await w.tick(40);
      expect(tick.report.failed).toEqual([]);
      expect(w.opQueue().filter(m => m.refs?.includes('steward-mail:brief')).map(m => m.refs))
        .toEqual([['steward-mail:brief', `msg:${pending}`]]);
      const brief = w.opQueue().find(m => m.refs?.includes('steward-mail:brief'));
      expect(brief?.body).toContain('결정 대기 1건');
      expect(brief?.body).not.toContain('Recommendation for the original bundle');
      expect(w.store.listReplies(late).map(m => m.body)).toEqual(['Approved during recommendation']);
      // the answered originals are settled (closed · not held) — the next tick neither re-reads them nor loops on an empty brief
      expect(w.opQueue().some(m => m.id === alreadyAnswered || m.id === late)).toBe(false);
      const next = await w.tick(41);
      expect(next.report.failed).toEqual([]);
      expect(next.report.acted.join(' ')).not.toContain('No pending decisions');
    } finally { w.close(); }
  });

  test('same bundle digest re-emission inside 30m window is suppressed even when hourly cap has room', async () => {
    const w = setupWorld({ refuseClose: true });
    try {
      w.post({ from: 'UX', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:BUDGET'], body: '동일 묶음 테스트' });
      // First emit succeeds (under cap and never sent)
      await w.tick(0);
      const briefs1 = w.opQueue().filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      expect(briefs1.length).toBe(1);

      // Reopen handled state by clearing handled indirectly is not needed if close refused — handled still records id,
      // so verify that a reopen + same digest inside 30m does not emit a duplicate card.
      const card2 = await w.tick(10);
      expect(card2.report.failed).toEqual([]);
      const briefs2 = w.opQueue().filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      expect(briefs2.length).toBe(1);
    } finally {
      w.close();
    }
  });
});
