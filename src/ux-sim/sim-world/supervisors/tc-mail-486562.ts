// Synthetic reproduction only: this does not identify the historical producer outage.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, observeFleet } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486562',
  title: 'Stale supply tick and synthetic recovery',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
    const snapshots = join(root, 'snapshots'), version = '0.4.27';
    mkdirSync(dir, {recursive:true});
    mkdirSync(home(root), {recursive:true});
    const now = Date.parse('2026-12-22T23:32:00.000Z');
    const clock = Date.now;
    Date.now = () => now;
    try {
      writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:'2026-12-22T22:41:00.000Z',version,placeable:0,run:'old'}));
      const input = {input:{vars:{stateRoot:root}},nodeInput:{operation:'measure'},outputs:{} as any};
      const line = {working:version,scheduled:[]};
      const stale = await rosterNode(input,line);
      if (stale.outcome !== 'fail' || stale.why !== 'No fresh working-board tick') return simWorldFailure('51-minute-old tick was not rejected');
      writeFileSync(join(dir,'candidates.json'),JSON.stringify({run:'recovered',at:new Date(now).toISOString(),boards:[version],capacity:{freeHosts:0},supply:{read:true,depth:{placeable:1,main:1,reserve:0,must:0,basics:1,features:0}}}));
      await observeFleet(root,dir,'recovered',new Date(now),1);
      const result = await rosterNode(input,line);
      if (result.outcome !== 'ok' || result.run !== 'recovered') return simWorldFailure('fresh working-board tick not measured');
      const tp = {now:'2026-12-22T23:32:00.000Z',targets:{landsPerH:20,greensPerH:10},landsLastHour:1,greensLastHour:1,land:null,hands:null,frozen:null,readyCells:1,awaitingPregate:null};
      if (!writeSituation(root,tp,snapshots)) return simWorldFailure('dashboard write failed');
      const saved = JSON.parse(readFileSync(join(snapshots,'situation.json'),'utf8'));
      if (saved.at !== '2026-12-22T23:32:00.000Z') return simWorldFailure('dashboard timestamp not refreshed');
      ctx.recorder.event('synthetic-stale-recovery',{stale:stale.why,run:result.run,at:saved.at});
      return {ok:true};
    } finally { Date.now = clock; }
  },
}];
