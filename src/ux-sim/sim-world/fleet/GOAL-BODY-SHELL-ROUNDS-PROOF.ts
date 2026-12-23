// BODY-SHELL-ROUNDS: a fleet body that works through the shell keeps its turn; a chat that only searches is still told to answer.
// Real: the tool loop and the subagent runner. Synthetic: the brain, which asks for thirty shell rounds and then says it is done.
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { streamLLMWithTools } from '../../../llm.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROUNDS = 30;
const [CODEX, GEMINI, CLAUDE] = ['tier.balanced', 'gemini-acp', 'claude.flagship'].map(name => catalogModelId(name)) as [string, string, string];
const MARK = 'ELANOUS_ELAN_BODY';
const CUT = 'stopped early: the remaining rounds were never run in this turn, so the work is not committed.';
const TOOLS = [{ name: 'Bash', description: 'run a shell command', parameters: { type: 'object' } }];

function shellBrain(name: string, model: string) {
  const seen = { rounds: 0 };
  const provider: LLMProvider = {
    name, defaultModel: model, available: () => true,
    async *chat() { yield CUT; },
    streamChat(_messages, options) {
      const cut = (options as { toolChoice?: string } | undefined)?.toolChoice === 'none' || !(options as { tools?: unknown[] } | undefined)?.tools?.length;
      const round = seen.rounds;
      return (async function* () {
        if (!cut && round < ROUNDS) {
          yield { type: 'tool_call', id: `c${round}`, name: 'Bash', args: { command: `git log -1 --skip ${round}` } } as LLMStreamEvent;
          yield { type: 'finish', reason: 'tool_calls' } as LLMStreamEvent;
        } else {
          yield { type: 'text', delta: cut ? CUT : 'done' } as LLMStreamEvent;
          yield { type: 'finish', reason: 'stop' } as LLMStreamEvent;
        }
      })();
    },
  };
  return { provider, dispatch: async () => { seen.rounds += 1; return `line ${seen.rounds}`; }, seen };
}

/** How many of the fifteen shell rounds the loop ran, and its last words. */
async function childRounds(mark: string | undefined, name: string, model: string): Promise<string> {
  const before = process.env[MARK];
  if (mark === undefined) delete process.env[MARK]; else process.env[MARK] = mark;
  try {
    const brain = shellBrain(name, model);
    const text = await streamLLMWithTools([{ role: 'user', content: 'Fix the cell and commit it.' }], { onText() {}, dispatchTool: brain.dispatch },
      { provider: brain.provider, model, tools: TOOLS, sessionId: `sim-body-${mark ?? 'chat'}-${name}`, seatLoop: false });
    return `${brain.seen.rounds} ${text.includes('stopped early') ? 'cut' : text.includes('done') ? 'done' : 'other'}`;
  } finally { if (before === undefined) delete process.env[MARK]; else process.env[MARK] = before; }
}

/** The same through the real subagent runner. */
async function subagentRounds(name: string, model: string, maxTurns?: number): Promise<string> {
  const before = process.env[MARK]; delete process.env[MARK];
  try {
    const brain = shellBrain(name, model);
    const task = new AgentRegistry().register({ name: 'body', systemPrompt: 'Fix the cell and commit it.', tools: ['Bash'] }, 'Fix the cell and commit it.');
    let text = '';
    for await (const event of runAgent(task, { provider: brain.provider, ...(maxTurns ? { maxTurns } : {}), tools: TOOLS, dispatchTool: brain.dispatch })) {
      if (event.type === 'done') text = event.text;
    }
    return `${brain.seen.rounds} ${text.includes('stopped early') ? 'cut' : text.includes('done') ? 'done' : 'other'}`;
  } finally { if (before !== undefined) process.env[MARK] = before; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BODY-SHELL-ROUNDS-PROOF',
  title: 'A child harness that works through the shell for thirty rounds ends when it says it is done',
  async run() {
    const got = [await childRounds('body-1', 'openai-codex', CODEX), await childRounds('body-1', 'gemini', GEMINI), await childRounds('body-1', 'anthropic', CLAUDE)];
    return JSON.stringify(got) === '["30 done","30 done","30 done"]' ? { ok: true } : simWorldFailure('a body was made to stop', JSON.stringify(got));
  },
}, {
  id: 'GOAL-BODY-SHELL-ROUNDS-PROOF-SUBAGENT',
  title: 'A subagent works thirty shell rounds with no limit named, and stops at the limit its caller names',
  async run() {
    const got = [await subagentRounds('openai-codex', CODEX), await subagentRounds('anthropic', CLAUDE), await subagentRounds('openai-codex', CODEX, 7)];
    // No limit named: thirty rounds on two brains, past the chat's own limit. A limit the caller names still ends the subagent.
    return got[0] === '30 done' && got[1] === '30 done' && /^[1-7] /.test(got[2]!) ? { ok: true } : simWorldFailure('a subagent was made to stop', JSON.stringify(got));
  },
}, {
  id: 'GOAL-BODY-SHELL-ROUNDS-PROOF-CHAT',
  title: 'A chat that only runs shell searches is still made to answer after four rounds',
  async run() {
    const got = await childRounds(undefined, 'openai-codex', CODEX);
    return got === '4 cut' ? { ok: true } : simWorldFailure('the chat rule changed', got);
  },
}];
