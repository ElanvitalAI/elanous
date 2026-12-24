import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardRef, type CardView } from '../../../decisions/decision-cards.js';
import type { PendingQuestion } from '../../../ask-user-question/pending-questions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50152',
  title: 'Failed stale card edits are retried without disturbing fresh cards',
  async run(ctx) {
    let clock = Date.parse('2026-12-22T00:00:00Z');
    const now = () => new Date(clock);
    const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now,
      resolveVersion: () => ({ released: '0.4.24', dev: '0.4.25-dev.0' }) as never });
    const question = (id: string, expires: number): PendingQuestion => ({
      id, runId: id, startedAt: now().toISOString(), expiresAt: new Date(clock + expires).toISOString(),
      surface: 'file', delivery: 'file', questions: [{ id: 'scope', question: id, impact: 'high',
        options: [{ label: 'Continue', description: 'Resume' }, { label: 'Stop', description: 'Stop' }] }],
    });
    const stale = question('auq:stale:abcde', 60_000);
    const fresh = question('auq:fresh:abcde', 120_000);
    const views = new Map<string, CardView>();
    const attempts: string[] = [];
    let fail = true;
    const transport = {
      platform: 'telegram' as const,
      ownerChats: async () => ['one', 'two'],
      send: async (chat: string, view: CardView): Promise<CardRef> => {
        const ref = { chat, message: String(views.size + 1) };
        views.set(`${chat}/${ref.message}`, view);
        return ref;
      },
      edit: async (ref: CardRef, view: CardView) => {
        const key = `${ref.chat}/${ref.message}`;
        attempts.push(key);
        if (ref.chat === 'one' && view.text.includes(stale.id) && fail) { fail = false; throw new Error('temporary edit failure'); }
        views.set(key, view);
      },
      notify: async () => {},
    };
    const options = { ledger, now, signer: null, ownerIds: ['one', 'two'], transport,
      pendingQuestions: () => ({ ok: true as const, questions: [stale, fresh] }) };
    const first = await new DecisionCardService(options).tick();
    const entries = ledger.list({ status: 'all' });
    const expired = entries.find(e => e.resume?.questionId === stale.id)!;
    const live = entries.find(e => e.resume?.questionId === fresh.id)!;
    const staleRefs = [...views.entries()].filter(([, view]) => view.text.includes(expired.id)).map(([key]) => key);
    const freshRefs = [...views.entries()].filter(([, view]) => view.text.includes(live.id)).map(([key]) => key);
    clock += 60_000;
    const failedTick = await new DecisionCardService(options).tick();
    const afterFailure = staleRefs.map(key => views.get(key)!.buttons.length);
    const retryTick = await new DecisionCardService(options).tick();
    const afterRetry = staleRefs.map(key => views.get(key)!.buttons.length);
    const swept = ledger.show(expired.id);
    const liveEntry = ledger.show(live.id);
    const failures: string[] = [];
    const check = (part: string, ok: boolean, expected: string, observed: unknown) => {
      if (!ok) failures.push(`${part}: expected ${expected}, observed ${JSON.stringify(observed)}`);
    };
    check('C1', staleRefs.length === 2 && afterFailure[0]! > 0 && afterFailure[1] === 0 && afterRetry.every(n => n === 0) && attempts.filter(k => k === staleRefs[0]).length === 2 && attempts.filter(k => k === staleRefs[1]).length === 1,
      'failed stale message retried and both stale messages closed once', { staleRefs, afterFailure, afterRetry, attempts });
    check('E1', swept.status === 'withdrawn' && swept.history.filter(row => row.type === 'withdrawn').length === 1 && liveEntry.status === 'open' && freshRefs.length === 2 && freshRefs.every(key => views.get(key)!.buttons.length > 0) && afterRetry.every(n => n === 0),
      'one expired cleanup row and closed buttons, fresh decision open with buttons', { stale: swept.status, rows: swept.history.filter(row => row.type === 'withdrawn').length, fresh: liveEntry.status, freshButtons: freshRefs.map(key => views.get(key)!.buttons.length), afterRetry });
    check('U1', first.sent === 2 && failedTick.closed === 0 && retryTick.closed === 1 && swept.withdrawReason?.includes('Expired pending question') === true && afterRetry.every(n => n === 0),
      'real ticks send 2, report 0 closures on failure then 1 on retry, with expired cleanup row', { first, failedTick, retryTick, reason: swept.withdrawReason, afterRetry });
    if (failures.length) throw new Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
