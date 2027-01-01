// DR-MOVE-AS-GRAPH — SimKit scenes for graphs/hq/move-handback.yaml (대표 12-13 22:4x «시뮬 엣지 시나리오 다 검토»).
// Every 12-13 DR failure shape is one fake-world knob; the scene runs the real graph + handlers. No host is contacted.
import { join } from 'node:path';
import { runHqHandbackGraph } from '../../../hq/move-handback.js';
import { fakeHandbackWorld, type FakeKnobs } from '../../../hq/move-handback.sim.js';
import type { SimWorldScenario } from '../types.js';

interface Edge { readonly name: string; readonly knobs: FakeKnobs; readonly terminal: string; readonly holder: string }
const EDGES: readonly Edge[] = [
  { name: 'green path', knobs: {}, terminal: 'done', holder: 'sim-primary' },
  { name: 'handback ⑤b not-found', knobs: { step5bNotFound: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'direction flipped by declaration', knobs: { wrongDirection: true }, terminal: 'stayed', holder: 'sim-cloud' },
  { name: 'two telegram pollers', knobs: { stalePollerOnFrom: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'primary nexus port conflict', knobs: { portConflictOnce: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'primary nexus dead', knobs: { primaryServicesDead: true }, terminal: 'failed', holder: 'sim-cloud' },
  { name: 'primary gap mail dropped', knobs: { returnSyncDropsGapMail: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'duplicate jobs stuck', knobs: { dupJobsStuck: true }, terminal: 'held', holder: 'sim-primary' },
  { name: 'ledger merge conflict', knobs: { syncConflictOnce: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'review 0 (fake LLM · node18)', knobs: { reviewFakeLlm: true }, terminal: 'held', holder: 'sim-primary' },
  { name: 'two trains', knobs: { dualTrain: true }, terminal: 'held', holder: 'sim-primary' },
  { name: 'entry retarget fails once', knobs: { entryFailOnce: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'lease CAS race', knobs: { leaseRace: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'home items missing (15-item loss)', knobs: { homeItemsMissing: ['backup-key', 'acp-token'] }, terminal: 'stayed', holder: 'sim-cloud' },
  { name: 'job kinds outside any literal list', knobs: { unknownJobKinds: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'cloud queue re-submission refused once', knobs: { requeueFailOnce: true }, terminal: 'done', holder: 'sim-primary' },
  { name: 'primary services in test universe (fake LLM)', knobs: { fakeUniverse: true }, terminal: 'stayed', holder: 'sim-cloud' },
  { name: 'crown timeout', knobs: { crown: 'timeout' }, terminal: 'stayed', holder: 'sim-cloud' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MOVE-HANDBACK',
  title: 'HQ handback graph: every 12-13 DR failure shape ends in the declared terminal with the lease where the data is',
  async run(ctx) {
    for (const [i, e] of EDGES.entries()) {
      const world = fakeHandbackWorld(e.knobs);
      const r = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot: join(ctx.universeRoot, `edge-${i}`), dryRun: false });
      ctx.recorder.event('hq-handback.edge', { name: e.name, terminal: r.terminal, holder: world.state.holder, path: r.path });
      const requeued = world.state.jobs['sim-primary']!.filter((j) => j.key.startsWith('requeued-')).length;
      if (r.terminal === 'done' && (world.state.jobsDouble !== 0 || requeued !== 4)) {
        const diff = `${e.name}: desk reconcile duplicates=${world.state.jobsDouble} requeued=${requeued}/4`;
        return { ok: false, diff, reason: diff };
      }
      if (r.terminal !== e.terminal || world.state.holder !== e.holder) {
        const diff = `${e.name}: terminal ${r.terminal} holder ${world.state.holder ?? 'none'} (want ${e.terminal} · ${e.holder})`;
        return { ok: false, diff, reason: diff };
      }
    }
    // Crash + resume from the interrupted node: finished effects are not repeated.
    const world = fakeHandbackWorld({ crashAt: 'entryRetarget' });
    const runsRoot = join(ctx.universeRoot, 'resume');
    const first = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false });
    const applies = world.state.calls.filter((c) => c === 'handbackApply').length;
    const resumed = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false, resumeRunId: first.runId, fromNodeId: 'r3-entry' });
    ctx.recorder.event('hq-handback.resume', { first: first.terminal, resumed: resumed.terminal });
    if (first.terminal !== 'held' || resumed.terminal !== 'done' || world.state.calls.filter((c) => c === 'handbackApply').length !== applies) {
      return { ok: false, diff: `resume: first ${first.terminal} resumed ${resumed.terminal}`, reason: 'resume repeated effects or did not finish' };
    }
    return { ok: true };
  },
}];
