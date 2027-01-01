// BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES-REST-U1 — An app ends and REST reads the phone question as expired and closed.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardView } from '../../../decisions/decision-cards.js';
import { handleOwnerQuestion } from '../../../nexus/api/browser-owner-question.js';
import type { SimWorldScenario } from '../types.js';

const EXPIRED = 'This question has expired and can no longer be answered.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES-REST-U1',
  title: 'An app ends and REST reads the phone question as expired and closed',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('question.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    let time = Date.parse('2026-12-28T00:00:00.000Z');
    const stateDir = join(ctx.universeRoot, 'question');
    mkdirSync(stateDir, { recursive: true });
    const ledger = new DecisionLedger({ stateDir, now: () => new Date(time), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const sent: CardView[] = [];
    const edits: CardView[] = [];
    const phone = new DecisionCardService({
      ledger, ownerIds: ['7001'], signer: null, now: () => new Date(time), transport: {
        platform: 'telegram', ownerChats: async () => ['7001'],
        send: async (chat, view) => { sent.push(view); return { chat, message: String(sent.length) }; },
        edit: async (_ref, view) => { edits.push(view); }, notify: async () => undefined,
      },
    });
    const ask = async (suffix = '', method = 'GET') => handleOwnerQuestion(new Request(`http://local/v1/browser/owner-question${suffix}`, {
      method,
      ...(method === 'POST' ? { body: JSON.stringify({ host: 'money.example', sites: ['work.example'], locale: 'en' }) } : {}),
    }), { ledger, now: () => time, authorize: () => true });

    const created = await ask('', 'POST');
    check('question created', created.status, 201);
    const { id } = await created.json() as { id: string };
    await phone.tick();
    check('phone card is created', sent.length, 1);
    check('phone card names the site', sent[0]?.text.includes('work.example'), true);
    check('phone card has answer buttons', sent[0]?.buttons.length > 0, true);
    const dueAt = ledger.show(id).dueAt;
    check('question has deadline', typeof dueAt, 'string');

    // The app ends after its phone question deadline; the next real REST read owns expiry cleanup.
    time = Date.parse(dueAt!) + 1;
    const firstRead = await ask(`/${id}`);
    const first = await firstRead.json() as { answer: string; sent: boolean };
    check('REST read confirms card was sent', first.sent, true);
    check('REST read is terminal', first.answer, 'deny');
    check('REST read is closed', ledger.show(id).status, 'withdrawn');
    check('REST read records expiry', ledger.show(id).withdrawReason, EXPIRED);
    await phone.tick();
    check('phone card is updated as expired', edits.at(-1)?.text.includes(EXPIRED), true);
    check('phone card closes its buttons', edits.at(-1)?.buttons.length, 0);

    const secondRead = await ask(`/${id}`);
    const second = await secondRead.json() as { answer: string; sent: boolean };
    check('repeated REST read confirms card was sent', second.sent, true);
    check('repeated REST read stays terminal', second.answer, 'deny');
    check('repeated REST read stays closed', ledger.show(id).status, 'withdrawn');
    check('app asks site and card is read again', {
      cardSite: sent[0]?.text.includes('work.example'),
      cardButtons: sent[0]?.buttons.length > 0,
      restSent: second.sent,
      restAnswer: second.answer,
    }, { cardSite: true, cardButtons: true, restSent: true, restAnswer: 'deny' });
    // The asker can also finish before the deadline and explicitly close its card.
    const next = await ask('', 'POST');
    const { id: endedId } = await next.json() as { id: string };
    await phone.tick();
    check('second card has answer buttons', sent.at(-1)?.buttons.length! > 0, true);
    check('app closes question', (await ask(`/${endedId}`, 'DELETE')).status, 200);
    await phone.tick();
    check('ended card says it is no longer needed', edits.at(-1)?.text.includes('Answered on the computer, or no longer needed.'), true);
    check('ended card has no buttons', edits.at(-1)?.buttons.length, 0);
    check('ended question remains denied', ((await (await ask(`/${endedId}`)).json()) as { answer: string }).answer, 'deny');
    check('old ended card cannot grant access', (await phone.tap('7001', `dec:${endedId}:a`, { chatId: '7001' })).kind, 'closed');
    check('old ended card stays denied', ((await (await ask(`/${endedId}`)).json()) as { answer: string }).answer, 'deny');
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
