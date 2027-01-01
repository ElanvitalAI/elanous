// GOAL-FAIL-STRUCT-C11B8E0A29BC15DB43DF-11223-PROOF — relay max-turn failures stay bounded and classifiable
import { relayTerminationDetails } from '../../../agent-mission/hq-relay-mission.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { relayTryLoop, type TryResult } from '../../../llm/brain-relay/cli.js';
import { withLastAnswer } from '../../../worker/last-answer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAX_TURNS = 3;
const SECRET_OUTPUT = 'TOP_SECRET_OUTPUT password=supersecret file-content';

async function runRelay(
  script: (turn: number) => object,
  run: (command: string, cwd: string) => { exit: number; out: string },
  cwd: string,
): Promise<TryResult> {
  let turns = 0;
  const provider = {
    async *streamChat(_messages: unknown[], options?: Record<string, unknown>) {
      const resolved = options?.onResolvedProvider;
      if (typeof resolved === 'function') resolved('acp:hq sim', '');
      turns++;
      yield script(turns) as never;
    },
  };
  return relayTryLoop(provider, 'sim relay mission', cwd, run, MAX_TURNS, 'sim-fail-struct-c11b8e0a-11223', false, {
    onTurn() {},
    async onText() {
      return { error: 'max turns' };
    },
  });
}

function failureText(result: TryResult, answer = ''): string {
  return withLastAnswer(
    `max turns${relayTerminationDetails(result)}`,
    answer,
    { maxChars: 240, prerequisite: [], split: [] },
    ['supersecret'],
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-C11B8E0A29BC15DB43DF-11223-PROOF',
  title: 'Relay max-turn failures stay bounded and classifiable at the real entry point',
  async run(ctx) {
    const toolExhaustion = await runRelay(
      turn => ({ type: 'tool_call', id: `tool-${turn}`, name: 'RunShell', args: { command: turn === 1 ? "printf 'TOP_SECRET_OUTPUT password=supersecret file-content'" : 'true' } }),
      (_command, _cwd) => ({ exit: 0, out: SECRET_OUTPUT }),
      ctx.universeRoot,
    );
    const toolError = failureText(toolExhaustion);

    const noWork = await runRelay(
      turn => turn < MAX_TURNS
        ? { type: 'tool_call', id: `read-${turn}`, name: 'RunShell', args: { command: 'true' } }
        : { type: 'text', delta: 'Final response password=supersecret' },
      (_command, _cwd) => ({ exit: 0, out: 'ordinary output' }),
      ctx.universeRoot,
    );
    const noWorkError = failureText(noWork, noWork.answer);
    const conductor = loadFleetConductorPolicy();

    const checks = {
      toolTermination: toolExhaustion.termination?.kind === 'tool-exhaustion'
        && toolExhaustion.termination.turns === 3
        && toolExhaustion.termination.toolCalls === 3
        && toolExhaustion.toolRuns.length === 3,
      toolDetails: toolError === 'max turns (tool-call exhaustion; turns=3; tool-calls=3; recent-tools=RunShell:0,RunShell:0,RunShell:0)',
      noWorkTermination: noWork.termination?.kind === 'no-work-text'
        && noWork.termination.turns === 3
        && noWork.termination.toolCalls === 2
        && noWork.toolRuns.length === 2,
      noWorkDetails: noWorkError.includes('max turns (no-work text termination; turns=3; tool-calls=2; recent-tools=RunShell:0,RunShell:0)')
        && noWorkError.includes('[last-answer]')
        && !noWorkError.includes('supersecret'),
      classifiable: classifyEnvelope(`Error: agent exited with code 1: ${toolError}`, conductor).cls === 'relay-max-turns'
        && classifyEnvelope(`Error: agent exited with code 1: ${noWorkError}`, conductor).cls === 'relay-max-turns',
      redacted: !toolError.includes('supersecret') && !toolError.includes('file-content'),
    };
    ctx.recorder.event('relay.max-turns.regression', { checks, toolError, noWorkError });

    if (Object.values(checks).some(check => !check)) {
      return simWorldFailure('relay max-turn failure contract changed', JSON.stringify({ checks, toolError, noWorkError }));
    }
    return { ok: true };
  },
}];
