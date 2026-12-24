import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { decisions, receipts } from '../../../loops/rail-landing.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

function setup(state: string, verified = true) {
  const s = scene(1, verified);
  s.info.installedAt = '2026-12-19T00:00:00Z';
  const dir = join(s.dir, 'cos/council');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'minutes.jsonl'), JSON.stringify({ table: [{ id: 'claim', state, red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }] }) + '\n');
  if (!verified) { s.land(9); mainCheck(s.dir, 'green', s.main()); }
  s.land(10, 'src/loops/trigger-registry.ts');
  return s;
}
test('red claim KPI tracks a batched DSP fix, update-all failure stays separate', async () => {
  const s = setup('red');
  expect(await s.tick(30, { updateFail: true })).toBe(1);
  expect(JSON.parse(readFileSync(decisions(s.dir), 'utf8'))).toMatchObject({ decision: 'auto', reason: 'leverage', urgent: s.main() });
  expect(s.events()[0].why).toBe('leverage ' + s.main());
  expect(s.calls.map(c => c.sha)).toEqual([s.main(), s.main()]);
  expect(s.steps()).toContainEqual(expect.objectContaining({ nodeId: 'update-all', outcome: 'fail' }));
  expect(s.steps().at(-1).nodeId).toBe('unlock-ok');
  s.info.commit = s.main();
  expect(await s.tick(31)).toBe(1);
  expect(s.incidents()).toHaveLength(0);
}, 60000);

test('green claim KPI keeps spacing from the last install', async () => {
  const s = setup('green');
  expect(await s.tick(59)).toBe(0);
  expect(await s.tick(60)).toBe(1);
}, 60000);

test('HQ missing at SLO raises once, retries the graph once and hands off the failed node', async () => {
  const s = setup('red');
  expect(await s.tick(30, { unknown: true })).toBe(1);
  expect(await s.tick(49, { unknown: true })).toBe(1);
  expect(s.incidents()).toHaveLength(0);
  expect(await s.tick(50, { fetchFail: true })).toBe(2);
  expect(s.incidents()[0]?.owner).toBe('RELEASE-ROCKET');
  expect(s.incidents()[0]?.meta.detail).toContain('blocking node install');
  expect(await s.tick(51)).toBe(2);
  expect(s.incidents().find(i => i.owner === 'OP')?.meta.detail).toContain('blocking node fetch');
  expect(await s.tick(65)).toBe(2);
  expect(s.results).toEqual([2]);
  expect(s.steps().filter(r => r.nodeId === 'fetch' && r.outcome === 'fail')).toHaveLength(1);
  const rows = readFileSync(receipts(s.dir), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(rows.filter(r => r.recovery === 'handoff')).toEqual([expect.objectContaining({ owner: 'OP', node: 'fetch' })]);
}, 60000);

test('a bulk hold waits for the batch, then asks for a card (RAIL-WAITS-FOR-GREEN-CANARY)', async () => {
  const s = scene();
  const db = canaryLedger(s.dir);
  try {
    db.query("INSERT INTO installs VALUES (?, ?, 'fleet-bulk-hold', 'probe', 1)").run(s.info.commit, new Date(0).toISOString());
  } finally { db.close(); }
  s.land(10, 'src/kit/pr-steward/fleet-canary.ts');
  expect(await s.tick(10)).toBe(0);
  expect(await s.tick(70)).toBe(0);
  expect(s.calls).toEqual([]);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
}, 60000);

// 12-25 00:36: the install before had ended short of the urgent commit, and the approved next install was dropped as already asked for.
test('an install that ended before the urgent commit does not swallow the next one (SAME-LEVERAGE-NEXT-INSTALL)', async () => {
  const s = setup('red', false), base = s.info.commit, urgent = s.main();
  expect(await s.tick(30)).toBe(1);
  const first = s.calls[0]!.sha;
  expect(first).not.toBe(urgent);
  Object.assign(s.info, { commit: first, installedAt: new Date(Date.UTC(2026, 11, 19, 0, 30)).toISOString() });
  mainCheck(s.dir, 'green', urgent);
  for (const m of [62, 64]) await s.tick(m);
  expect(s.calls.at(-1)!.sha).toBe(urgent);
  // one ask for each installed build, however often the condition is looked at
  expect(s.events().map(e => e.id.split('-from-')[1].slice(0, 12))).toEqual([base.slice(0, 12), first.slice(0, 12)]);
}, 60000);
