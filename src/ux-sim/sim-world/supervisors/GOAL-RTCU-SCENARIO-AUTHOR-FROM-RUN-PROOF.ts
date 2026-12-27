import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseCapabilityRegistry, createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import type { authorComputerUseScenario } from '../../../graph-runner/capability-providers/computer-use-scenario.js';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { surfaceRows } from '../../../rtcu/run-surfaces.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

type Bundle = ReturnType<typeof authorComputerUseScenario>;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCENARIO-AUTHOR-FROM-RUN-PROOF',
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
    if (!scenario) return { ok: false, diff: 'Completed run did not author a scenario' };
    const replay = await playWeave({ yaml: scenario.yaml, root, screenRecordings: scenario.recordings, by: 'sim-scene' });
    const repeated = await call();
    const live = await createComputerUseProvider({ ...host, nativeExecution: true, inputEngine: {},
      screenLedger: { canWrite: () => true } })({ ...source, input: { ...input, mode: 'drive' }, outputs: {} });
    session.execute = async () => ({ ok: false });
    const failed = await call();
    const rejected = await createComputerUseProvider(host)({ ...source,
      input: { ...input, mode: 'drive' }, outputs: {} });
    const graphsDir = join(root, 'graphs');
    mkdirSync(graphsDir, { recursive: true });
    writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
    const graphPath = join(graphsDir, `${scenario.id}.yaml`);
    writeFileSync(graphPath, scenario.yaml);
    const eventBrain = fakeBrain();
    eventBrain.host.supervisor = { stateRoot: root };
    const eventDispatched = await dispatchDeclaredGraphExternalEvent(graphPath, {
      eventId: `unexpected-screen-${ctx.seed}`,
      type: 'unexpected-screen',
      dedupeKey: `unexpected-screen:${ctx.seed}`,
      at: '2026-12-25T10:00:00.000Z',
      payload: { reason: 'unexpected-screen', targetApp: session.targetApp },
    }, {
      registryRoot: root,
      stateRoot: root,
      runRoot: root,
      weaveSignalDirs: false,
      graphRunOptions: { quiet: true, deps: { capabilityProviders: createComputerUseCapabilityRegistry(eventBrain.host) } },
    });
    const eventScreenNode = eventDispatched.disposition === 'started'
      ? eventDispatched.state?.nodes[0]
      : undefined;
    const eventPlanRow = eventDispatched.disposition === 'started'
      ? surfaceRows(root, eventDispatched.runId).find(r => r.surface === 'screen' && r.part === eventScreenNode?.nodeId && r.what === 'done')
      : undefined;
    const rawEventNodeOutput = eventScreenNode?.output;
    const parsedEventNodeOutput = typeof rawEventNodeOutput === 'string'
      ? JSON.parse(rawEventNodeOutput) as Record<string, unknown>
      : (rawEventNodeOutput ?? {}) as Record<string, unknown>;
    const eventScreenOutput = (parsedEventNodeOutput.result ?? parsedEventNodeOutput.evidence ?? parsedEventNodeOutput) as Record<string, unknown>;
    const checks = {
      completed: result.outcome === 'done',
      source: JSON.stringify(scenario.source) === JSON.stringify(source),
      one: scenario.recordings.length === 1,
      pinned: JSON.stringify(scenario.expect) === JSON.stringify({ outcome: 'done', lines: ['click 12 34'], inputsInjected: 0 }),
      stable: (repeated.result as { scenario: Bundle }).scenario.id === scenario.id,
      replay: replay.ok && replay.play.status === 'done' && replay.detail.screenInputs === 0
        && replay.play.outputs.some(o => o.kind === 'terminal' && o.body === 'click 12 34'),
      live: live.outcome === 'done' && !('scenario' in (live.result as object)),
      failed: failed.outcome === 'failed' && !('scenario' in (failed.result as object)),
      rejected: rejected.outcome === 'rejected' && !('scenario' in (rejected.result as object)),
      credential: !JSON.stringify(scenario).includes(host.gateway.key),
      unexpectedScreen: eventDispatched.disposition === 'started'
        && eventDispatched.state?.status === 'done'
        && Boolean(eventPlanRow)
        && eventScreenOutput.mode === 'dry-run'
        && eventBrain.calls.filter(c => c.name === 'freefall_act').length === 0,
    };
    ctx.recorder.event('rtcu.scenario.authored', { id: scenario.id, checks });
    // Process lifecycle edges are n/a: authoring is in-process and spawns no children.
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
