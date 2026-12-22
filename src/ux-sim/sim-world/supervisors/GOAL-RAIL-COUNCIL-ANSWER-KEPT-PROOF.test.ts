import { expect, test } from 'bun:test';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const SECRET = 'src/secret/codex-cli-mirror.ts';
const p = landingPolicy(), due = p.spacing_min;

for (const answer of ['approve', 'timeout'] as const) test('main keeps moving while the council is asked · ' + answer + ' still installs the asked range', async () => {
  const s = scene();
  s.land(0, SECRET);
  await s.tick(due);
  const [card] = s.ledger.list({ status: 'open' });
  expect(s.ledger.show(card!.id).scqa.c).toContain(SECRET);
  const asked = s.main();
  s.land(due + 1);
  await s.tick(due + 2);
  s.land(due + 3, 'src/auth/access.ts');
  await s.tick(due + 4);
  expect(s.ledger.list({ status: 'open' }).map(c => c.id)).toEqual([card!.id]); // one question, not one per landing
  if (answer === 'approve') s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET);
  await s.tick(answer === 'approve' ? due + 5 : due + p.council.deadline_min);
  expect(s.decisions()).toEqual([answer === 'approve' ? 'council-approve' : 'council-timeout-default']);
  expect(s.calls.map(c => c.sha)).toEqual([asked]); // the tail nobody was asked about waits
}, 60000);

test('the question names the newest GREEN commit, and that commit is what gets installed', async () => {
  const s = scene(0, false);
  s.land(0, SECRET);
  const green = s.main();
  s.land(1, 'src/auth/access.ts');
  await s.tick(due + 1);
  expect(s.ledger.list({ status: 'open' })).toEqual([]); // nothing is GREEN yet: nothing could be installed
  mainCheck(s.dir, 'green', green);
  await s.tick(due + 3);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card!.title).toContain(green.slice(0, 12));
  expect(s.ledger.show(card!.id).scqa.c).not.toContain('src/auth/access.ts');
  mainCheck(s.dir, 'green', s.main());
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET);
  await s.tick(due + 5);
  expect(s.calls.map(c => c.sha)).toEqual([green]);
}, 60000);

test('a GREEN part without risk installs at once while the risky tail waits', async () => {
  const s = scene(0, false);
  s.land(0);
  const green = s.main();
  s.land(1, SECRET);
  mainCheck(s.dir, 'green', green);
  await s.tick(due + 1);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([green]);
  expect(s.ledger.list({ status: 'open' })).toEqual([]);
}, 60000);

test('after a reject the next landing gets its own question', async () => {
  const s = scene();
  s.land(0, SECRET);
  await s.tick(due);
  const [first] = s.ledger.list({ status: 'open' });
  s.land(due + 1);
  s.ledger.decide(first!.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'simulation' });
  await s.tick(due + 2);
  expect(s.decisions()).toEqual(['reject']);
  await s.tick(due + 4);
  const open = s.ledger.list({ status: 'open' });
  expect(open).toHaveLength(1);
  expect(open[0]!.id).not.toBe(first!.id);
  expect(s.calls).toEqual([]);
}, 60000);

// RAIL-COUNCIL-SEES-LOGIN-FILES: D-20261222-02 listed three security files; two more in the same range were found only by reading it by hand.
for (const file of ['src/agent-mission/codex-cli-home.ts', 'graphs/policies/security-review.yaml', 'src/acp/codex-auth.ts', 'src/nexus/api/outbound-tokens.ts'])
  test('a file that picks an account or decides who reviews asks the council · ' + file, async () => {
    const s = scene();
    s.land(0, file);
    await s.tick(due);
    const [card] = s.ledger.list({ status: 'open' });
    expect(s.ledger.show(card!.id).scqa.c).toContain(file);
    expect(s.calls).toEqual([]);
  }, 60000);

test('a design token is not a login token', async () => {
  const s = scene();
  s.land(0, 'src/design/css-root-tokens.ts');
  await s.tick(due);
  expect(s.decisions()).toEqual(['auto']);
}, 60000);
