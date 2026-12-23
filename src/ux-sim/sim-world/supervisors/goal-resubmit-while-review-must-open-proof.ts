import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { liveStewardDeskSubmit } from '../../../resource-opt/steward-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RESUBMIT-WHILE-REVIEW-MUST-OPEN-PROOF',
  title: 'C1 E1 U1 · BRD and steward stop at the reviewed head, repair and PASS enter once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const old = 'a'.repeat(40), repair = 'b'.repeat(40);
    const review = (pr: number, verdict: string, mustFix: string[], reviewer = 'second', at = '2026-12-19T02:00:00Z', owner = 'OP') =>
      writeFileSync(join(dir, `${reviewer}-${pr}-${old.slice(0, 12)}.json`), JSON.stringify({
        pr, headCommit: old, reviewer, reviewed: true, at, verdict, mustFix, reviewRounds: { owner },
      }));
    review(1, 'pass', [], 'first', '2026-12-19T01:00:00Z');
    review(1, 'fail', ['broken']);
    review(2, 'fail', ['fixed on next commit']);
    review(3, 'pass', []);
    const brd = (pr: number, head: string) => submit(store, kinds, {
      kind: 'pregate-light', by: 'BRD', params: { pr: String(pr), head },
    }, Date.now());
    const steward = liveStewardDeskSubmit(root);
    const refusal = (ask: () => unknown) => {
      try { ask(); return 'admitted'; } catch (e) { return (e as Error).message; }
    };
    const reasons = [refusal(() => brd(1, old)), refusal(() => steward({ pr: 1, head: old, by: 'OP' }))];
    const fixed = brd(2, repair);
    const again = steward({ pr: 2, head: repair, by: 'OP' });
    const pass = brd(3, old);
    review(3, 'warn', ['still open']);
    const warn = refusal(() => brd(3, old));
    review(3, 'warn', []);
    const cleared = brd(3, old);
    review(1, 'pass', [], 'second', '2026-12-19T03:00:00Z');
    const reopened = brd(1, old);
    // An unscoped receipt cannot prove delivery to the next review or owner.
    const legacy = join(store.root, 'review-must-open', reopened.job.key);
    mkdirSync(join(store.root, 'review-must-open'), { recursive: true });
    writeFileSync(legacy, 'old receipt');
    const at = '2026-12-19T04:00:00Z';
    review(1, 'warn', ['new finding'], 'second', at);
    const second = refusal(() => steward({ pr: 1, head: old, by: 'OP' }));
    refusal(() => brd(1, old));
    review(1, 'warn', ['new finding'], 'second', at, 'TC');
    refusal(() => brd(1, old));
    // A hand's PR stays the hand's mail, one per review. Every other writer's goes to the owner of repairs, one per PR and day.
    const handSeat = ['HAND', '7'].join('-');
    review(1, 'warn', ['new finding'], 'second', at, handSeat);
    refusal(() => brd(1, old));
    const mail = openMsgStore(defaultMsgStorePath(root));
    const requests: string[] = [];
    try {
      for (const seat of ['RUN-DOCTOR', handSeat, 'OP', 'TC', 'COS']) {
        for (const msg of mail.listByRecipient(seat)) {
          if (msg.correlationId === reopened.job.key || seat === handSeat) requests.push(seat);
        }
      }
    } finally { mail.close(); }
    const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(e => e.ev === 'review-must-open');
    const jobs = store.list().map(j => j.params.pr).sort();
    ctx.recorder.event('sup:review-must-open', { reasons, warn, events, jobs, requests });
    const ok = reasons.every(r => r === `review-must-open: PR #1 head ${old} review FAIL must 1`)
      && warn === `review-must-open: PR #3 head ${old} review WARN must 1`
      && second === `review-must-open: PR #1 head ${old} review WARN must 1`
      && requests.join() === `RUN-DOCTOR,${handSeat}`
      && events.slice(3).map(e => e.handoff).join() === 'already-sent,already-sent,already-sent,sent'
      && events.length === 7 && events[0].by === 'BRD' && events[0].to === 'RUN-DOCTOR' && events[0].handoff === 'sent'
      && events[1].by === 'OP' && events[1].handoff === 'already-sent'
      && fixed.job.status === 'queued' && again.reused && again.key === fixed.job.key
      && pass.job.status === 'queued' && cleared.reused && jobs.join() === '1,2,3';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ reasons, warn, events, jobs, requests }) };
  },
}];
