// Before each answer the chat decides whether the question needs outside facts. For that it needs to know which tools
// exist and what each is for, not how to call them: the full manuals made this short question larger than the answer.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { researchTurnForGrounding, runResearchQuestionLadder } from '../../../auto-research/research-turn.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMProvider } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINE_CHARS = 200; // not-policy: most a tool may take in the list, its name and its purpose together

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-PLAN-SHORT-TOOL-LIST',
  title: 'The step before an answer reads what each tool is for, not its whole manual',
  async run(ctx) {
    const dir = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: 1, token: 'fake' }));
    setDesktopBrowserDeps({ home: () => ctx.universeRoot, fetchImpl: async () => Response.json({ ok: true }) });
    try {
      const surface = toolSurface('chat');
      const tools = surface.specs;
      assert.ok(tools.some(tool => tool.name === 'desktop_browser_open'), 'fixture: the browser tools are not there');
      let plan = '';
      const provider: LLMProvider = {
        name: 'plan-sim', defaultModel: 'plan-sim', available: () => true,
        async *chat() { yield 'unused'; },
        async *streamChat() { yield { type: 'text' as const, delta: 'done' }; },
      };
      const request = '이 표에서 가장 비싼 과일을 알려 줘';
      await runCoreTurn({
        sessionId: `plan-list-${ctx.seed}`, messages: [{ role: 'user', content: request }], userText: request,
        tools, initialProvider: provider, stableToolSet: true, signal: new AbortController().signal,
        dispatchTool: async () => ({ ok: true }),
      }, {
        stallSeat: null,
        researchQuestionLadderRunner: async (text, options) => researchTurnForGrounding(await runResearchQuestionLadder(text, {
          ...options,
          generatePreparation: async prompt => {
            plan = prompt;
            return JSON.stringify({
              route: { needsFreshFacts: false, needsCitations: false, localOnly: true, reason: 'the page in front' },
              outputContract: { deliverable: 'Answer', format: 'Text', sections: [{ id: 'a', title: 'A', purpose: 'Answer' }], completionCriteria: ['Answered'] },
              questions: Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, level: i + 1, sectionId: 'a', prompt: `Part ${i + 1}`, searchTerms: [`part ${i + 1}`] })),
            });
          },
          invokeAxes: async () => ({ plan: [], axes: [] }),
          enableResearchFanout: false,
        })),
      });
      const row = plan.split('\n').find(text => text.startsWith('Available ordinary-turn tools'));
      assert.ok(row, 'the step before the answer is not told which tools exist');
      const listed = JSON.parse(row.slice(row.indexOf('['))) as Array<{ name: string; purpose?: string }>;
      ctx.recorder.event('chat.plan-tool-list', { tools: listed.length, chars: row.length });
      assert.ok(row.length <= listed.length * LINE_CHARS, `the list of ${listed.length} tools takes ${row.length} characters`);
      const open = listed.find(tool => tool.name === 'desktop_browser_open');
      assert.match(open?.purpose ?? '', /^Open a URL in the agent's own tab/);
      const silent = listed.filter(tool => tools.find(known => known.name === tool.name)?.description && !tool.purpose).map(tool => tool.name);
      assert.deepEqual(silent, [], 'tools whose purpose is not said');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message.split('\n').slice(0, 6).join(' ') : String(error));
    } finally {
      setDesktopBrowserDeps(null);
    }
  },
}];
