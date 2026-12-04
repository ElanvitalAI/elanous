// Done when: Home returns the three open closed-choice decisions as cards with their choices and recommendation.
// Done when: A generic operational approval is excluded from cards and counted as another open decision.
// Done when: Choosing a card option records the choice and removes that card from Home.
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { handleDesktopHome } from '../../../nexus/api/desktop-home-route.js';
import { decide, listOpenDecisions } from '../../../../apps/pwa/src/lib/decisions-api.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-NEEDS-YOU-JEV',
  title: 'Needs you shows only Jev closed-choice decision cards',
  async run(ctx) {
    const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now: () => new Date('2026-12-03T00:00:00Z'), resolveVersion: () => ({ released: null, dev: '0.4.5', codename: null }) });
    const raise = (title: string, a: string, b: string) => ledger.raise({ title, category: 'scope', scqa: { s: 'A choice is needed.', c: 'There are alternatives.' }, options: [{ key: 'a', label: a, consequence: 'First' }, { key: 'b', label: b, consequence: 'Second' }], recommendation: { option: 'a', why: 'Simpler.' }, raisedBy: { agent: 'UX' } });
    const first = raise('Storage', 'SQLite', 'Postgres');
    raise('Region', 'East', 'West');
    raise('Format', 'HTML', 'PDF');
    raise('Continue heal run?', 'Approve', 'Decline');
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDecisions(new Request(`http://localhost${path}`, init), { authorize: () => true, ledger, signer: null }) };
    const home = async () => (await handleDesktopHome(new Request('http://localhost/v1/desktop/home'), { authorize: () => true, listOpenDecisions: () => listOpenDecisions(client) })).json() as Promise<{ needsYou: { items: Array<{ title: string; options: Array<{ id: string; label: string }>; recommended: string | null; why: string }>; otherOpen?: number } }>;
    const check = (name: string, actual: unknown, expected: unknown): SimWorldScenarioOutcome | null => {
      ctx.recorder.event('desktop.needs-you.check', { name, actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? null : { ok: false, reason: name, diff: `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
    };
    const before = await home();
    const cards = before.needsYou.items.map(({ title, options, recommended, why }) => ({ title, options, recommended, why }));
    const cardsCheck = check('closed-choice cards', cards, [
      { title: 'Storage', options: [{ id: 'a', label: 'SQLite' }, { id: 'b', label: 'Postgres' }], recommended: 'a', why: 'Simpler.' },
      { title: 'Region', options: [{ id: 'a', label: 'East' }, { id: 'b', label: 'West' }], recommended: 'a', why: 'Simpler.' },
      { title: 'Format', options: [{ id: 'a', label: 'HTML' }, { id: 'b', label: 'PDF' }], recommended: 'a', why: 'Simpler.' },
    ]);
    if (cardsCheck) return cardsCheck;
    const approvalCheck = check('operational approval excluded and counted', [before.needsYou.otherOpen, ledger.list({ status: 'open' }).map(row => row.title)], [1, ['Storage', 'Region', 'Format', 'Continue heal run?']]);
    if (approvalCheck) return approvalCheck;
    await decide(client, first.id, 'b');
    const after = await home();
    const choiceCheck = check('choice recorded and card removed', [ledger.list({ status: 'decided' }).map(row => [row.title, row.choice]), after.needsYou.items.map(row => row.title)], [[['Storage', 'b']], ['Region', 'Format']]);
    if (choiceCheck) return choiceCheck;
    return { ok: true };
  },
}];
