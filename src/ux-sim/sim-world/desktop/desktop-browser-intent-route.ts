// The question plan recognizes the available desktop browser surface for requests without tool names.
// Each request reaches the desktop browser execution path.
// Handling each request does not invoke web search.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { researchTurnForGrounding, runResearchQuestionLadder } from '../../../auto-research/research-turn.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-INTENT-ROUTE',
  title: 'Desktop browser intent reaches the available desktop surface without web search',
  async run(ctx) {
    const dir = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: 1, token: 'fake' }));
    let browserCalls = 0;
    setDesktopBrowserDeps({
      home: () => ctx.universeRoot,
      fetchImpl: async () => { browserCalls++; return Response.json({ ok: true, url: 'https://example.com' }); },
    });
    try {
      const surface = toolSurface('chat');
      const browser = surface.specs.find(spec => spec.name === 'desktop_browser_open');
      const search = surface.specs.find(spec => spec.name === 'WebSearch');
      if (!browser || !search) throw new Error('fixture: desktop browser or web search surface was not registered');
      const outcomes: Array<{ request: string; plan: boolean; browser: number; search: number }> = [];
      for (const request of ['이 페이지를 데스크톱 브라우저에서 열어', '내 컴퓨터의 브라우저 창에서 이 페이지를 보여줘']) {
        let recognizesSurface = false;
        let searchCalls = 0;
        const before = browserCalls;
        let stage = 0;
        const provider: LLMProvider = {
          name: 'desktop-sim', defaultModel: 'desktop-sim', available: () => true,
          async *chat() { yield 'unused'; },
          async *streamChat(_messages, opts) {
            const names = (opts?.tools ?? []).map(tool => tool.name);
            ctx.recorder.event('desktop-browser.pool', { request, names });
            if (stage === 0 && names.includes('ToolSearch')) {
              stage = 1;
              yield { type: 'tool_call' as const, id: 'discover', name: 'ToolSearch', args: { query: 'select:desktop_browser_open' } };
              return;
            }
            if (stage <= 1 && names.includes('desktop_browser_open')) {
              stage = 2;
              yield { type: 'tool_call' as const, id: 'open', name: 'desktop_browser_open', args: { url: 'https://example.com' } };
              return;
            }
            yield { type: 'text' as const, delta: 'done' };
          },
        };
        ctx.recorder.step('request-turn');
        await runCoreTurn({
          sessionId: `desktop-intent-${ctx.seed}-${outcomes.length}`, messages: [{ role: 'user', content: request }], userText: request,
          tools: [browser, search], initialProvider: provider, stableToolSet: true, signal: new AbortController().signal,
          dispatchTool: async (name, args) => {
            if (name === 'WebSearch') { searchCalls++; return { results: [] }; }
            return surface.dispatch(name, args, { cwd: ctx.universeRoot, signal: new AbortController().signal });
          },
        }, {
          stallSeat: null,
          researchQuestionLadderRunner: async (text, options) => researchTurnForGrounding(await runResearchQuestionLadder(text, {
            ...options,
            generatePreparation: async prompt => {
              recognizesSurface = prompt.includes('desktop_browser_open');
              return JSON.stringify({
                route: { needsFreshFacts: !recognizesSurface, needsCitations: !recognizesSurface, localOnly: recognizesSurface, reason: recognizesSurface ? 'desktop surface' : 'web research' },
                outputContract: { deliverable: 'Open page', format: 'Action', sections: [{ id: 'page', title: 'Page', purpose: 'Open the page' }], completionCriteria: ['Page opened'] },
                questions: Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, level: i + 1, sectionId: 'page', prompt: `Find page ${i + 1}`, searchTerms: [`page ${i + 1}`] })),
              });
            },
            invokeAxes: async () => { searchCalls++; return { plan: [], axes: [] }; },
            enableResearchFanout: false,
          })),
        });
        const row = { request, plan: recognizesSurface, browser: browserCalls - before, search: searchCalls };
        outcomes.push(row);
        ctx.recorder.event('desktop-browser.intent', row);
      }
      if (outcomes.some(row => row.plan !== true)) return { ok: false, diff: 'question plan is not told that the desktop browser surface is available', reason: 'question plan is not told that the desktop browser surface is available' };
      if (outcomes.some(row => row.browser !== 1)) return { ok: false, diff: 'desktop browser was not executed once per request', reason: 'desktop browser was not executed once per request' };
      if (outcomes.some(row => row.search !== 0)) return { ok: false, diff: 'web search was invoked', reason: 'web search was invoked' };
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
    }
  },
}];
