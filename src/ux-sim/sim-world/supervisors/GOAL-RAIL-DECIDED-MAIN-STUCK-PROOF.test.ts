import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRailProjection } from '../../../kit/stage-ledger/rail-live.js';
import { decisions } from '../../../loops/rail-landing.js';
import * as policy from '../../../loops/rail-landing-policy.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

test('C1 continuous ops arrivals reach a decision at the lag deadline', async () => {
  const s = scene();
  const p = landingPolicy();
  s.land(0);
  s.land(p.lag_card_min - 1);
  expect(await s.tick(p.lag_card_min - 1)).toBe(0);
  expect(await s.tick(p.lag_card_min)).toBe(1);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('C1 divergent local main does not hide the fetched operations head', async () => {
  const s = scene();
  s.land(0);
  const local = s.main();
  s.rewind(s.info.commit);
  s.land(1);
  const remote = s.main();
  s.rewind(local);
  expect(s.facts()).toMatchObject({ 'rail.mainSha': remote, 'rail.opsAhead': true, 'rail.installPending': true });
  await s.tick(1 + landingPolicy().debounce_min, { beforeFetch: () => s.rewind(remote) });
  expect(s.calls.map(c => c.sha)).toEqual([remote]);
}, 60000);

for (const choice of ['approve', 'timeout']) test('C1 risky install after council ' + choice, async () => {
  const s = scene();
  s.land(0, 'src/auth/access.ts');
  const p = landingPolicy();
  await s.tick(p.debounce_min);
  expect(s.calls).toEqual([]);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card).toBeDefined();
  if (choice === 'approve') s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: p.owner, delegation: 'simulation' });
  await s.tick(p.debounce_min + p.council.deadline_min);
  expect(s.decisions()).toEqual([choice === 'approve' ? 'council-approve' : 'council-timeout-default']);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

for (const fault of ['missing', 'unreadable', 'wrong base', 'malformed', 'landing policy', 'security policy', 'git diff']) test('C2 E2 dormant writer · ' + fault, async () => {
  const s = scene();
  s.land(0);
  const path = decisions(s.dir);
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  if (fault === 'unreadable') mkdirSync(path);
  if (fault === 'malformed') writeFileSync(path, '{');
  const pair = s.main() + '..' + s.main();
  if (fault === 'wrong base') writeFileSync(path, JSON.stringify({ pair, batch: pair, decision: 'auto' }));
  const measured = ['landing policy', 'security policy', 'git diff'].includes(fault);
  if (measured) {
    const range = s.info.commit + '..' + s.main();
    writeFileSync(path, JSON.stringify({ pair: range, batch: range, decision: 'auto' }));
  }
  const p = landingPolicy();
  const stub = fault.endsWith('policy') ? spyOn(policy, 'landingPolicy').mockImplementation(() => {
    if (fault === 'landing policy') throw new Error('Unreadable landing policy');
    return { ...p, risky: { ...p.risky, security4: 'missing-security-policy.yaml' } };
  }) : undefined;
  try {
    if (fault === 'git diff') {
      expect(runGitCommand(join(s.dir, 'repo.git'), ['config', 'diff.orderFile', 'missing-order-file']).status).toBe(0);
    }
    await s.tick(119, { regular: true });
    await s.tick(134, { regular: true });
  } finally { stub?.mockRestore(); }
  expect(s.results).toEqual([78, 78]);
  expect(s.calls).toEqual([]);
  expect(liveRailProjection({}, s.dir).lastByKind.rail).toMatchObject({
    outcome: 'refused', target: s.main(), detail: expect.stringContaining(measured ? 'LandingDecisionRefusal: unmeasured landing range' : 'LandingDecisionRefusal'),
  });
  const store = openMsgStore(defaultMsgStorePath(s.dir));
  try {
    const cards = store.list(landingPolicy().owner);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.kind).toBe('request');
    expect(cards[0]!.body).toContain(s.info.commit + '..' + s.main());
  } finally { store.close(); }
}, 60000);
