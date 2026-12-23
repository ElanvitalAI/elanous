import { expect, test } from 'bun:test';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

test('security approval without the files read cannot install, and a later valid answer can', async () => {
  const s = scene();
  s.land(0, 'src/auth/access.ts');
  await s.tick(60);
  const [first] = s.ledger.list({ status: 'open' });
  expect(first).toBeDefined();
  s.ledger.decide(first!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, '');
  await s.tick(61);
  expect(s.calls).toEqual([]);
  const [retry] = s.ledger.list({ status: 'open' });
  expect(retry?.id).not.toBe(first!.id);
  await s.tick(76);
  await s.tick(91);
  expect(s.calls).toEqual([]);
  s.ledger.decide(retry!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  await s.tick(92);
  expect(s.calls).toHaveLength(1);
}, 60000);
