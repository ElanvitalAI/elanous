// TC-MAIL-486018: the clock's real case sweep and digest, with synthetic mail and time.
// The steward applies the shipped A–D table to TC blocks; unmatched questions remain unanswered.
import { mkdirSync } from 'node:fs';
import { applyBlockAnswer, blockFacts, decideBlockAnswer, type OpenBlock } from '../../../kit/mail-route/block-answer.js';
import { appendBlockAnswer, blockAnswersPath, readBlockAnswers } from '../../../kit/work-pull/block-answers.js';
import { join } from 'node:path';
import { blockClockDigests, syncBlockClock, type BlockClockPost, type OpenBlockIn } from '../../../fed-state/block-clock.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { answerListing } from '../../../kit/mail-route/block-answer-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486018',
  title: 'TC block summary and decision expiry',
  async run(ctx) {
    const clock = loadPullPolicy().blockClock;
    if (!clock) return simWorldFailure('clock missing', 'clock missing');
    const now = new Date('2026-12-01T12:00:00.000Z');
    const block: OpenBlockIn & { kind: string } = {
      version: '0.4.27', cell: 'GATE-HOST-TOOLCHAIN-PARITY', by: 'HAND-03', on: 'TC',
      at: '2026-12-01T11:11:00.000Z', reason: 'question', kind: 'question', answered: false,
    };
    const posts: BlockClockPost[] = [];
    const releases: string[] = [];
    const root = join(ctx.universeRoot, 'clock');
    mkdirSync(root, { recursive: true });
    const deps = (time: Date) => ({
      stateRoot: root, now: time, clock,
      isCoordinator: (seat: string) => seat === 'TC', coordinatorOf: () => 'TC',
      post: (key: string, to: string, body: string) => { posts.push({ key, to, body }); return 1; },
      release: (b: OpenBlockIn, reason: string) => { releases.push(`${b.cell}:${reason}`); return true; },
      note: () => true,
    });
    const first = syncBlockClock([block], deps(now));
    const digest = blockClockDigests(posts, [block], now, {
      clock, batchMs: readStewardMailPolicy().caseDigest.noticeBatchMs, owner: () => 'TC',
    });
    const expected = '[block 묶음 · 15분] TC 앞 열린 block 1 · 45분+ 1 · 새 알림 1 · 상향 0 · 꼴: question 1 · 기다리는 손: HAND-03 1 · 오래된 칸: GATE-HOST-TOOLCHAIN-PARITY(HAND-03 · 49m) — 정해진 꼴(A~D)은 우편 집사가 답한다 · 남은 결정 = eln work answer --to-me (90분이면 풀로 간다)';
    if (first.opened.length !== 1 || first.escalated.length !== 0 || digest.length !== 1 || digest[0]?.to !== 'TC' || digest[0]?.body !== expected)
      return simWorldFailure('summary mismatch', JSON.stringify({ first, digest }));
    const repeat = syncBlockClock([block], deps(now));
    if (repeat.opened.length !== 0 || posts.length !== 1) return simWorldFailure('duplicate notice', JSON.stringify({ repeat, posts }));
    const expiry = syncBlockClock([block], deps(new Date('2026-12-01T12:41:00.000Z')));
    if (expiry.released.length !== 1 || releases.join(',') !== 'GATE-HOST-TOOLCHAIN-PARITY:clock-release')
      return simWorldFailure('expiry mismatch', JSON.stringify({ expiry, releases }));
    // Exercise the same policy, facts, application and durable answer ledger used by the block door and steward tick.
    const answerPath = blockAnswersPath(ctx.universeRoot);
    const policy = readStewardMailPolicy().blockAnswer;
    const b = (cell: string, extra: Partial<OpenBlock> = {}): OpenBlock => ({
      version: '0.4.27', cell, by: 'HAND-03', on: 'TC', at: '2026-12-01T11:55:00.000Z', ...extra,
    });
    const blocks: Array<[OpenBlock, string]> = [
      [b('A'), 'A:release'], [b('B', { kind: 'receipt' }), 'B:proceed'],
      [b('C', { about: 'writer' }), 'C:release'], [b('D', { about: 'launch-path' }), 'D:proceed'],
      [b('UNMATCHED', { kind: 'question', about: 'other' }), 'wait:no-rule'],
      [b('CROWN', { about: 'money' }), 'crown:about:money'],
      [b('OTHER-SEAT', { on: 'JUD', kind: 'receipt' }), 'wait:not-for-steward'],
    ];
    const cells = [
      { id: 'A-WIP', status: 'yellow', owner: 'HAND-03' },
      { id: 'C', status: 'yellow', writer: { seat: 'HAND-04', at: '2026-12-01T11:59:00.000Z' } },
    ];
    // Outside board facts are varied per block so the A fixture cannot mask the other patterns.
    const mails: Array<{ key: string; to: string; kind: string }> = [];
    const resumed: string[] = [];
    const apply = {
      now, voice: 'COS',
      answer: (x: OpenBlock, r: { pattern: string; action: 'proceed' | 'release' | 'escalate'; text: string }) =>
        appendBlockAnswer(answerPath, { op: 'answer', at: now.toISOString(), version: x.version, cell: x.cell, blockAt: x.at,
          on: x.on, by: 'COS', pattern: r.pattern, action: r.action, auto: true, source: 'steward:mail', text: r.text }).written,
      resume: (x: OpenBlock) => { resumed.push(x.cell); return true; },
      post: (key: string, m: { to: string; kind: string }) => { if (!mails.some((v) => v.key === key)) mails.push({ key, to: m.to, kind: m.kind }); return 1; },
    };
    for (const [x, want] of blocks) {
      const facts = blockFacts({ block: x, cells: x.cell === 'A' ? cells : cells.filter((c) => c.id !== 'A-WIP'), prs: [], nowMs: now.getTime(), pull: loadPullPolicy() });
      const decision = decideBlockAnswer(x, facts, policy);
      const actual = decision.verdict === 'answer' ? `${decision.pattern}:${decision.action}` : `${decision.verdict}:${decision.why}`;
      if (actual !== want) return simWorldFailure('steward mismatch', `${x.cell}: ${actual} != ${want}`);
      if (x.cell === 'UNMATCHED') {
        const listing = answerListing([{ block: x, decision, written: false }]);
        if (listing.counts.decision !== 1 || !listing.lines[0]?.includes('UNMATCHED'))
          return simWorldFailure('owner listing mismatch', JSON.stringify(listing));
      }
      applyBlockAnswer(x, decision, apply);
    }
    const rows = readBlockAnswers(answerPath);
    if (rows.map((r) => `${r.cell}:${r.pattern}`).sort().join(',') !== 'A:A,B:B,C:C,D:D')
      return simWorldFailure('steward ledger mismatch', JSON.stringify(rows));
    if (resumed.sort().join(',') !== 'A,C' || mails.filter((m) => m.to === 'HAND-03').length !== 4 ||
      !mails.some((m) => m.to === 'TC' && m.kind === 'decision'))
      return simWorldFailure('steward effects mismatch', JSON.stringify({ resumed, mails }));
    ctx.recorder.event('clock-summary-and-expiry', { summary: digest[0].body, releases });
    return { ok: true };
  },
}];
