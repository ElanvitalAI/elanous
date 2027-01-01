// Synthetic failure: the historical reason is not known from its KPI.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-AE9596D3-5984-1-PROOF',
  title: 'Supply refill reports why no rows were added',
  async run(ctx) {
    const root = ctx.universeRoot, version = '9.9.23';
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root),'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'sim',placeable:0,main:0,kpi:'SUPPLY placeable_roster_depth=0/40'}));
    const line = {working:version,scheduled:[]};
    const rows = [{cell:{id:'BAD',title:'Bad contract',contract:{contract:'wrong'}},source:'fixture'}];
    const outputs:any = {measure:{version,run:'sim',need:40},collect:{rows,errors:['synthetic collection failure']},author:{rows,error:'synthetic author timeout'},lint:{rows:[],unfilled:[]}};
    const step = (operation:string) => rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation},outputs},line);
    outputs.lint = await step('lint');
    const result = await step('add');
    if (result.outcome !== 'fail') return simWorldFailure('zero progress must fail', JSON.stringify(result));
    if (!result.why?.includes('1 candidate(s) rejected by lint')) return simWorldFailure('rejected candidates not explained', String(result.why));
    if (!result.why.includes('BAD: Expected contract: goal-contract@1')) return simWorldFailure('contract validation reason missing', result.why);
    if (!result.why.includes('synthetic collection failure') || !result.why.includes('synthetic author timeout')) return simWorldFailure('collection or author error missing', result.why);
    if (!result.why.includes('SUPPLY placeable_roster_depth=0/40')) return simWorldFailure('KPI context missing', result.why);
    outputs.collect = {rows:[],errors:[]}; outputs.author = {rows:[]}; outputs.lint = {rows:[],unfilled:[]};
    const empty = await step('add');
    if (empty.outcome !== 'fail' || !empty.why?.includes('No eligible candidates collected')) return simWorldFailure('empty collection not explained', String(empty.why));
    ctx.recorder.event('supply-refill-failure-reasons', {rejected:result.why,empty:empty.why});
    return {ok:true};
  },
}];