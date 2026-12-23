import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { veto } from '../../../loops/rail-council.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const A = 'src/secret/codex-cli-mirror.ts', B = 'src/auth/access.ts';
const p = landingPolicy(), due = p.spacing_min, deadline = due + p.council.deadline_min;
const as = (agent: string) => ({ kind: 'auto' as const, agent, delegation: 'simulation' });
async function asked() {
  const s = scene();
  s.land(0, A); s.land(1, B);
  await s.tick(due);
  return { s, card: s.ledger.list({ status: 'open' })[0]!.id, target: s.main() };
}

test('one seat that names every security file installs', async () => {
  const { s, card, target } = await asked();
  s.ledger.decide(card, 'a', as('TC'), `read ${A} and ${B}`);
  await s.tick(due + 1);
  expect(s.decisions().filter(Boolean)).toEqual(['council-approve']);
  expect(s.calls.map(c => c.sha)).toEqual([target]);
}, 60000);

for (const [name, seat, note] of [['a file is missing', 'TC', `read ${A}`], ['not a council seat', 'HAND-7', `read ${A} and ${B}`]] as const)
  test('an approval of a security range is not counted, and silence after it installs nothing · ' + name, async () => {
    const { s, card, target } = await asked();
    s.ledger.decide(card, 'a', as(seat), note);
    await s.tick(due + 1);
    expect(s.decisions()).toEqual([]);
    expect(s.calls).toEqual([]);
    await s.tick(deadline);
    expect(s.decisions().filter(Boolean)).toEqual([]);
    expect(s.calls).toEqual([]);
    const next = s.ledger.list({ status: 'open' })[0]!; // the question is asked again, and an answer that counts installs
    expect(next.id).not.toBe(card);
    s.ledger.decide(next.id, 'a', as('TC'), `read ${A} and ${B}`);
    await s.tick(deadline + 1);
    expect(s.decisions().filter(Boolean)).toEqual(['council-approve']);
    expect(s.calls.map(c => c.sha)).toEqual([target]);
  }, 60000);

test('a veto stops an open question and an approved one that has not written to a host', async () => {
  const open = await asked();
  expect(veto(open.s.dir, open.s.ledger, { card: open.card, seat: 'GUARDIAN', why: 'key path unread' }).outcome).toBe('stopped');
  await open.s.tick(deadline);
  expect(open.s.calls).toEqual([]);

  const { s, card, target } = await asked();
  s.ledger.decide(card, 'a', as('OP'), `${A} ${B}`);
  // The veto arrives after the answer was recorded, while the rail fetches main.
  await s.tick(due + 1, { beforeFetch: () => { expect(veto(s.dir, s.ledger, { card, seat: 'TC', why: 'wrong key order' }).outcome).toBe('stopped'); } });
  expect(s.calls).toEqual([]);
  // A rail started by hand with that commit is stopped too, right before the first host.
  const railDir = join(s.dir, 'rail'), errs: string[] = [], written: string[] = [];
  const facts = resolveFacts({ policy: null, actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }] });
  const byHand = () => railLedgerRun([], { stateRoot: s.dir, host: 'hq', env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'by hand' }, out: () => {}, err: l => errs.push(l),
    railAllowed: () => true, readWorldFacts: () => facts, installHost: async c => { written.push(c.sha); return { ok: true, installedSha: c.sha }; } }, { worldHosts: true, railDir, pin: target });
  expect(await byHand()).toBe(78);
  expect(errs.join()).toContain('vetoed by the council: TC: wrong key order');
  expect(written).toEqual([]);
}, 60000);

test('a veto after the first host was written is kept and asks for a rollback review', async () => {
  const { s, card, target } = await asked();
  s.ledger.decide(card, 'a', as('OP'), `${A} ${B}`);
  await s.tick(due + 1);
  expect(s.calls.map(c => c.sha)).toEqual([target]);
  const late = veto(s.dir, s.ledger, { card, seat: 'TC', why: 'login loop on aws9' });
  if (late.outcome !== 'too-late') throw Error(late.outcome);
  expect(s.ledger.show(late.review)).toMatchObject({ status: 'open', title: 'Review rolling back ' + target.slice(0, 12) });
  expect(s.ledger.show(late.review).scqa.c).toContain('TC: login loop on aws9');
  expect(() => veto(s.dir, s.ledger, { card, seat: 'HAND-7', why: 'x' })).toThrow('not a council seat');
}, 60000);
