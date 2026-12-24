// LATE-LAND-WORKER, 12-24 11:43: every server had the build, the old land worker left 35 s after the rail's budget, and the rail called the
// install failed: the wanted build went back to the old one and no canary ran. The real triggers, rail graph, `rail run` and ledgers.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { liveRailIo } from '../../../kit/stage-ledger/rail-live.js';
import { settleInterruptions } from '../../../kit/stage-ledger/rail-interruption.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

type Raised = { key: string; owner: string; severity: string; detail: string };
async function lateInstall() {
  const s = scene(1), raised: Raised[] = [];
  const set = await setOpsValue({ key: 'serve-upgrade-watch.yaml#drain_warn_sec', value: '1', by: 'DIRECTOR', why: 'the budget of this scene' }, { stateRoot: s.dir });
  if (!set.ok) throw new Error(set.error);
  mkdirSync(join(s.dir, 'land-graph'), { recursive: true });
  const train = (event: string, more: object = {}, at = new Date()) =>
    appendFileSync(join(s.dir, 'land-graph/train.jsonl'), JSON.stringify({ at: at.toISOString(), event, from: '1@old', to: '1@' + s.main().slice(0, 12), ...more }) + '\n');
  let current = '1@old';
  // An ask is what starts an install here. Scene minutes lie years later than the real clock of the rail rows.
  const T = 5_256_000, at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, T + m));
  s.info.installedAt = at(0).toISOString();
  s.land(T + 1);
  appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor: 'OP', why: 'install now' }, at(1));
  const rail = { installProbe: () => ({ running: { id: '1@old', versionDir: 'old' }, installed: () => ({ id: current, versionDir: current }) }),
    raiseIncident: (i: Raised) => { raised.push(i); } };
  await s.tick(T + 2, { rail: rail as never, onInstall: () => { current = '1@' + s.main().slice(0, 12); train('train.upgrade-drain'); train('train.take', { rev: 'old' }); } });
  const db = canaryLedger(s.dir);
  const canary = db.query('SELECT fact FROM installs WHERE installSha=?').get(s.main());
  db.close();
  const desired = JSON.parse(readFileSync(join(s.dir, 'seat/OP/rail/DESIRED.json'), 'utf8')).sha as string;
  return { s, raised, train, canary, desired };
}
const settle = async (dir: string, minutes: number) => {
  const { io } = liveRailIo({ stateRoot: dir }), said: Raised[] = [];
  await settleInterruptions({ ...io!, incident: ((i: Raised) => { said.push(i); }) as never }, new Date(Date.now() + minutes * 60_000));
  return said.filter(i => i.key.startsWith('land-worker-late:'));
};

test('the land worker changes too late: the install stands, its canary runs, the new build stays the wanted one, and the wait is said with the last work of the old worker', async () => {
  const { s, raised, canary, desired, train } = await lateInstall();
  expect(s.results.at(-1)).toBe(0);
  expect(desired).toBe(s.main());
  expect(canary).toBeTruthy();
  expect(raised.filter(i => i.key.startsWith('land-worker-late:'))).toMatchObject([{ owner: 'TRAIN-MANAGER', severity: 'P2', detail: expect.stringContaining('train.take') }]);
  train('train.upgrade-handoff', { gapSec: 1 }, new Date(Date.now() + 5 * 60_000));
  expect(await settle(s.dir, 36)).toEqual([]);           // it came: nothing more to say
}, 60_000);

test('the new land worker never takes over: half an hour later its owner and DIRECTOR are told, P1', async () => {
  const { s, train } = await lateInstall();
  train('train.upgrade-handoff', { gapSec: 1, to: '1@another-build' }, new Date(Date.now() + 60_000)); // the change of an earlier install is not this one
  const said = await settle(s.dir, 36);
  expect(said.map(i => [i.owner, i.severity])).toEqual([['TRAIN-MANAGER', 'P1'], ['DIRECTOR', 'P1']]);
  expect(said[0]!.detail).toContain('아직 일을 넘겨받지 않았습니다');
}, 60_000);
