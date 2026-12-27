import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import * as llm from '../../../llm.js';
import * as config from '../../../user-config.js';
import { debug } from '../../../debug/log.js';
import { bridgeCoreTurnToAcp, extractLastAssistantText } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINAL-ANSWER-SUPPLEMENT-NOT-CUT-BY-LENGTH',
  title: 'Final answer supplement stays in history',
  async run(ctx) {
    const realStream = llm.streamLLMWithTools;
    const mode = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    const file = join(ctx.universeRoot, 'changed.ts');
    writeFileSync(file, 'before');
    const turns: LLMStreamEvent[][] = [
      [{ type: 'tool_call', id: 'edit', name: 'Edit', args: { file_path: file, old_string: 'before', new_string: 'after' } }],
      [{ type: 'text', delta: '  Answer complete.  ' }],
    ];
    let call = 0;
    const provider: LLMProvider = {
      name: 'sim-answer', defaultModel: 'sim-answer', available: () => true,
      async *chat() {},
      async *streamChat() { for (const event of turns[call++] ?? []) yield event; },
    };
    const base = config.getUserConfig();
    const configSpy = spyOn(config, 'getUserConfig').mockReturnValue({
      ...base, llm: { ...base.llm, provider: 'openai', model: 'sim-answer', fallbackChain: [] },
      chat: { ...base.chat, autoCompact: { ...base.chat.autoCompact, enabled: false } },
      tools: { ...base.tools, deferred: { ...base.tools.deferred, mode: 'off' } },
    });
    const logged: Array<Record<string, unknown>> = [];
    const realLog = debug.log.bind(debug);
    const logSpy = spyOn(debug, 'log').mockImplementation((category, event, data, options) => {
      if (category === 'acp.turn' && event === 'final-supplement-withheld') logged.push((data ?? {}) as Record<string, unknown>);
      realLog(category, event, data, options);
    });
    let receivedSupplement = '';
    const streamSpy = spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, handlers, options = {}) =>
      realStream(messages, {
        ...handlers,
        onFinalAnswerSupplement: (info) => { receivedSupplement = info.supplement; handlers.onFinalAnswerSupplement?.(info); },
      }, { ...options, provider }),
    );
    const pushes: string[] = [];
    let screen = '';
    const withLastFinder = (messages: LLMMessage[]) => Object.assign([...messages], {
      findLast: (predicate: (message: LLMMessage) => boolean) => [...messages].reverse().find(predicate),
    });
    const persisted: Array<ReturnType<typeof withLastFinder>> = [];
    try {
      const run = bridgeCoreTurnToAcp({
        getMessages: () => [{ role: 'user', content: 'edit the file' }],
        getTools: () => [{ name: 'Edit', description: 'Edit a file', parameters: { type: 'object' } }],
        dispatchTool: async () => { writeFileSync(file, 'after'); return { output: `edited ${file}` }; },
        onTurnComplete: ({ newMessages }) => { persisted.push(withLastFinder(newMessages)); },
      });
      await run({
        sessionId: 'sim-final-supplement', cwd: ctx.universeRoot, userText: 'edit the file',
        promptBlocks: [{ type: 'text', text: 'edit the file' }], isAborted: () => false,
        push: async (text: string) => { pushes.push(text); screen += text; },
        pushWithMeta: async (text: string, meta: { elanous?: { textOperation?: string } }) => {
          if (meta.elanous?.textOperation === 'replace') screen = text; else screen += text;
        },
        pushSessionUpdate: async () => {}, pushToolCall: async () => {}, pushToolResult: async () => {},
        pushUsage: async () => {}, requestApproval: async () => 'allow-once',
      } as unknown as AcpTurnContext);
      const saved = extractLastAssistantText(persisted[0] ?? []) ?? '';
      let directSupplement = '';
      const spacedProvider: LLMProvider = {
        name: 'sim-spaced', defaultModel: 'sim-spaced', available: () => true,
        async *chat() {}, async *streamChat() { yield { type: 'text', delta: '  Answer complete.  ' }; },
      };
      await realStream([{ role: 'user', content: 'answer' }], {
        onText() {}, dispatchTool: async () => 'unused',
        onAppendFinalAnswerSupplement: () => 'verification proof',
        onFinalAnswerSupplement: (info) => { directSupplement = info.supplement; },
      }, { provider: spacedProvider, tools: [{ name: 'noop', description: 'No operation', parameters: { type: 'object' } }] });
      assert.equal(directSupplement, 'verification proof', 'handler receives exact built supplement');
      const source = readFileSync(join(import.meta.dir, '../../../llm.ts'), 'utf8');
      ctx.recorder.event('final-supplement-observed', { screen, saved, receivedSupplement, pushes: pushes.length });
      assert.equal(readFileSync(file, 'utf8'), 'after', 'fake edit must change the file');
      assert.equal(screen.trim(), 'Answer complete.', 'answer appears exactly once');
      assert.equal(persisted.length, 1, 'one completed turn');
      assert.ok(!saved.includes('변경 파일:'), 'saved answer excludes generated verification');
      assert.ok(receivedSupplement.startsWith('변경 파일:'), 'handler receives the built supplement without answer tail');
      assert.equal(persisted[0]?.findLast(m => m.role === 'assistant')?.finalAnswerCheckText, receivedSupplement, 'history contains the exact received supplement separately');
      assert.equal(logged.map((event) => event.supplement).join(''), receivedSupplement, 'log contains the exact supplement');
      assert.ok(!screen.includes('변경 파일:'), 'supplement stays off screen');
      assert.doesNotMatch(source, /attachedText\s*\.\s*slice\s*\(\s*answer\.length/, 'no length-based recovery');
      return { ok: true };
    } finally {
      streamSpy.mockRestore(); configSpy.mockRestore(); logSpy.mockRestore();
      if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    }
  },
}];
