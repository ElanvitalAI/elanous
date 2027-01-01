import { scene } from './rail-landing-scene-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-TAKEN-BACK-SECURITY-CHANGE-STILL-HAS-ITS-CARD',
  title: 'A reverted security change still needs an answer',
  async run(ctx) {
    const s = scene(0, true, ctx.universeRoot);
    s.land(0);
    const safe = s.main();
    s.land(1, 'src/auth/access.ts');
    const change = s.main();
    s.revert();
    const reverted = s.main();
    await s.tick(60);
    const [card] = s.ledger.list({ status: 'open' });
    if (!card) return simWorldFailure('missing security card');
    const contents = JSON.stringify(card);
    if (!contents.includes(change.slice(0, 12)) || !contents.includes(reverted.slice(0, 12)))
      return simWorldFailure('security card does not name both commits', contents);
    await s.tick(76);
    const after = s.ledger.show(card.id);
    if (after.status !== 'open') return simWorldFailure('security card was approved by its deadline', JSON.stringify(after));
    if (!s.events().some(event => JSON.stringify(event).includes(safe.slice(0, 12))))
      return simWorldFailure('safe prefix was not sent', JSON.stringify(s.events()));
    if (s.events().some(event => JSON.stringify(event).includes(change.slice(0, 12))))
      return simWorldFailure('unanswered security change was sent', JSON.stringify(s.events()));
    ctx.recorder.event('security.revert.proved', { safe, change, reverted, card: card.id });
    return { ok: true };
  },
}];
