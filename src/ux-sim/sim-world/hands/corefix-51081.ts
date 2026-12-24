import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51081',
  title: 'Closing before the first handoff responds retains its owner',
  async run(ctx) {
    const root = join(ctx.universeRoot, `corefix-51081-${ctx.engine}-${ctx.seed}`);
    const now = Date.UTC(2026, 11, 22, 3) + ctx.seed * 1000;
    const errors: string[] = [];
    const check = (part: string, label: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: ${label} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    try {
      const early = await submitFailure(`Supply early closure seed ${ctx.seed}`, { kind: 'loop', ref: 'supply-refill' }, root, now);
      const duplicate = await submitFailure(`Supply early closure seed ${ctx.seed}`, { kind: 'loop', ref: 'supply-refill' }, root, now + 1);
      await sweepFailures(root, now + 2);
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const first = store.findByProvenanceKey(`failure:${early.id}:handoff:1`);
        const before = failures(root).find(r => r.id === early.id)!;
        check('E1', 'duplicate failure id and merged count', [early.id, 2, 1], [duplicate.id, before.count, failures(root).filter(r => r.ref === 'supply-refill').length]);
        check('U1', 'initial real handoff recipient and owner', ['BRD', 'SUPPLY', 'SUPPLY'], [first?.to, before.handoffTo, before.owner]);
        await closeFailure(early.id, 'test green early repair', root, now + 3);
        const closed = failures(root).find(r => r.id === early.id)!;
        for (const part of ['C1', 'E1', 'U1']) {
          check(part, 'closed handoff owner and decision', [before.handoffTo, before.owner, before.decision], [closed.handoffTo, closed.owner, closed.decision]);
          check(part, 'closed status and attempt', ['closed', 1], [closed.status, closed.handoffAttempt]);
          check(part, 'unsent second handoff', null, store.findByProvenanceKey(`failure:${early.id}:handoff:2`));
        }
        const later = await submitFailure(`Supply fallback seed ${ctx.seed}`, { kind: 'loop', ref: 'supply-refill' }, root, now + 4);
        await sweepFailures(root, now + 5);
        await sweepFailures(root, now + 30 * 60_000 + 10);
        const fallback = store.findByProvenanceKey(`failure:${later.id}:handoff:2`);
        const rerouted = failures(root).find(r => r.id === later.id)!;
        for (const part of ['C1', 'E1', 'U1']) {
          check(part, 'unanswered open handoff sends exactly one fallback', ['COS', 'COS', 'COS', 2, null], [fallback?.to, rerouted.handoffTo, rerouted.owner, rerouted.handoffAttempt, store.findByProvenanceKey(`failure:${later.id}:handoff:3`)]);
        }
        await closeFailure(later.id, 'test green fallback repair', root, now + 30 * 60_000 + 20);
        check('E1', 'fallback repair closes same failure and completes mail', ['closed', 'done'], [failures(root).find(r => r.id === later.id)?.status, fallback && store.explicitAck('COS', fallback.id)]);
      } finally { store.close(); }
    } catch (error) {
      errors.push(`U1: real inbox execution expected success, observed ${String(error)}.`);
    }
    return errors.length ? simWorldFailure(errors.join('\u2028'), errors.join('\u2028')) : { ok: true };
  },
}];
