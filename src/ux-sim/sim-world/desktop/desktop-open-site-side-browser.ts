// DESKTOP-OPEN-SITE-SIDE-BROWSER (대표 12-07 22:2x · minih 0.4.8-dev.0 screenshot): in the desktop chat «apple.com 사이트 열어줘»
// was answered by the research route («Apple 사이트 열기 … 브라우저에서 실제로 열렸는지는 미확인입니다 · 출처: …») and the
// side browser never opened. Scene over the REAL core turn (runCoreTurn) and the REAL desktop tool surface (toolSurface('chat')
// → callDesktopBrowser → the bridge request body).
// Done-when: «apple.com 사이트 열어줘» · «open apple.com» · «애플 홈페이지 보여줘» → research ladder 0 · desktop_browser_open
//            offered on the first model call (no ToolSearch hop) · executed once with show: true (the side browser opens).
//            A named site is shown by the core (host match); a line without one carries the model's own show (schema) —
//            the core never shows a page there by itself (search-then-site: the search step and a lookup page stay unseen).
// Done-when: a lookup («애플 신제품 찾아줘») still enters research, and an agent open on that line (real tool loop) reaches the
//            bridge without show — the side browser stays closed.
// Done-when: on an open request only the asked page carries show (one per turn): a later agent open in the same turn does not,
//            and an agent open on another site BEFORE the asked page does not either (the asked page still does).
// Done-when: a coordinator seat (OP · ElsControl in the pool — a skip reason that wins first) still gets desktop_browser_open
//            on the first call and the asked page shown.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const OPEN_LINES: ReadonlyArray<{ line: string; url: string; show?: boolean }> = [
  { line: 'apple.com 사이트 열어줘', url: 'apple.com' },
  { line: 'open apple.com', url: 'apple.com' },
  { line: '애플 홈페이지 보여줘', url: 'https://www.apple.com', show: true },
];
const LOOKUP_LINE = '애플 신제품 찾아줘';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-OPEN-SITE-SIDE-BROWSER',
  title: '«apple.com 사이트 열어줘» opens the side browser (no research route) · the agent\'s own lookups stay unseen',
  async run(ctx) {
    const dir = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: 1, token: 'fake' }));
    const bodies: Array<Record<string, unknown>> = [];
    setDesktopBrowserDeps({
      home: () => ctx.universeRoot,
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ ok: true, url: 'https://www.apple.com/', title: 'Apple', open: true });
      },
    });
    const failures: string[] = [];
    try {
      const surface = toolSurface('chat');
      const browser = surface.specs.find(spec => spec.name === 'desktop_browser_open');
      const search = surface.specs.find(spec => spec.name === 'WebSearch');
      if (!browser || !search) throw new Error('fixture: desktop browser or web search surface was not registered');
      const els = { name: 'ElsControl', description: 'els', parameters: { type: 'object' } };
      // One turn: the model calls desktop_browser_open for each url in `opens` (in order), then answers.
      const turn = async (key: string, line: string, opens: Array<string | { url: string; show: boolean }>, extra: { seat?: string; withEls?: boolean; skipResearch?: boolean } = {}) => {
        let ladder = 0;
        let searchCalls = 0;
        let firstCallOffered: boolean | undefined;
        let next = 0;
        let discovered = false;
        const before = bodies.length;
        const provider: LLMProvider = {
          name: 'desktop-sim', defaultModel: 'desktop-sim', available: () => true,
          async *chat() { yield 'unused'; },
          async *streamChat(_messages, opts) {
            const names = (opts?.tools ?? []).map(tool => tool.name);
            if (firstCallOffered === undefined) firstCallOffered = names.includes('desktop_browser_open');
            // A deferred tool is found first (ToolSearch), as a real model would.
            if (next < opens.length && !names.includes('desktop_browser_open') && names.includes('ToolSearch') && !discovered) {
              discovered = true;
              yield { type: 'tool_call' as const, id: 'discover', name: 'ToolSearch', args: { query: 'select:desktop_browser_open' } };
              return;
            }
            if (next < opens.length && names.includes('desktop_browser_open')) {
              const step = opens[next]!;
              next++;
              const args = typeof step === 'string' ? { url: step } : step;
              yield { type: 'tool_call' as const, id: `open-${next}`, name: 'desktop_browser_open', args };
              return;
            }
            yield { type: 'text' as const, delta: 'done' };
          },
        };
        ctx.recorder.step(key);
        await runCoreTurn({
          sessionId: `desktop-open-site-${ctx.seed}-${key}`, messages: [{ role: 'user', content: line }], userText: line,
          tools: extra.withEls ? [browser, search, els] : [browser, search], initialProvider: provider, signal: new AbortController().signal,
          dispatchTool: async (name, args) => {
            if (name === 'WebSearch') { searchCalls++; return { results: [] }; }
            if (name === 'ElsControl') return { ok: true };
            return surface.dispatch(name, args, { cwd: ctx.universeRoot, signal: new AbortController().signal });
          },
        }, {
          stallSeat: extra.seat ?? null,
          ...(extra.skipResearch ? { researchRouteOverride: { decision: 'skipped' as const, by: 'structured' as const, reason: 'local-only' as const } } : {}),
          researchQuestionLadderRunner: async () => { ladder++; throw new Error('research route entered'); },
          runResearch: async () => { ladder++; return { ok: true, output: '' }; },
        }).catch(() => undefined);
        const sent = bodies.slice(before);
        const row = { key, line, ladder, search: searchCalls, firstCallOffered, shows: sent.map(b => b.show ?? null), urls: sent.map(b => b.url) };
        ctx.recorder.event('desktop-open-site.turn', row);
        return row;
      };
      // 1 · the three person-asked opens.
      for (const { line, url, show } of OPEN_LINES) {
        const row = await turn(`open:${line}`, line, [show ? { url, show } : url]);
        if (row.ladder !== 0) failures.push(`${line}: research route entered`);
        if (row.search !== 0) failures.push(`${line}: web search called`);
        if (row.firstCallOffered !== true) failures.push(`${line}: desktop_browser_open not offered on the first call`);
        if (JSON.stringify(row.shows) !== '[true]') failures.push(`${line}: side browser not asked to open (${JSON.stringify(row.shows)})`);
      }
      // 2 · same turn, a second (agent) open: only the asked page is shown.
      {
        const row = await turn('open-then-agent-open', 'apple.com 사이트 열어줘', ['apple.com', 'https://www.apple.com/newsroom/']);
        if (JSON.stringify(row.shows) !== '[true,null]') failures.push(`multiple opens: expected only the first shown, got ${JSON.stringify(row.shows)}`);
      }
      // 2b · an agent open on another site first, then the asked site: only the asked site is shown.
      {
        const row = await turn('other-then-asked', 'apple.com 사이트 열어줘', ['https://www.google.com/search?q=apple', 'apple.com']);
        if (JSON.stringify(row.shows) !== '[null,true]') failures.push(`other site first: expected only the asked site shown, got ${JSON.stringify(row.shows)}`);
      }
      // 2c · a line without a named site: the core shows nothing by itself — the search step and a lookup page stay unseen;
      //      only the page the model marks (show) opens.
      {
        const row = await turn('search-then-site', '애플 홈페이지 보여줘', ['https://www.google.com/search?q=애플 홈페이지', 'https://example.com/', { url: 'https://www.apple.com/kr/', show: true }]);
        if (JSON.stringify(row.shows) !== '[null,null,true]') failures.push(`unnamed site: expected only the marked page shown, got ${JSON.stringify(row.shows)}`);
      }
      // 3 · a coordinator seat with an orchestration tool (another skip reason wins first): still pinned and shown.
      {
        const row = await turn('coordinator-open', 'apple.com 사이트 열어줘', ['apple.com'], { seat: 'OP', withEls: true });
        if (row.firstCallOffered !== true) failures.push('coordinator seat: desktop_browser_open not offered on the first call');
        if (JSON.stringify(row.shows) !== '[true]') failures.push(`coordinator seat: side browser not asked to open (${JSON.stringify(row.shows)})`);
      }
      // 4 · a lookup: research route as before …
      {
        const row = await turn('lookup-route', LOOKUP_LINE, []);
        if (row.ladder === 0) failures.push('lookup: research route no longer entered');
      }
      // … and an agent open on that line through the real tool loop reaches the bridge without show (stays unseen).
      {
        const row = await turn('lookup-agent-open', LOOKUP_LINE, ['https://www.apple.com/newsroom/'], { skipResearch: true });
        if (JSON.stringify(row.shows) !== '[null]') failures.push(`lookup: an agent open would reveal the side browser (${JSON.stringify(row.shows)})`);
      }
    } finally {
      setDesktopBrowserDeps(null);
    }
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0]! } : { ok: true };
  },
}];
