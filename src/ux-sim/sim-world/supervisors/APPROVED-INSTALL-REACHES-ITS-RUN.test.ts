import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { loadRailPolicy, openRequest, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { approvedRunStarted, askedRange, inspectLanding } from '../../../loops/rail-landing.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
const secret = 'src/exec-requests/store.ts';
const ask = (s: ReturnType<typeof scene>, m: number, sha: string) => appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor: 'OP', why: 'install', expected_sha: sha }, at(m));
const rows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));

async function approved(hold = false) {
  const s = scene(); s.land(1, secret); const sha = s.main();
  if (hold) {
    const r = await setOpsValue({ key: 'rail-on-landing.yaml#no_start', value: `${at(0).toISOString()}/${at(10).toISOString()}`, by: 'OP', why: 'simulated hold' }, { stateRoot: s.dir, now: at(0) });
    expect(r.ok).toBe(true);
  }
  ask(s, 2, sha); await s.tick(2);
  const card = s.ledger.list({ status: 'open' })[0];
  expect(card).toBeDefined();
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  await s.tick(3);
  expect(s.events().filter(e => e.actor !== 'OP')).toHaveLength(1);
  return { s, sha };
}

test('approved ask in a hold survives a later unrelated fire', async () => {
  const { s, sha } = await approved(true);
  expect(s.calls).toEqual([]);
  expect(s.events()).toHaveLength(2);
  mkdirSync(join(s.dir, 'stage-ledger'), { recursive: true });
  appendFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), JSON.stringify({ stage: 'rail', id: 'other', phase: 'request', at: at(4).toISOString(), actor: 'OP', reason: 'other', path: 'rail', subject: 'hq', meta: { kind: 'rail', host: 'hq', door: 'test', target: s.info.commit } }) + '\n');
  const db = openTriggerRegistry(s.dir);
  try { db.query("UPDATE graph_trigger_conditions SET last_fire_at = ? WHERE graph_id = 'rail'").run(at(4).toISOString()); }
  finally { db.close(); }
  await s.tick(10);
  expect(s.calls.map(c => c.sha)).toEqual([sha]);
  expect(s.results).toHaveLength(1);
}, 60_000);

test('a named ask without a decision does not start the rail', async () => {
  const s = scene(); s.land(1, secret); ask(s, 2, s.main());
  await s.tick(2, { regular: true });
  expect(s.fires()).toHaveLength(0);
  expect(s.results).toEqual([]);
  expect(s.calls).toEqual([]);
  expect(s.incidents()).toEqual([]);
}, 60_000);

test('an approval is resent once if its install has not started', async () => {
  const { s, sha } = await approved(true);
  const due = 3 + landingPolicy(s.dir).install_slo_min;
  // Keep the rail held while the landing trigger checks delivery.
  const r = await setOpsValue({ key: 'rail-on-landing.yaml#no_start', value: `${at(0).toISOString()}/${at(due + 5).toISOString()}`, by: 'OP', why: 'simulated hold' }, { stateRoot: s.dir, now: at(4) });
  expect(r.ok).toBe(true);
  await s.tick(due); await s.tick(due + 1);
  expect(s.events().filter(e => e.actor !== 'OP')).toHaveLength(2);
  await s.tick(due + 5); await s.tick(due + 6);
  expect(s.calls.map(c => c.sha)).toEqual([sha]);
}, 60_000);

test('a started matching install prevents an approval resend', async () => {
  const { s, sha } = await approved(true);
  const due = 3 + landingPolicy(s.dir).install_slo_min;
  mkdirSync(join(s.dir, 'stage-ledger'), { recursive: true });
  appendFileSync(join(s.dir, 'stage-ledger/rail.jsonl'), JSON.stringify({ stage: 'rail', id: 'started', phase: 'request', at: at(4).toISOString(), actor: 'OP', reason: 'install', path: 'rail', subject: 'hq', meta: { kind: 'rail', host: 'hq', door: 'test', target: sha } }) + '\n');
  await s.tick(due);
  expect(s.events().filter(e => e.actor !== 'OP')).toHaveLength(1);
  expect(s.calls).toEqual([]);
}, 60_000);

test('an open one-host install does not answer the approved whole install', async () => {
  const { s, sha } = await approved(true);
  const policy = loadRailPolicy().policy!;
  const request = openRequest({ stateRoot: s.dir, policy, host: 'hq' },
    { kind: 'rail', door: 'rail run', target: sha, namedHosts: true, actor: { actor: 'OP', basis: 'test' } }, at(4));
  expect(request.ok).toBe(true);
  expect(projectRail(readRailRows(s.dir)).entries.find(e => e.id === request.id)).toMatchObject({ outcome: 'open', namedHosts: true });
  expect(approvedRunStarted(s.dir, sha, +at(3))).toBe(false);
  await s.tick(10);
  expect(s.calls.map(c => c.sha)).toEqual([sha]);
}, 60_000);

test('a superseded approval releases the old range even when the same file changed', async () => {
  const { s, sha } = await approved(true);
  s.land(4, secret);
  const landing = inspectLanding(join(s.dir, 'repo.git'), s.info.commit, s.main());
  writeFileSync(triggerEventLedgerPath(s.dir), '');
  expect(askedRange(s.dir, landing).pair).toBe(s.info.commit + '..' + sha);
  appendFileSync(join(s.dir, 'loops/rail-on-landing.jsonl'), JSON.stringify({ at: at(5).toISOString(), pair: s.info.commit + '..' + sha, batch: s.info.commit + '..' + sha, decision: 'superseded' }) + '\n');
  expect(askedRange(s.dir, landing).pair).toBe(landing.pair);
}, 60_000);

test('a newer requested commit closes the older approval with a reason', async () => {
  const { s, sha } = await approved(true);
  s.land(4, secret); const newer = s.main(); ask(s, 5, newer);
  await s.tick(5);
  const card = s.ledger.list({ status: 'open' })[0];
  expect(card).toBeDefined();
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'read' }, 'read ' + secret);
  await s.tick(6);
  const decisions = rows(join(s.dir, 'loops/rail-on-landing.jsonl'));
  expect(decisions.some(r => r.pair.endsWith(sha) && r.decision === 'superseded' && r.reason.includes(newer))).toBe(true);
  expect(s.calls).toEqual([]);
}, 60_000);
