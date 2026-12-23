import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import type { authorComputerUseScenario } from '../../../graph-runner/capability-providers/computer-use-scenario.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Bundle = ReturnType<typeof authorComputerUseScenario>;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-SCENARIO-AUTHOR-FROM-RUN',
    title: 'One completed screen run authors one replayable scenario',
    async run(ctx) {
      const root = join(ctx.universeRoot, `author-${ctx.seed}`);
      const { host, session } = fakeBrain();
      host.supervisor = { stateRoot: root };
      const input = { goal: 'Preview', target_app: session.targetApp };
      const source = { graphId: ctx.scenarioId, runId: `run-${ctx.seed}`, nodeId: session.created.id };
      const call = () => createComputerUseProvider(host)({ ...source, input, outputs: {} });

      const result = await call();
      const scenario = (result.result as { scenario?: Bundle }).scenario;
      if (!scenario) {
        return simWorldFailure('no scenario', 'Completed run did not author a scenario');
      }

      const replay = await playWeave({
        yaml: scenario.yaml,
        root,
        screenRecordings: scenario.recordings,
        by: 'sim-scene',
      });
      const repeated = await call();
      const live = await createComputerUseProvider({
        ...host,
        nativeExecution: true,
        inputEngine: {},
        screenLedger: { canWrite: () => true },
      })({ ...source, input: { ...input, mode: 'drive' }, outputs: {} });

      session.execute = async () => ({ ok: false });
      const failed = await call();
      const rejected = await createComputerUseProvider(host)({
        ...source,
        input: { ...input, mode: 'drive' },
        outputs: {},
      });

      const checks = {
        completed: result.outcome === 'done',
        source: JSON.stringify(scenario.source) === JSON.stringify(source),
        one: scenario.recordings.length === 1,
        pinned: JSON.stringify(scenario.expect) === JSON.stringify({
          outcome: 'done',
          lines: ['click 12 34'],
          inputsInjected: 0,
        }),
        stable: (repeated.result as { scenario: Bundle }).scenario.id === scenario.id,
        replay: replay.ok
          && replay.play.status === 'done'
          && replay.detail.screenInputs === 0
          && replay.play.outputs.some((o) => o.kind === 'terminal' && o.body === 'click 12 34'),
        live: live.outcome === 'done' && !('scenario' in (live.result as object)),
        failed: failed.outcome === 'failed' && !('scenario' in (failed.result as object)),
        rejected: rejected.outcome === 'rejected' && !('scenario' in (rejected.result as object)),
        credential: !JSON.stringify(scenario).includes(host.gateway.key),
      };

      ctx.recorder.event('rtcu.scenario.authored', { id: scenario.id, checks });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: Object.values(checks).every(Boolean) ? 1 : 0, hints: 0, calls: 1 });

      if (!Object.values(checks).every(Boolean)) {
        return simWorldFailure(JSON.stringify(checks), 'Scenario authoring checks failed');
      }
      return { ok: true };
    },
  },
];
