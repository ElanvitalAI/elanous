import { expect, test } from 'bun:test';
import { pullRailForLanding } from '../../../cli/rail-ledger-cli.js';
import { createUpgradeWatch, loadServeUpgradePolicy } from '../../../kit/serve-upgrade-watch/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { saveIncident } from '../../../land-graph/train/main-red-state.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
type Scene = ReturnType<typeof scene>;
async function halfHour() {
  const s = scene();
  expect((await setOpsValue({ key: 'rail-on-landing.yaml#spacing_min', value: 30, by: 'GUARDIAN', why: 'half-hour override' }, { stateRoot: s.dir })).ok).toBeTrue();
  return s;
}
async function merged(s: Scene, m: number, mark = 'P0') {
  return pullRailForLanding(m, {
    baseRefName: 'main', mergedAt: at(m).toISOString(), mergeCommit: { oid: s.main() },
    labels: [{ name: mark }],
  }, s.dir, { stateRoot: s.dir, emit(args) {
    const fields = Object.fromEntries(args.slice(5, -1).map(arg => arg.split(/=(.*)/).slice(0, 2)));
    appendTriggerEvent(triggerEventLedgerPath(s.dir), args[3]!, fields, at(m));
    return true;
  } });
}

test('six landings in twenty minutes cause one install of newest main and one upgrade', async () => {
  const s = await halfHour();
  s.info.installedAt = at(0).toISOString();
  const policy = loadServeUpgradePolicy();
  const events: unknown[] = [];
  let now = +at(0);
  const running = { id: s.info.commit, versionDir: s.info.commit };
  const watch = createUpgradeWatch({ service: 'land-train-serve', eventPrefix: 'train', policy,
    now: () => now, ledger: row => events.push(row.event), probe: { running, installed: () => {
      const id = s.calls.at(-1)?.sha;
      return id ? { id, versionDir: id, swappedAt: +at(30) } : running;
    } } });
  for (const m of [1, 4, 8, 12, 16, 20]) {
    s.land(m, 'src/product.ts');
    expect(await merged(s, m)).toBeFalse();
    await s.tick(m);
    now = +at(m);
    expect(watch.pending()).toBeNull();
  }
  await s.tick(29);
  expect(s.steps()).toEqual([]);
  await s.tick(30);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
  expect(s.steps().filter(r => r.nodeId === 'update-all' && r.outcome === 'ok')).toHaveLength(1);
  now = +at(30) + policy.settleSec * 1000;
  expect(watch.pending()?.to).toBe(s.main());
  expect(events).toEqual(['train.upgrade-drain']);
  Object.assign(s.info, { commit: s.main(), installedAt: at(30).toISOString() });
  s.land(31);
  await s.tick(59);
  expect(s.calls).toHaveLength(1);
  await s.tick(60);
  expect(s.calls).toHaveLength(2);
}, 60000);

for (const mark of ['main-RED', 'CEO-urgent']) test(mark + ' installs inside the previous rail cooldown', async () => {
  const s = await halfHour();
  s.land(0);
  await s.tick(30);
  Object.assign(s.info, { commit: s.main(), installedAt: at(30).toISOString() });
  const red = s.main();
  s.land(32);
  if (mark === 'main-RED') saveIncident(s.dir, { status: 'red', head: red, failingChecks: ['ratchet'], fixPr: 32 });
  expect(await merged(s, 32, mark)).toBeTrue();
  await s.tick(32);
  expect(s.calls.map(c => c.sha)).toEqual([s.info.commit, s.main()]);
}, 60000);

test('the ledger controls the next batch without a restart', async () => {
  const s = await halfHour();
  s.land(0);
  await s.tick(1);
  const written = await setOpsValue({ key: 'rail-on-landing.yaml#spacing_min', value: '17', by: 'GUARDIAN', why: 'batch scene' }, { stateRoot: s.dir });
  expect(written.ok).toBeTrue();
  await s.tick(16);
  expect(s.calls).toHaveLength(0);
  await s.tick(17);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('a safe landing between dispatch and fetch joins this batch', async () => {
  const s = await halfHour();
  s.land(0);
  await s.tick(30, { beforeFetch: () => s.land(30) });
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('a rail event alone cannot grant urgency', async () => {
  const s = await halfHour();
  s.land(1);
  appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', {
    actor: 'pr.land', why: 'CEO urgent', urgent_sha: s.main(),
  }, at(1));
  await s.tick(1);
  expect(s.results).toEqual([78]);
  expect(s.calls).toEqual([]);
}, 60000);
