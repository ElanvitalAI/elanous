// FU-CHAT-DRAWS-SECOND-ROAD — the SSE /v1/prompt/stream path, with a scripted brain and the real daemon turn.
import { spyOn } from 'bun:test';
import { join } from 'node:path';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { resolveTurnRoutePin } from '../../../plugins/core/turn-route-pin.js';
import { PAGE_DRAFTS, pageDraftOf, pickedDraftLine } from '../../../design/page-drafts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pageBlock = (title: string): string => `A page for ${title}.\n\n\`\`\`html-page\n<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>\n\`\`\``;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-CHAT-DRAWS-SECOND-ROAD',
    title: 'SSE drawing rules persist through picked-draft page turns',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      const surface = toolSurface('webterm');
      const allToolNames = surface.specs.map((spec) => spec.name).sort();
      const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chat-history') });
      const turns: Array<{ line: string; system: string; tools: readonly string[]; text: string; status: number }> = [];
      const draft = pageDraftOf({
        theme: 'sand',
        first: Object.keys(PAGE_DRAFTS.first)[0]!,
        picture: Object.keys(PAGE_DRAFTS.pictures)[0]!,
        title: 'Sand',
      });
      if (!draft) return simWorldFailure('draft fixture unavailable', 'draft fixture unavailable');
      const picked = pickedDraftLine('Calm sand', draft, 'cafe website', false);
      let brainTurn = 0;
      const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
        brainTurn += 1;
        const line = String(turn.messages.filter((message) => message.role === 'user').at(-1)?.content ?? '');
        const system = turn.messages.filter((message) => message.role === 'system').map((message) => String(message.content)).join('\n\n');
        const names = turn.tools.map((spec) => spec.name).sort();
        const text = brainTurn === 1
          ? 'Choose a page design.'
          : brainTurn === 2 || brainTurn === 3
            ? pageBlock(brainTurn === 2 ? 'Sand' : 'Shorter Sand')
            : 'A regular answer.';
        turns.push({ line, system, tools: names, text, status: 0 });
        turn.callbacks?.onText?.(text, text);
        turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: text }]);
        return { stopReason: 'end_turn', finalText: text };
      });
      const request = async (sessionId: string, userText: string, chatWidgets: boolean): Promise<{ status: number; events: string[]; body: string }> => {
        const response = await handlePromptStreamPost(new Request('http://localhost/v1/prompt/stream', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, userText, chatWidgets }),
        }), { noAuth: true, history, toolSurface: surface, toolCwd: ctx.universeRoot });
        const body = await response.text();
        return {
          status: response.status,
          events: body.split('\n').filter((line) => line.startsWith('event: ')).map((line) => line.slice(7)),
          body,
        };
      };
      const fail = (check: string, observed: unknown, expected: unknown) => {
        ctx.recorder.event('check', { check, observed, expected, seed: ctx.seed });
        return simWorldFailure(`${check}: observed ${JSON.stringify(observed)}; expected ${JSON.stringify(expected)}`, `${check} failed`);
      };
      try {
        const first = await request(`draw-chat-${ctx.seed}`, 'Show me three cafe page drafts.', true);
        const second = await request(`draw-chat-${ctx.seed}`, picked, true);
        const third = await request(`draw-chat-${ctx.seed}`, 'Make the title shorter.', true);
        for (const [name, response] of [['drafts', first], ['picked page', second], ['title change', third]] as const) {
          if (response.status !== 200 || !response.events.includes('turn-end')) return fail(`U1 ${name} SSE completion`, { status: response.status, events: response.events }, { status: 200, event: 'turn-end' });
        }
        const drawingTurns = turns.slice(0, 3);
        if (drawingTurns.length !== 3) return fail('U1 three scripted SSE turns', drawingTurns.length, 3);
        const drawingRuleMarkers = [
          '[What this chat can draw]',
          'ONE fenced ```csv block',
          'ONE fenced ```html-page block',
          'Numbers to see as a chart:',
        ] as const;
        const includesDrawingRules = drawingTurns.map((turn) => drawingRuleMarkers.every((marker) => turn.system.includes(marker)));
        if (includesDrawingRules.some((value) => !value)) return fail('C1 drawing rules on all three turns', includesDrawingRules, [true, true, true]);
        if (!drawingTurns[1]!.system.includes('[This answer]') || !drawingTurns[1]!.system.includes('data-kit="sand"')) {
          return fail('C1 picked-turn page guide', drawingTurns[1]!.system, '[This answer] and data-kit="sand"');
        }
        if (!drawingTurns[2]!.system.includes('[The page of this chat]') || !drawingTurns[2]!.system.includes('keep all the rest')) {
          return fail('C1 later page-change guide', drawingTurns[2]!.system, '[The page of this chat] and keep all the rest');
        }
        const pickedTools = drawingTurns[1]!.tools;
        if (pickedTools.includes('app_build')) return fail('C2 picked draft excludes app_build', pickedTools, 'app_build absent');
        const pickedBlocks = (drawingTurns[1]!.text.match(/```html-page\b/g) ?? []).length;
        if (pickedBlocks !== 1) return fail('C2 picked draft emits exactly one html-page block', pickedBlocks, 1);
        if (!drawingTurns[1]!.text.trimEnd().endsWith('```')) return fail('C2 picked draft ends with html-page block', drawingTurns[1]!.text, 'closing html-page fence at end');
        if (!drawingTurns[1]!.text.includes('<!doctype html><html><head><title>Sand</title>')) return fail('C2 picked page body', drawingTurns[1]!.text, '<!doctype html><html><head><title>Sand</title>');

        const beforeNoWidgets = turns.length;
        const ordinary = await request(`plain-chat-${ctx.seed}`, 'Hello.', false);
        if (ordinary.status !== 200 || !ordinary.events.includes('turn-end')) return fail('E1 ordinary SSE completion', { status: ordinary.status, events: ordinary.events }, { status: 200, event: 'turn-end' });
        const plainTurn = turns[beforeNoWidgets]!;
        if (!plainTurn || plainTurn.system.includes('[What this chat can draw]')) return fail('E1 non-widget client has no drawing instructions', plainTurn?.system, 'drawing instructions absent');
        if (JSON.stringify(plainTurn.tools) !== JSON.stringify(allToolNames)) return fail('E1 non-widget client keeps every tool', plainTurn?.tools, allToolNames);

        const beforeApp = turns.length;
        const app = await request(`app-chat-${ctx.seed}`, '예약 앱 만들어 줘', true);
        if (app.status !== 200 || !app.events.includes('turn-end')) return fail('E2 app SSE completion', { status: app.status, events: app.events }, { status: 200, event: 'turn-end' });
        const appTurn = turns[beforeApp]!;
        if (!appTurn || !appTurn.tools.includes('app_build')) return fail('E2 app request retains app_build', appTurn?.tools, 'app_build present');
        if (resolveTurnRoutePin('예약 앱 만들어 줘', surface.specs)?.tool.name !== 'app_build') {
          return fail('E2 app request route pin', resolveTurnRoutePin('예약 앱 만들어 줘', surface.specs)?.tool.name, 'app_build');
        }
        ctx.recorder.event('flow-complete', { seed: ctx.seed, turns: turns.length, checks: ['C1', 'C2', 'E1', 'E2', 'U1'] });
        return { ok: true };
      } finally {
        brain.mockRestore();
      }
    },
  },
];
