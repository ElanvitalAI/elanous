import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { observationPath, observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { installLag } from '../../../kit/pipeline-check/install-lag.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

test('TC measures the oldest pending main landing, requests rail.now and clears on install', async () => {
  const map = loadLiaisonMap()!;
  expect(map.rnr.domains.get('rail-install')).toMatchObject({ A: ['RELEASE-ROCKET'], R: ['GUARDIAN'] });
  expect(map.kpiTree.stages.find(s => s.stage === 'rail-install')).toMatchObject({
    owner: 'RELEASE-ROCKET', kpi: 'ops_install_lag_min', measure: 'opsInstallLagMin',
  });
  expect(map.actors.get('RELEASE-ROCKET')?.up).toBe('TC');

  const s = scene();
  mkdirSync(join(s.dir, 'loop-logs'), { mode: 0o700 });
  const repo = join(s.dir, 'repo.git');
  const agentId = 'tc-super-agent';
  const io = { stateRoot: s.dir, policy: loadIncidentPolicy().policy! };
  const tick = async (minute: number, limit?: number) => {
    await observeCoordinatorOrgan({ stateRoot: s.dir, agentId, now: new Date(Date.UTC(2026, 11, 19, 0, minute)),
      railProbe: { repo, installed: s.info.commit, io, limit } });
    return JSON.parse(readFileSync(observationPath(s.dir, agentId), 'utf8'));
  };
  s.land(0); s.land(20);
  const atLimit = await tick(25, 25);
  expect(atLimit.kpi.opsInstallLagMin).toBe(25);
  expect(atLimit.breaches).toEqual([]);
  expect(s.incidents()).toEqual([]);
  expect(readActs(actsPath(s.dir, 'tc'))).toEqual([]);
  expect(s.events()).toEqual([]);
  expect(await tick(30, 25)).toMatchObject({ organ: 'tc', outcome: 'breach', kpi: { opsInstallLagMin: 30 },
    breaches: expect.arrayContaining(['ops_install_lag_min 30 > 25']) });
  expect(s.incidents().map(i => i.owner)).toEqual(['RELEASE-ROCKET']);
  expect(readActs(actsPath(s.dir, 'tc'))).toMatchObject([{ door: 'rail-now', organ: 'tc', ok: true }]);
  expect((await tick(31, 25)).breaches).toContain('ops_install_lag_min 31 > 25');
  // The shipped limit also drives the organ without any fixture override.
  expect((await tick(61)).breaches).toContain('ops_install_lag_min 61 > 60');
  s.info.commit = s.main();
  const green = await tick(62);
  expect(green.kpi.opsInstallLagMin).toBe(0);
  expect(green.breaches).toEqual([]);
  expect(s.incidents()[0]?.state).toBe('resolved');
  expect(s.events()).toMatchObject([{ topic: 'rail.now', actor: 'TC', why: 'ops_install_lag_min over 25' }]);
  expect(installLag(Date.UTC(2026, 11, 19), repo, 'bad')).toBeNull();
}, 30000);
