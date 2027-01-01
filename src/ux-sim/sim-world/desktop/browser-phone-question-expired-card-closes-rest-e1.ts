import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardView } from '../../../decisions/decision-cards.js';
import { handleOwnerQuestion } from '../../../nexus/api/browser-owner-question.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES-REST-E1',
  title: 'An expired phone question cannot grant access',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('question.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    let time = Date.parse('2026-12-28T00:00:00.000Z');
    let cut = false, deadline = 0;
    const stateDir = join(ctx.universeRoot, 'question'); mkdirSync(stateDir, { recursive: true });
    const ledger = new DecisionLedger({ stateDir, now: () => { if (cut) time = deadline; return new Date(time); }, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const sent: CardView[] = [], edits: CardView[] = [];
    const phone = new DecisionCardService({ ledger, ownerIds: ['7001'], signer: null, now: () => new Date(time), transport: {
      platform: 'telegram', ownerChats: async () => ['7001'], send: async (chat, view) => { sent.push(view); return { chat, message: String(sent.length) }; },
      edit: async (_ref, view) => { edits.push(view); }, notify: async () => undefined,
    } });
    await phone.tick();
    const ask = async (suffix = '', method = 'GET') => handleOwnerQuestion(new Request(`http://local/v1/browser/owner-question${suffix}`, { method, ...(method === 'POST' ? { body: JSON.stringify({ host: 'money.example', sites: ['work.example'], locale: 'en' }) } : {}) }), { ledger, now: () => time, authorize: () => true });
    const created = await ask('', 'POST');
    const { id } = await created.json() as { id: string };
    await phone.tick();
    check('card sent', sent.length, 1);
    deadline = Date.parse(ledger.show(id).dueAt!); cut = true;
    const result = await phone.tap('7001', `dec:${id}:a`, { chatId: '7001' });
    cut = false;
    check('racing tap is closed', result.kind, 'closed');
    check('no decision recorded', ledger.show(id).status, 'withdrawn');
    check('no approval returned', ((await (await ask(`/${id}`)).json()) as { answer: string }).answer, 'deny');
    check('card says expired', edits.at(-1)?.text.includes('This question has expired and can no longer be answered.'), true);
    check('no answer buttons', edits.at(-1)?.buttons.length, 0);
    check('repeated tap closed', (await phone.tap('7001', `dec:${id}:a`, { chatId: '7001' })).kind, 'closed');
    const second = await ask('', 'POST'); const other = (await second.json() as { id: string }).id;
    await phone.tick(); time = Date.parse(ledger.show(other).dueAt!); await phone.tick();
    check('existing sweep withdraws', ledger.show(other).status, 'withdrawn');
    check('existing sweep removes buttons', edits.at(-1)?.buttons.length, 0);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
