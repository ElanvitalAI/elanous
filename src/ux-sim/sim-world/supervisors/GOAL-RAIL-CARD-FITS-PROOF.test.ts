// 12-22 15:07: a range with ten risky files made a card line of 364 characters. The ledger takes 240, so every tick died and no install could be asked for.
import { expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { fitsScqa } from '../../../decisions/decision-ledger.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const p = landingPolicy(), due = p.spacing_min;
const mails = (dir: string, prefix: string) => {
  const store = openMsgStore(defaultMsgStorePath(dir));
  try { return store.listByRecipient(p.handoff).filter(m => m.body.startsWith(prefix)); } finally { store.close(); }
};

for (const count of [1, 10, 50]) test(`${count} risky files still get one card, a full file list and an install`, async () => {
  const s = scene();
  const files = Array.from({ length: count }, (_, i) => `src/secret/some-longer-folder/credential-mirror-${i}.ts`);
  files.forEach((f, i) => s.land(i / count, f));
  await s.tick(due + 1);
  const [open] = s.ledger.list({ status: 'open' });
  const card = s.ledger.show(open!.id);
  expect(fitsScqa(card.scqa.c)).toBeTrue();
  expect(card.scqa.c).toContain(files[0]!);
  const asked = mails(s.dir, '🚨 Council ');
  expect(asked).toHaveLength(1);
  for (const f of files) {
    expect(card.pendingQuestion).toContain(f);
    expect(asked[0]!.body).toContain(f);
  }
  s.ledger.decide(card.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + files.join(', '));
  await s.tick(due + 3);
  expect(s.decisions()).toEqual(['council-approve']);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('a card that fails twice is told to OP once, and the next good tick asks', async () => {
  const s = scene();
  s.land(0, 'src/secret/a.ts');
  mkdirSync(s.ledger.path, { recursive: true }); // the decision ledger cannot be read or written
  await s.tick(due + 1);
  expect(mails(s.dir, '🚨 The install question')).toEqual([]);
  await s.tick(due + 3);
  await s.tick(due + 5);
  const told = mails(s.dir, '🚨 The install question');
  expect(told).toHaveLength(1);
  expect(told[0]!.body).toContain('could not be written twice');
  rmSync(s.ledger.path, { recursive: true });
  s.land(due + 29, 'src/secret/a.ts');
  await s.tick(due + 30);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
}, 60000);
