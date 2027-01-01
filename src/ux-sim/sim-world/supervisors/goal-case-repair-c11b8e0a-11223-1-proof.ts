// GOAL-CASE-REPAIR-C11B8E0A-11223-1-PROOF — Relay max-turns diagnostics distinguish tool exhaustion from no-work text
import { relayTryLoop, type TryResult } from '../../../llm/brain-relay/cli.js';
import { relayTerminationDetails, loadHqRelayMissionPolicy } from '../../../agent-mission/hq-relay-mission.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { withLastAnswer } from '../../../worker/last-answer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAX_TURNS = 3;
const SECRET_COMMAND = "printf 'TOP_SECRET_OUTPUT password=supersecret file-content'";
const SECRET_OUTPUT = 'TOP_SECRET_OUTPUT password=supersecret file-content';

async function runRelay(script: (turn: number) => object, run: (command: string) => { exit: number; out: string }) {
  let turns = 0;
  const provider = {
    async *streamChat(_messages: unknown[], options?: Record<string, unknown>) {
      const resolved = options?.onResolvedProvider;
      if (typeof resolved === 'function') resolved('acp:hq sim', '');
      turns++;
      yield script(turns) as never;
    },
  };
  return relayTryLoop(provider, 'sim relay mission', '/fake/spot', async command => run(command), MAX_TURNS, 'sim-session', false, {
    onTurn() {},
    async onText(text, _canContinue) {
      return { error: 'max turns', ...(text ? {} : {}) };
    },
  });
}

function relayError(result: TryResult, answer = ''): string {
  const failure = `max turns${relayTerminationDetails(result)}`;
  return result.termination?.kind === 'no-work-text'
    ? withLastAnswer(failure, answer, loadHqRelayMissionPolicy().lastAnswer, ['relay-sim-secret'])
    : failure;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C11B8E0A-11223-1-PROOF',
  title: 'Relay max-turns diagnostics distinguish tool exhaustion from no-work text',
  async run(ctx) {
    const toolExhaustion = await runRelay(
      turn => ({ type: 'tool_call', id: `tool-${turn}`, name: 'RunShell', args: { command: turn === 1 ? SECRET_COMMAND : 'true' } }),
      () => ({ exit: 0, out: SECRET_OUTPUT }),
    );
    const toolError = relayError(toolExhaustion);
    const noWork = await runRelay(
      turn => turn < MAX_TURNS
        ? { type: 'tool_call', id: `read-${turn}`, name: 'RunShell', args: { command: 'true' } }
        : { type: 'text', delta: 'Final response password=supersecret' },
      () => ({ exit: 0, out: 'ordinary output' }),
    );
    const noWorkError = relayError(noWork, noWork.answer);
    const conductor = loadFleetConductorPolicy();
    const observed = {
      tool: { error: toolError, termination: toolExhaustion.termination },
      noWork: { error: noWorkError, termination: noWork.termination },
    };
    ctx.recorder.event('relay.max-turns.diagnostics', observed);

    const toolClass = classifyEnvelope(`Error: agent exited with code 1: ${toolError}`, conductor).cls;
    const noWorkClass = classifyEnvelope(`Error: agent exited with code 1: ${noWorkError}`, conductor).cls;
    const safeToolError = !toolError.includes(SECRET_COMMAND) && !toolError.includes(SECRET_OUTPUT)
      && !toolError.includes('supersecret') && !toolError.includes('file-content')
      && toolError.includes('tool-call exhaustion') && toolError.includes('turns=3')
      && toolError.includes('tool-calls=3') && toolError.includes('recent-tools=RunShell:0');
    const safeNoWorkError = !noWorkError.includes('supersecret') && noWorkError.includes('no-work text termination')
      && noWorkError.includes('turns=3') && noWorkError.includes('tool-calls=2')
      && noWorkError.includes('[last-answer]');
    const structured = toolExhaustion.termination?.kind === 'tool-exhaustion'
      && noWork.termination?.kind === 'no-work-text'
      && toolExhaustion.termination.turns === 3
      && toolExhaustion.termination.toolCalls === 3
      && noWork.termination.toolCalls === 2;
    const checks = { toolClass, noWorkClass, safeToolError, safeNoWorkError, structured };
    if (toolClass !== 'relay-max-turns' || noWorkClass !== 'relay-max-turns' || !safeToolError || !safeNoWorkError || !structured) {
      return simWorldFailure('relay max-turns diagnostics are not bounded and classifiable', JSON.stringify({ observed, checks }));
    }
    return { ok: true };
  },
}];
