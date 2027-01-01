// The historical KPI does not reveal which source failed. This world supplies an empty backlog and checks the diagnostic repair, not actual recovery.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { home, json, observeFleet } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KPI = 'SUPPLY placeable_roster_depth=0/40 roster_total=6431/250 MUST=0/50 main=5614/150 reserve=817/100 basics:features=2759:3672 target=2:1 time_below_floor_min=121/0';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AE9596D3B3970544CB49-5984-PROOF',
  title: 'Supply refill exposes the reason for a zero-progress failure',
  async run(ctx) {
    const root = ctx.universeRoot, version = '9.9.23';
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, {recursive:true});
      writeFileSync(join(dir, 'ledger.json'), '{"goals":{},"batches":{},"pregates":{}}');
      const now = Date.now();
      // Consecutive real fleet observations keep the low watermark fresh for 121 minutes.
      for (const min of [0,20,40,60,80,100,120,121]) {
        const at = new Date(now - (121-min)*60000), run = `report-${min}`;
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({run,at:at.toISOString(),boards:[version],capacity:{freeHosts:0},
          supply:{read:true,depth:{placeable:0,main:5614,reserve:817,must:0,basics:2759,features:3672}}}));
        await observeFleet(root,dir,run,at,0);
      }
      const tick = json(join(home(root),'tick.json'));
      if (tick?.kpi !== KPI) return simWorldFailure(`Expected recorded KPI; got ${tick?.kpi}`);
      const db = openTriggerRegistry(root);
      let fires: unknown;
      try { fires = db.query("SELECT stage FROM graph_trigger_fires WHERE graph_id='supply-refill'").all(); } finally { db.close(); }
      if (!Array.isArray(fires) || !fires.some((row: {stage?:string}) => row.stage === 'live')) return simWorldFailure(`No live refill trigger: ${JSON.stringify(fires)}`);
      const seen: string[] = [];
      let addWhy = '', addOutcome = '';
      const state = await runGraph(join(process.cwd(),'graphs/triggers/supply-refill.yaml'), {input:{vars:{stateRoot:root}},quiet:true,deps:{root,
        runBash:async (command,opts) => {
          if (!command.includes('supply-refill/roster.ts')) throw new Error(`Unexpected recipe ${command}`);
          const input = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!,'utf8'));
          seen.push(input.nodeInput.operation);
          const result = await rosterNode(input,{working:version,scheduled:[]});
          if (input.nodeInput.operation === 'add') { addWhy = String(result.why); addOutcome = result.outcome; }
          return {stdout:JSON.stringify(result),stderr:'',exitCode:0};
        }}});
      ctx.recorder.event('supply-refill', {kpi:tick.kpi, fires, seen, status:state.status, addOutcome, addWhy});
      if (seen.join(',') !== 'measure,collect,author,lint,add') return simWorldFailure(`Wrong shipped path: ${seen.join(',')}`);
      if (state.status !== 'failed' || addOutcome !== 'fail') return simWorldFailure(`Expected honest zero-progress failure: ${state.status} ${addOutcome}`);
      if (addWhy !== 'No eligible candidates collected · '+KPI || state.reason !== 'add: No eligible candidates collected · '+KPI)
        return simWorldFailure(`graph run failed: ${state.reason}`, `graph run failed: ${state.reason}`);
      return {ok:true};
    } finally {
      if (previous) setElanousConfigDir(previous,source); else resetElanousConfigDir();
    }
  },
}];
