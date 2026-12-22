// 12-22 15:29: install card D-20261222-03 went to the CEO's phone as a button, because a decision without a tier is read as first class.
import { expect, test } from 'bun:test';
import { decisionSurfaces } from '../../../work-canvas/hitl.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

test('an install question goes to the council seats and not to the CEO', async () => {
  const s = scene(), p = landingPolicy();
  s.land(0, 'src/secret/a.ts');
  await s.tick(p.spacing_min + 1);
  const [card] = s.ledger.list({ status: 'open' });
  expect(decisionSurfaces(s.ledger.show(card!.id))).toMatchObject({ telegram: false, push: false });
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try { expect(store.listByRecipient(p.handoff).some(m => m.body.includes(card!.id))).toBeTrue(); } finally { store.close(); }
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/secret/a.ts');
  await s.tick(p.spacing_min + 3);
  expect(s.decisions()).toEqual(['council-approve']);
}, 60000);
