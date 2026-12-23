// Real JSONL REPL child; only model transport is replaced.
import { spyOn } from 'bun:test';
import * as llm from '../llm.js';
import type { LLMProvider } from '../llm.js';
import { getUserConfig } from '../user-config.js';
import { initSessionWorkingDir } from '../session/working-dir.js';
import { runRepl } from './index.js';

const provider = { name: 'test', defaultModel: 'test', available: () => true, async *chat() { yield 'ok'; }, async *streamChat() { yield { type: 'text', delta: 'ok' } as const; } } as unknown as LLMProvider;
spyOn(llm, 'getProviderForConfig').mockReturnValue(provider);
spyOn(llm, 'getProviderForConfigAsync').mockResolvedValue(provider);
spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, handlers, opts) => {
  console.error('RECEPTOR_CAPTURE ' + JSON.stringify(messages));
  opts?.onFinishReason?.('stop'); handlers.onText('ok', 'ok'); handlers.onTurnComplete?.([{ role: 'assistant', content: 'ok' }]); return 'ok';
});
initSessionWorkingDir(process.cwd());
await runRepl({ cfg: getUserConfig(), initialSessionId: undefined, scenarioPath: undefined, forceNew: true,
  enableTools: true, nextTui: true, scriptedFromStdin: true, jsonOutput: true, exitAfterScenario: true });
