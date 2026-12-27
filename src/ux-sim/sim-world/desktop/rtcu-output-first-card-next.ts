// RTCU-OUTPUT-FIRST-CARD-NEXT: synthetic chat/voice at the live gate, real provider and card renderer.
// Observe emitted cards; judge count/evidence/link/focus; hand failures back with one human action.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createScreenChatGate, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { outputCardFromToolOutput } from '../../../../apps/pwa/src/lib/output-card.js';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { fakeDesktop, providerFor } from './GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-OUTPUT-FIRST-CARD-NEXT',
  title: 'Result first, evidence and one process link; ambient voice runs nothing',
  async run(ctx) {
    try {
      const { createElement } = requirePwa('react');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const component = '../../../../apps/pwa/src/components/chat/blocks/OutputCardView.tsx';
      const { OutputCardView } = await import(new URL(component, import.meta.url).href);
      for (const via of ['text', 'voice'] as const) {
        for (const wiring of ['ok', 'offline', 'no-key'] as const) {
          const events: ScreenChatEvent[] = [];
          let runs = 0;
          const desktop = fakeDesktop();
          const { provider, key } = providerFor(wiring, 'Notes');
          const gate = createScreenChatGate({
            consent: { granted: () => true, grant() {} },
            providers: { screen: 'configured screen service', voice: 'on-device speech' },
            ask: async () => true, confirm: async () => true, emit: e => events.push(e),
            run: (instruction, control) => {
              runs++;
              // Even a runner's first progress event must not leak a tool call into chat.
              control.onProgress('click private-tool-argument');
              return runOutputFirstCard(instruction,
                { graph: 'output-next', run: `${ctx.seed}-${via}-${wiring}`, node: 'hand' },
                { provider, focus: desktop.focus, ...control });
            },
          });
          for (const text of ['Notes: make a note', 'make a note', ':screen   : make a note']) {
            assert.equal((await gate.submit({ text, via: 'voice' })).state, 'ignored');
          }
          assert.equal(runs, 0);
          assert.equal(events.length, 0);
          assert.equal(gate.overlayExpanded(), false);
          const result = await gate.submit({ text: ':screen Notes: make a note', via });
          assert.equal(result.state, 'card');
          if (result.state !== 'card') throw new Error('Missing card');
          assert.equal(runs, 1);
          assert.equal(events.filter(e => e.type === 'card').length, 1);
          assert.deepEqual(events.filter(e => e.type === 'thinking'), [{ type: 'thinking', line: 'Thinking…' }]);
          const card = result.card;
          assert.equal(card.status, wiring === 'ok' ? 'done' : wiring === 'offline' ? 'failed' : 'needs-human');
          assert.equal(card.focus.changed, false);
          assert.equal(gate.overlayExpanded(), false);
          if (wiring !== 'ok') assert.ok(card.blocked?.humanAction);
          else assert.ok(card.evidence.frameHashes.length);
          assert.equal(outputCardFromToolOutput({ card }), card);
          assert.equal(outputCardFromToolOutput({ ...card, evidence: undefined }), null);
          const html: string = renderToStaticMarkup(createElement(OutputCardView, { card }));
          assert.equal((html.match(/data-elanous-output-card=/g) ?? []).length, 1);
          assert.equal((html.match(/data-output-card-replay=/g) ?? []).length, 1);
          assert.ok(html.indexOf('data-output-card-result') < html.indexOf('data-output-card-evidence'));
          assert.ok(html.includes(`Evidence: ${card.evidence.frameHashes.length} frames`));
          assert.ok(html.includes('View process'));
          const resultMatch = html.match(/<div\b[^>]*\bdata-output-card-result\b[^>]*>([^<]+)<\/div>/);
          const renderedResult = resultMatch?.[1] ?? '';
          assert.equal(
            renderedResult,
            card.result,
            `Expected rendered card result "${card.result}", got "${renderedResult}"`,
          );
          if (wiring === 'ok') {
            assert.ok(
              renderedResult.startsWith('Planned ') && renderedResult.includes('in Notes (preview; no screen input).'),
              `Expected preview result text for Notes, got "${renderedResult}"`,
            );
          } else {
            const expectedPrefix = wiring === 'offline' ? 'Failed — ' : 'Needs your help — ';
            assert.ok(
              renderedResult.startsWith(expectedPrefix),
              `Expected result starting with "${expectedPrefix}", got "${renderedResult}"`,
            );
          }
          const replayMatch = html.match(/<(?:button|a)\b[^>]*\bdata-output-card-replay\b[^>]*>([^<]+)<\/(?:button|a)>/);
          const renderedReplayLabel = replayMatch?.[1] ?? '';
          assert.equal(
            renderedReplayLabel,
            'View process',
            `Expected recording link label "View process", got "${renderedReplayLabel}"`,
          );
          const link = new URL(card.replay.href);
          assert.equal(link.searchParams.get('run'), card.ref.run);
          assert.equal(link.searchParams.get('graph'), card.ref.graph);
          assert.equal(link.searchParams.get('node'), 'hand');
          assert.ok(!html.includes('private-tool-argument') && !html.includes(key));
          ctx.recorder.event('rtcu.output-first-card-next', { via, wiring, cards: 1, links: 1, status: card.status });
        }
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Output-first card contract failed', String(error));
    }
  },
}];
