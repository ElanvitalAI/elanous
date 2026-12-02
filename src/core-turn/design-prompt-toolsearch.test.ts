// ELN-DESIGN-PROMPT-TOOLSEARCH-DROP (0.4.7 P1) —
// Regression & structural enforcement tests:
//   1. Prompts containing «설계» / «design» / «분석» (including exact reproduction `SCENE5-GCP 티켓팅 설계 GCP 확장안`)
//      keep `ToolSearch` active so deferred plugin routes (`gcp_architect_expand`) hydrate and dispatch with 0 INVALID TOOL.
//   2. Structural enforcement: generic search/skill tools (`WebSearch`, `OmniSearch`, `WebFetch`, `skill_exec`) stay
//      excluded from the active pool, are filtered out of `ToolSearch` hydration, and are refused if dispatched directly.
//   3. Failure path: when `ToolSearch` returns an error response, `gcp_architect_expand` is never hydrated and the turn
//      records the ToolSearch failure cleanly.
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import * as llmModule from '../llm.js';
import { debug } from '../debug/log.js';
import * as deferredModule from '../session-runtime/tier-flip.js';
const applyDeferredToolsActual = deferredModule.applyDeferredTools;
import { isToolSearchCall, routeToolSearch } from '../skills/tools/tool-search-route.js';
import { HYDRATED_TOOLS_KEY, TOOL_SEARCH_NAME } from '../skills/tools/tool-search-spec.js';
import { runCoreTurn } from './run-core-turn.js';

afterEach(() => mock.restore());

const readTool: LLMToolSpec = {
  name: 'Read',
  description: 'Read a file',
  parameters: { type: 'object', properties: { path: { type: 'string' } } },
};
const webSearchTool: LLMToolSpec = {
  name: 'WebSearch',
  description: 'Search the web',
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
};
const omniSearchTool: LLMToolSpec = {
  name: 'OmniSearch',
  description: 'Omni web search',
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
};
const gcpExpandRouteTool: LLMToolSpec = {
  name: 'gcp_architect_expand',
  description: 'GCP 확장 설계 그래프 실행 (티켓팅 GCP 확장안)',
  parameters: { type: 'object', properties: { ticketDesignPath: { type: 'string' } }, required: ['ticketDesignPath'] },
  pluginId: 'elanous-gcp-architect',
  route: {
    triggers: ['GCP 확장안', 'GCP 확장 설계'],
    examples: ['SCENE5-GCP 티켓팅 설계 GCP 확장안'],
    sideEffects: 'external',
    risk: 'medium',
    cost: 'spends-llm',
    requiresConfirm: true,
  },
};

describe('ELN-DESIGN-PROMPT-TOOLSEARCH-DROP', () => {
  test('keeps ToolSearch active on «설계» prompts, hydrates gcp_architect_expand without INVALID TOOL, and dispatches it', async () => {
    const prompts = [
      'SCENE5-GCP 티켓팅 설계 GCP 확장안',
      '티켓팅 아키텍처 설계안 바탕으로 GCP 확장안 검토해줘',
      'Design a GCP expansion plan for ticketing',
    ];
    for (const userText of prompts) {
      mock.restore();
      spyOn(deferredModule, 'applyDeferredTools').mockImplementation((messages, tools, opts) =>
        applyDeferredToolsActual(messages, tools, { ...opts, enabled: true }));

      const pool: LLMToolSpec[] = [readTool, webSearchTool, omniSearchTool, gcpExpandRouteTool];
      const activeToolNamesByCall: string[][] = [];
      const dispatchedCalls: Array<{ name: string; args: Record<string, unknown>; result: unknown }> = [];

      spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers, options) => {
        const active = [...(options?.tools ?? [])];
        activeToolNamesByCall.push(active.map(t => t.name));
        // Step 1: verify ToolSearch is callable (not dropped) and call it to hydrate gcp_architect_expand.
        expect(active.some(t => t.name === TOOL_SEARCH_NAME)).toBe(true);
        expect(active.some(t => t.name === 'WebSearch')).toBe(false);
        expect(active.some(t => t.name === 'OmniSearch')).toBe(false);

        const searchResult = await handlers.dispatchTool(TOOL_SEARCH_NAME, { query: 'route:GCP 확장안' });
        dispatchedCalls.push({ name: TOOL_SEARCH_NAME, args: { query: 'route:GCP 확장안' }, result: searchResult });
        const hydrated = (searchResult as Record<string, unknown>)[HYDRATED_TOOLS_KEY] as LLMToolSpec[] | undefined;
        expect(Array.isArray(hydrated)).toBe(true);
        expect(hydrated?.some(t => t.name === 'gcp_architect_expand')).toBe(true);
        for (const spec of hydrated ?? []) active.push(spec);

        // Step 2: dispatch hydrated gcp_architect_expand cleanly (zero INVALID TOOL).
        expect(active.some(t => t.name === 'gcp_architect_expand')).toBe(true);
        const expandResult = await handlers.dispatchTool('gcp_architect_expand', { ticketDesignPath: '/tmp/ticket-design.json' });
        dispatchedCalls.push({ name: 'gcp_architect_expand', args: { ticketDesignPath: '/tmp/ticket-design.json' }, result: expandResult });
        return 'GCP expansion proposal ready';
      });

      const res = await runCoreTurn({
        sessionId: 'design-prompt-toolsearch-repro',
        userText,
        messages: [{ role: 'user', content: userText }],
        tools: pool,
        signal: new AbortController().signal,
        dispatchTool: async (name, args) => {
          if (isToolSearchCall(name)) return routeToolSearch(args, pool, { surface: 'tui-next' });
          if (name === 'gcp_architect_expand') return { status: 'done', graphId: 'gcp-architect-expand', args };
          return { error: `INVALID TOOL: ${name}` };
        },
      }, { researchRouteOverride: { decision: 'skipped', by: 'structured', reason: 'local-only' } });

      expect(res.finalText).toBe('GCP expansion proposal ready');
      expect(dispatchedCalls.map(c => c.name)).toEqual([TOOL_SEARCH_NAME, 'gcp_architect_expand']);
      expect(JSON.stringify(dispatchedCalls[1]!.result)).not.toContain('INVALID TOOL');
      expect(dispatchedCalls[1]!.result).toMatchObject({ status: 'done', graphId: 'gcp-architect-expand' });
    }
  });

  test('structurally blocks suppressed search tools in ToolSearch hydration and direct dispatch on deep non-research turns', async () => {
    spyOn(deferredModule, 'applyDeferredTools').mockImplementation((messages, tools, opts) =>
      applyDeferredToolsActual(messages, tools, { ...opts, enabled: true }));
    const deniedEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    spyOn(debug, 'log').mockImplementation((category: string, event: string, data?: Record<string, unknown>) => {
      if (event === 'deep-bloom-toolsearch-hydration-filtered' || event === 'deep-bloom-non-research-tool-denied') {
        deniedEvents.push({ event, data: { ...(data ?? {}) } });
      }
      void category;
    });

    const pool: LLMToolSpec[] = [readTool, webSearchTool, omniSearchTool, gcpExpandRouteTool];
    let innerDispatches = 0;
    let searchResult: unknown;
    let directWebSearchResult: unknown;

    spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
      searchResult = await handlers.dispatchTool(TOOL_SEARCH_NAME, { query: 'select:WebSearch,gcp_architect_expand' });
      directWebSearchResult = await handlers.dispatchTool('WebSearch', { query: 'sneaky search' });
      return 'done';
    });

    await runCoreTurn({
      sessionId: 'design-prompt-structural-guard',
      userText: 'SCENE5-GCP 티켓팅 설계 GCP 확장안',
      messages: [{ role: 'user', content: 'SCENE5-GCP 티켓팅 설계 GCP 확장안' }],
      tools: pool,
      signal: new AbortController().signal,
      dispatchTool: async (name, args) => {
        if (isToolSearchCall(name)) {
          return {
            matched: ['WebSearch', 'gcp_architect_expand'],
            [HYDRATED_TOOLS_KEY]: [webSearchTool, gcpExpandRouteTool],
            content: 'hydrated',
          };
        }
        innerDispatches++;
        return { name, args };
      },
    }, { researchRouteOverride: { decision: 'skipped', by: 'structured', reason: 'local-only' } });

    // ToolSearch hydration stripped WebSearch structurally while keeping gcp_architect_expand.
    const bag = searchResult as Record<string, unknown>;
    expect(bag.matched).toEqual(['gcp_architect_expand']);
    expect((bag[HYDRATED_TOOLS_KEY] as LLMToolSpec[]).map(t => t.name)).toEqual(['gcp_architect_expand']);
    // Direct WebSearch dispatch was structurally refused before reaching inner dispatcher.
    expect(directWebSearchResult).toMatchObject({ error: expect.stringContaining('generic search or skill tools') });
    expect(innerDispatches).toBe(0);
    expect(deniedEvents.map(e => e.event)).toEqual([
      'deep-bloom-toolsearch-hydration-filtered',
      'deep-bloom-non-research-tool-denied',
    ]);
  });

  test('failure path: when ToolSearch fails, gcp_architect_expand is not hydrated and failure is recorded cleanly', async () => {
    spyOn(deferredModule, 'applyDeferredTools').mockImplementation((messages, tools, opts) =>
      applyDeferredToolsActual(messages, tools, { ...opts, enabled: true }));
    const dispatchDoneEvents: Array<Record<string, unknown>> = [];
    spyOn(debug, 'log').mockImplementation((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'core.turn' && event === 'dispatch-done') dispatchDoneEvents.push({ ...(data ?? {}) });
    });

    const pool: LLMToolSpec[] = [readTool, gcpExpandRouteTool];
    let hydratedNames: string[] = [];
    let toolSearchResponse: unknown;

    spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
      toolSearchResponse = await handlers.dispatchTool(TOOL_SEARCH_NAME, { query: 'route:GCP 확장안' });
      const hydrated = (toolSearchResponse as Record<string, unknown>)?.[HYDRATED_TOOLS_KEY] as LLMToolSpec[] | undefined;
      hydratedNames = (hydrated ?? []).map(t => t.name);
      return 'ToolSearch unavailable — cannot run gcp_architect_expand';
    });

    const res = await runCoreTurn({
      sessionId: 'design-prompt-toolsearch-failure',
      userText: 'SCENE5-GCP 티켓팅 설계 GCP 확장안',
      messages: [{ role: 'user', content: 'SCENE5-GCP 티켓팅 설계 GCP 확장안' }],
      tools: pool,
      signal: new AbortController().signal,
      dispatchTool: async (name) => {
        if (isToolSearchCall(name)) return { success: false, error: 'ToolSearch backend failed' };
        return { error: `INVALID TOOL: ${name}` };
      },
    }, { researchRouteOverride: { decision: 'skipped', by: 'structured', reason: 'local-only' } });

    expect(hydratedNames).toEqual([]);
    expect(toolSearchResponse).toMatchObject({ success: false, error: 'ToolSearch backend failed' });
    expect(dispatchDoneEvents).toContainEqual(expect.objectContaining({ tool: TOOL_SEARCH_NAME, success: false }));
    expect(res.finalText).toContain('ToolSearch unavailable');
  });

  test('synthesized ToolSearch passes dispatch repair check while unknown typos are still rejected', async () => {
    spyOn(deferredModule, 'applyDeferredTools').mockImplementation((messages, tools, opts) =>
      applyDeferredToolsActual(messages, tools, { ...opts, enabled: true }));

    const pool: LLMToolSpec[] = [readTool, gcpExpandRouteTool];
    let unknownResult: unknown;
    let searchMatched: unknown;

    spyOn(llmModule, 'streamLLMWithTools').mockImplementation(async (_messages, handlers) => {
      searchMatched = await handlers.dispatchTool(TOOL_SEARCH_NAME, { query: 'route:GCP 확장안' });
      unknownResult = await handlers.dispatchTool('nonexistent_mystery_tool', {});
      return 'done';
    });

    await runCoreTurn({
      sessionId: 'design-prompt-tool-repair-vs-synthesized-toolsearch',
      userText: 'SCENE5-GCP 티켓팅 설계 GCP 확장안',
      messages: [{ role: 'user', content: 'SCENE5-GCP 티켓팅 설계 GCP 확장안' }],
      tools: pool,
      signal: new AbortController().signal,
      dispatchTool: async (name, args) => {
        if (isToolSearchCall(name)) return routeToolSearch(args, pool, { surface: 'tui-next' });
        return { error: `INVALID TOOL: ${name}` };
      },
    }, { researchRouteOverride: { decision: 'skipped', by: 'structured', reason: 'local-only' } });

    expect(searchMatched).toMatchObject({ matched: ['gcp_architect_expand'] });
    expect(unknownResult).toEqual({ error: 'Unknown tool "nonexistent_mystery_tool".' });
  });
});
