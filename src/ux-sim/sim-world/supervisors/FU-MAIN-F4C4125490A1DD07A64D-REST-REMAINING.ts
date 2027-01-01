import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { settleInterruptions } from '../../../kit/stage-ledger/rail-interruption.js';
import { liveRailIo } from '../../../kit/stage-ledger/rail-live.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { scene } from './rail-landing-scene-fixture.js';

type Raised = { key: string; owner: string; severity: string; detail: string };

const T = 5_256_000;
const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, T + m));

async function runLateInstall(universeRoot: string) {
  const s = scene(1, true, universeRoot);
  const raised: Raised[] = [];
  const set = await setOpsValue(
    { key: 'serve-upgrade-watch.yaml#drain_warn_sec', value: '1', by: 'DIRECTOR', why: 'the budget of this scene' },
    { stateRoot: s.dir },
  );
  if (!set.ok) throw new Error(set.error);
  mkdirSync(join(s.dir, 'land-graph'), { recursive: true });
  const train = (event: string, more: object = {}, when = at(2)) =>
    appendFileSync(
      join(s.dir, 'land-graph/train.jsonl'),
      JSON.stringify({ at: when.toISOString(), event, from: '1@old', to: '1@' + s.main().slice(0, 12), ...more }) + '\n',
    );
  let current = '1@old';
  s.info.installedAt = at(0).toISOString();
  s.land(T + 1);
  appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor: 'OP', why: 'install now' }, at(1));
  const rail = {
    installProbe: () => ({ running: { id: '1@old', versionDir: 'old' }, installed: () => ({ id: current, versionDir: current }) }),
    raiseIncident: (i: Raised) => { raised.push(i); },
  };
  const savedEnv = {
    FLEET_BATCH_WORK: process.env.FLEET_BATCH_WORK,
    ELANOUS_HARNESS_ENTRANCE: process.env.ELANOUS_HARNESS_ENTRANCE,
    ELANOUS_CAPSULE_PROD_DISPATCH: process.env.ELANOUS_CAPSULE_PROD_DISPATCH,
  };
  delete process.env.FLEET_BATCH_WORK;
  delete process.env.ELANOUS_HARNESS_ENTRANCE;
  delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
  try {
    await s.tick(T + 2, {
      rail: rail as never,
      onInstall: () => {
        current = '1@' + s.main().slice(0, 12);
        train('train.upgrade-drain');
        train('train.take', { rev: 'old' });
      },
    });
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const db = canaryLedger(s.dir);
  const canary = db.query('SELECT fact FROM installs WHERE installSha=?').get(s.main());
  db.close();
  const desired = JSON.parse(readFileSync(join(s.dir, 'seat/OP/rail/DESIRED.json'), 'utf8')).sha as string;
  return { s, raised, train, canary, desired };
}

async function settle(dir: string, minutes: number) {
  const { io } = liveRailIo({ stateRoot: dir });
  const said: Raised[] = [];
  await settleInterruptions({ ...io!, incident: ((i: Raised) => { said.push(i); }) as never }, at(2 + minutes));
  return said.filter(i => i.key.startsWith('land-worker-late:'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-F4C4125490A1DD07A64D-REST-REMAINING',
  title: 'Late land worker P1 escalation after 30m without duplicate answers and handoff clearing',
  async run(ctx) {
    // C1 + U1: never takes over -> P1 to TRAIN-MANAGER and DIRECTOR, no duplicate answers on re-settle
    const never = await runLateInstall(ctx.universeRoot);
    never.train('train.upgrade-handoff', { gapSec: 1, to: '1@another-build' }, at(3));
    const saidFirst = await settle(never.s.dir, 36);
    const owners = saidFirst.map(i => `${i.owner}:${i.severity}`);
    if (owners.length !== 2 || owners[0] !== 'TRAIN-MANAGER:P1' || owners[1] !== 'DIRECTOR:P1') {
      return simWorldFailure(`Expected TRAIN-MANAGER:P1 and DIRECTOR:P1, got ${JSON.stringify(owners)}`, 'C1 failed');
    }
    if (!saidFirst[0]!.detail.includes('아직 일을 넘겨받지 않았습니다')) {
      return simWorldFailure(`Unexpected P1 detail: ${saidFirst[0]!.detail}`, 'C1 failed');
    }
    const saidDuplicate = await settle(never.s.dir, 40);
    if (saidDuplicate.length !== 0) {
      return simWorldFailure(`Duplicate land-worker-late incidents emitted: ${saidDuplicate.length}`, 'C1 duplicate answers');
    }

    // E1: existing late-takeover behavior stays pinned (P2 during install, cleared once handoff arrives)
    const handedOff = await runLateInstall(ctx.universeRoot);
    const lateP2 = handedOff.raised.filter(i => i.key.startsWith('land-worker-late:'));
    if (handedOff.s.results.at(-1) !== 0 || handedOff.desired !== handedOff.s.main() || !handedOff.canary) {
      return simWorldFailure('Install/desired/canary did not stay intact on late worker', 'E1 failed');
    }
    if (lateP2.length !== 1 || lateP2[0]!.owner !== 'TRAIN-MANAGER' || lateP2[0]!.severity !== 'P2' || !lateP2[0]!.detail.includes('train.take')) {
      return simWorldFailure(`Unexpected P2 raised: ${JSON.stringify(lateP2)}`, 'E1 failed');
    }
    handedOff.train('train.upgrade-handoff', { gapSec: 1 }, at(7));
    const afterHandoff = await settle(handedOff.s.dir, 36);
    if (afterHandoff.length !== 0) {
      return simWorldFailure(`Expected no P1 after handoff, got ${afterHandoff.length}`, 'E1 failed');
    }

    ctx.recorder.event('late-land-worker.rest-remaining-verified', {
      p1Owners: owners,
      duplicateCount: saidDuplicate.length,
      afterHandoffCount: afterHandoff.length,
    });
    return { ok: true };
  },
}];
