// PROMISE-KEPT-PROMISE-KEPT-RTCU-SCENARIO-AUTHOR-FROM-RUN — observe executor delivery during unexpected-screen dry-run
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createComputerUseCapabilityRegistry,
  createComputerUseProvider,
} from '../../../graph-runner/capability-providers/computer-use.js';
import type { authorComputerUseScenario } from '../../../graph-runner/capability-providers/computer-use-scenario.js';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { surfaceRows } from '../../../rtcu/run-surfaces.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Bundle = ReturnType<typeof authorComputerUseScenario>;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-PROMISE-KEPT-RTCU-SCENARIO-AUTHOR-FROM-RUN',
    title: 'Unmodified authored YAML records a dry-run plan without native input',
    async run(ctx) {
      const root = join(ctx.universeRoot, `promise-kept-promise-kept-author-${ctx.seed}`);
      const authorBrain = fakeBrain();
      authorBrain.host.supervisor = { stateRoot: root };
      const source = {
        graphId: ctx.scenarioId,
        runId: `author-run-${ctx.seed}`,
        nodeId: authorBrain.session.created.id,
      };
      const authored = await createComputerUseProvider(authorBrain.host)({
        ...source,
        input: { goal: 'Preview', target_app: authorBrain.session.targetApp },
        outputs: {},
      });
      const scenario = (authored.result as { scenario?: Bundle }).scenario;
      if (!scenario) {
        return simWorldFailure('no-scenario', 'Completed dry-run did not author a scenario');
      }
      if (scenario.yaml.includes('shadow')) {
        return simWorldFailure('shadow-mode', 'Authored YAML must not introduce shadow mode');
      }

      const graphsDir = join(root, 'graphs');
      mkdirSync(graphsDir, { recursive: true });
      writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
      const graphPath = join(graphsDir, `${scenario.id}.yaml`);
      writeFileSync(graphPath, scenario.yaml);

      const dispatchBrain = fakeBrain();
      dispatchBrain.host.supervisor = { stateRoot: root };
      let bindExecution: 'drive' | 'background' | undefined = 'drive';
      const origBind = dispatchBrain.host.bind.bind(dispatchBrain.host);
      dispatchBrain.host.bind = (request, signal, execution) => {
        bindExecution = execution;
        return origBind(request, signal, execution);
      };
      const capabilityProviders = createComputerUseCapabilityRegistry(dispatchBrain.host);
      const event = {
        eventId: `evt-unexpected-screen-${ctx.seed}`,
        type: 'unexpected-screen',
        dedupeKey: `unexpected-screen:${ctx.seed}`,
        at: '2026-12-25T10:00:00.000Z',
        payload: { reason: 'unexpected-screen', targetApp: authorBrain.session.targetApp },
      };

      const dispatched = await dispatchDeclaredGraphExternalEvent(graphPath, event, {
        registryRoot: root,
        stateRoot: root,
        runRoot: root,
        weaveSignalDirs: false,
        graphRunOptions: { quiet: true, deps: { capabilityProviders } },
      });

      if (dispatched.disposition !== 'started') {
        return simWorldFailure(
          `disposition=${dispatched.disposition} reason=${'reason' in dispatched ? dispatched.reason : 'none'}`,
          `Expected unexpected-screen event to start authored scenario, got ${dispatched.disposition}`,
        );
      }

      const duplicate = await dispatchDeclaredGraphExternalEvent(graphPath, event, {
        registryRoot: root,
        stateRoot: root,
        runRoot: root,
        weaveSignalDirs: false,
        graphRunOptions: { quiet: true, deps: { capabilityProviders } },
      });
      const undeclared = await dispatchDeclaredGraphExternalEvent(graphPath, {
        ...event,
        eventId: `evt-undeclared-${ctx.seed}`,
        type: 'undeclared.event',
        dedupeKey: `undeclared:${ctx.seed}`,
      }, {
        registryRoot: root,
        stateRoot: root,
        runRoot: root,
        weaveSignalDirs: false,
        graphRunOptions: { quiet: true, deps: { capabilityProviders } },
      });

      const replay = await playWeave({
        yaml: scenario.yaml,
        root,
        screenRecordings: scenario.recordings,
        by: 'sim-scene',
      });

      const screenNode = dispatched.state?.nodes[0];
      const parsedScreenOutput = typeof screenNode?.output === 'string'
        ? JSON.parse(screenNode.output) as Record<string, unknown>
        : (screenNode?.output ?? {}) as Record<string, unknown>;
      const screenResult = ((parsedScreenOutput.result ?? parsedScreenOutput.evidence ?? parsedScreenOutput) as Record<string, unknown>);
      const rows = surfaceRows(root, dispatched.runId);
      const planRow = rows.find((r) => r.surface === 'screen' && r.part === screenNode?.nodeId && r.what === 'done');
      const bindCall = dispatchBrain.calls.find((c) => c.name === 'bind');
      const bindData = (bindCall?.args?.data ?? {}) as Record<string, unknown>;
      const actCalls = dispatchBrain.calls.filter((c) => c.name === 'freefall_act').length;

      const checks = {
        authoredDone: authored.outcome === 'done',
        started: dispatched.disposition === 'started' && dispatched.state?.status === 'done',
        // C1: 합성 «예상 밖 화면» 사건 → dry-run 계획 행 ⊕ 실행 0 · No shadow mode
        dryRunPlanRow: Boolean(planRow)
          && screenResult.mode === 'dry-run'
          && screenResult.outcome === 'done'
          && Array.isArray(screenResult.lines)
          && screenResult.lines[0] === 'click 12 34',
        zeroExecutions: bindExecution === undefined
          && bindData.mode === 'dry-run'
          && bindData.drive_consent === false
          && actCalls === 0
          && scenario.expect.inputsInjected === 0
          && dispatchBrain.executed.length === 0
          && replay.ok
          && replay.detail.screenInputs === 0,
        // E1: Everything that supervisors/PROMISE-KEPT-RTCU-SCENARIO-AUTHOR-FROM-RUN checks today still holds
        dedupePreserved: duplicate.disposition === 'duplicate',
        guardPreserved: undeclared.disposition === 'ignored' && undeclared.reason === 'event-not-declared',
        noShadowMode: !scenario.yaml.includes('shadow'),
      };
      ctx.recorder.event('rtcu.scenario.unexpected_screen_zero_delivery', {
        graphId: scenario.id,
        runId: dispatched.runId,
        executed: dispatchBrain.executed.length,
        checks,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: Object.values(checks).every(Boolean) ? 1 : 0,
        hints: 0,
        calls: dispatchBrain.calls.length,
      });

      if (!Object.values(checks).every(Boolean)) {
        return simWorldFailure(JSON.stringify(checks), 'Promise-kept zero-native-input checks failed');
      }
      return { ok: true };
    },
  },
];
