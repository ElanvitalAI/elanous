import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { streamLLMWithTools, type LLMProvider, type LLMStreamEvent } from '../../../llm.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { testFakeLlmProvider } from '../../fake-llm.js';

const model = catalogModelId('claude.flagship');
const names = ['Edit', 'Glob', 'Grep', 'ListDir', 'Bash'];
const tools = names.map(name => ({ name, description: name, parameters: { type: 'object' } }));
type Call = { name: string; args: Record<string, unknown> };
const searches: Call[] = [
  { name: 'Glob', args: { pattern: '*.ts' } },
  { name: 'Grep', args: { pattern: 'needle', output_mode: 'files_with_matches' } },
  { name: 'ListDir', args: { path: '.' } },
  { name: 'Glob', args: { pattern: '*.json' } },
];
const edit: Call = { name: 'Edit', args: { file_path: '/tmp/scene-file', old_string: 'old', new_string: 'new' } };
const fail: Call = { name: 'Bash', args: { command: 'false' } };
const verify: Call = { name: 'Bash', args: { command: 'true' } };
const done = 'my own final words';

async function drive(kind: 'body' | 'chat' | 'subagent', calls: Call[], maxTurns?: number, brainModel = model) {
  let step = 0;
  const ran: string[] = [];
  const results: string[] = [];
  const provider: LLMProvider = {
    name: 'anthropic', defaultModel: brainModel, available: () => true,
    async *chat() { yield done; },
    streamChat(_messages, options) {
      const cut = (options as { toolChoice?: string } | undefined)?.toolChoice === 'none' || !(options as { tools?: unknown[] } | undefined)?.tools?.length;
      const call = calls[step++];
      return (async function* () {
        if (call && !cut) {
          yield { type: 'tool_call', id: `call-${step}`, ...call } as LLMStreamEvent;
          yield { type: 'finish', reason: 'tool_calls' } as LLMStreamEvent;
        } else {
          yield { type: 'text', delta: done } as LLMStreamEvent;
          yield { type: 'finish', reason: 'stop' } as LLMStreamEvent;
        }
      })();
    },
  };
  const dispatch = async (name: string, args: Record<string, unknown>) => {
    ran.push(`${name}:${String(args.pattern ?? args.command ?? args.path ?? args.file_path)}`);
    return name === 'Bash' && args.command === 'false' ? { exitCode: 1, stdout: '', stderr: 'failed' } : { exitCode: 0, stdout: 'ok' };
  };
  let text = '';
  const originalStream = testFakeLlmProvider.streamChat;
  const originalChat = testFakeLlmProvider.chat;
  const originalModel = testFakeLlmProvider.defaultModel;
  testFakeLlmProvider.defaultModel = brainModel;
  testFakeLlmProvider.streamChat = provider.streamChat;
  testFakeLlmProvider.chat = provider.chat;
  try {
  if (kind === 'subagent') {
    const task = new AgentRegistry().register({ name: 'body', systemPrompt: 'Work.', tools: names }, 'Work.');
    for await (const event of runAgent(task, { provider, tools, dispatchTool: dispatch, ...(maxTurns === undefined ? {} : { maxTurns }) })) if (event.type === 'done') text = event.text;
  } else {
    text = await streamLLMWithTools([{ role: 'user', content: 'Work.' }], { onText() {}, dispatchTool: dispatch, onToolResult: event => { results.push(String(event.result)); } }, { provider, model: brainModel, tools, bodyLoop: kind === 'body', seatLoop: false, ...(maxTurns === undefined ? {} : { maxTurns }) });
  }
  return { ran, text, results };
  } finally {
    testFakeLlmProvider.streamChat = originalStream;
    testFakeLlmProvider.chat = originalChat;
    testFakeLlmProvider.defaultModel = originalModel;
  }
}
const encoded = (calls: Call[]) => calls.map(c => `${c.name}:${String(c.args.pattern ?? c.args.command ?? c.args.path ?? c.args.file_path)}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-EDIT-THEN-SEARCH-GOES-ON',
  title: 'A body searches after editing or failure without changing chat protections',
  async run() {
    // A live-LLM sim invocation has process-global provider state. A fresh child
    // deliberately runs only the deterministic fake and cannot inherit that state.
    if (process.env.BODY_SEARCH_FAKE_CHILD !== '1') {
      const env = { ...process.env, BODY_SEARCH_FAKE_CHILD: '1', ELANOUS_TEST_LIVE_LLM: '0', ELANOUS_LLM_MODE: 'fake' };
      const child = Bun.spawnSync([process.execPath, '-e', `const m = await import(process.argv[1]); console.log('SCENE_RESULT '+JSON.stringify(await m.simWorldScenarios[0].run()));`, import.meta.path], { env, stdout: 'pipe', stderr: 'pipe' });
      const line = child.stdout.toString().split('\n').find(s => s.startsWith('SCENE_RESULT '));
      if (child.exitCode !== 0 || !line) return simWorldFailure(`C1-fake-child: expected exit 0 and result, observed exit ${child.exitCode} and ${JSON.stringify(child.stderr.toString().slice(-300))}`, '');
      return JSON.parse(line.slice('SCENE_RESULT '.length));
    }
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const kind of ['body', 'subagent'] as const) for (const [label, calls] of [['edit', [edit, ...searches, verify]], ['failure', [fail, ...searches]]] as const satisfies [string, Call[]][]) {
      const got = await drive(kind, calls);
      check(`C1-${kind}-${label}-calls`, encoded(calls), got.ran);
      check(`C1-${kind}-${label}-words`, true, got.text === done || got.text.startsWith(`${done}\n\n`));
      if (kind === 'body' && label === 'edit') { check('U1-real-loop-calls', encoded(calls), got.ran); check('U1-real-loop-words', true, got.text === done || got.text.startsWith(`${done}\n\n`)); }
    }
    for (const [label, calls] of [['edit', [edit, ...searches, verify]], ['failure', [fail, ...searches]]] as const satisfies [string, Call[]][]) {
      const got = await drive('body', calls, undefined, catalogModelId('tier.balanced'));
      check(`C1-codex-${label}-calls`, encoded(calls), got.ran.length === calls.length ? got.ran : { ran: got.ran, results: got.results });
      check(`C1-codex-${label}-words`, true, got.text === done || got.text.startsWith(`${done}\n\n`));
    }
    for (const [label, calls] of [['verify', [edit, ...searches]], ['repair', [fail, ...searches]]] as const satisfies [string, Call[]][]) {
      const got = await drive('chat', calls);
      check(`E1-chat-${label}-calls`, encoded(calls.slice(0, 1)), got.ran);
      check(`E1-chat-${label}-ended`, true, got.text !== done);
    }
    const repeat = await drive('body', Array(15).fill(fail));
    check('E1-repeat-stopped', true, repeat.ran.length < 15 && repeat.text !== done);
    const limited = await drive('body', Array.from({ length: 20 }, (_, i) => ({ name: 'Bash', args: { command: `echo ${i}` } })), 7);
    check('E1-seven-turns', 7, limited.ran.length);
    return errors.length ? simWorldFailure(errors.join('\u2028'), '') : { ok: true };
  },
}];
