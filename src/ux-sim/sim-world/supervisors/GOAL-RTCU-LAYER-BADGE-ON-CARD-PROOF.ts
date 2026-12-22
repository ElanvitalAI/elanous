import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createScreenChatGate } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { runOutputFirstCard, renderOutputCard } from '../../../rtcu/output-first-card.js';
import type { LayerCounts } from '../../../rtcu/output-card-types.js';
import { providerFor } from '../desktop/GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-LAYER-BADGE-ON-CARD-PROOF',
  title: 'Layer evidence reaches the live chat card, including fallback and partial runs',
  async run(ctx) {
    try {
      const { createElement } = requirePwa('react');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const component = '../../../../apps/pwa/src/components/chat/blocks/OutputCardView.tsx';
      const { OutputCardView } = await import(new URL(component, import.meta.url).href);
      for (const blocked of [false, true]) {
        const calls: string[] = [];
        const provider = createComputerUseProvider({
          recipe: { name: 'layer-fixture', description: 'Layer card fixture', requiredStateKeys: [], questions: {}, steps: [
            { layer: 'dom', target: { 'data-el': 'save' } },
            { layer: 'dom', target: { 'data-el': 'missing' } },
            { layer: 'screen', target: 'finish' },
          ] },
          click: async target => { calls.push(target); return target === 'missing' ? 'missing' : 'clicked'; },
          screen: async target => { calls.push(target); return blocked && target === 'finish' ? 'blocked' : 'done'; },
        });
        const gate = createScreenChatGate({
          consent: { granted: () => true, grant() {} },
          providers: { screen: 'fixture screen', voice: 'fixture voice' },
          ask: async () => true, confirm: async () => true, emit() {},
          run: (instruction, control) => runOutputFirstCard(instruction,
            { graph: 'layer-card', run: `${ctx.seed}-${blocked}`, node: 'hand' }, {
              ...control, focus: { current: () => 'document' },
              provider: context => provider({ ...context, input: { recipe: 'layer-fixture' } }),
            }),
        });
        const result = await gate.submit({ text: ':screen Notes: save the document', via: 'text' });
        assert.equal(result.state, 'card');
        if (result.state !== 'card') throw new Error('Missing card');
        const card = result.card;
        assert.equal(card.status, blocked ? 'needs-human' : 'done');
        assert.deepEqual(calls, ['save', 'missing', 'missing', 'finish']);
        assert.deepEqual(card.evidence.layerCounts, { api: 0, dom: 1, a11y: 0, screen: blocked ? 1 : 2 });
        const row = blocked ? 'api 0 · dom 1 · a11y 0 · screen 1' : 'api 0 · dom 1 · a11y 0 · screen 2';
        const html: string = renderToStaticMarkup(createElement(OutputCardView, { card }));
        assert.ok(html.includes('data-output-card-layers'));
        assert.ok(html.includes(row));
        assert.ok(renderOutputCard(card).includes(row));
        // Other providers can report all four layers; the renderer must preserve unequal counts.
        const mixed = { ...card, evidence: { ...card.evidence, layerCounts: { api: 2, dom: 3, a11y: 4, screen: 1 } } };
        assert.ok(renderToStaticMarkup(createElement(OutputCardView, { card: mixed })).includes('api 2 · dom 3 · a11y 4 · screen 1'));
        const legacy = { ...card, evidence: { ...card.evidence, layerCounts: undefined } };
        assert.ok(renderToStaticMarkup(createElement(OutputCardView, { card: legacy })).includes('Layers: unavailable'));
        const invalid = { ...card, evidence: { ...card.evidence,
          layerCounts: { api: -1, dom: NaN, a11y: 1.5, screen: Infinity } as LayerCounts } };
        assert.ok(renderToStaticMarkup(createElement(OutputCardView, { card: invalid })).includes('api ? · dom ? · a11y ? · screen ?'));
        ctx.recorder.event('rtcu.layer-card', { blocked, row });
      }
      const { provider } = providerFor('ok', 'Notes');
      const native = await runOutputFirstCard({ say: 'save', app: 'Notes' },
        { graph: 'layer-card', run: `${ctx.seed}-native`, node: 'hand' },
        { provider, focus: { current: () => 'document' } });
      assert.equal(native.status, 'done');
      assert.ok(native.evidence.layerCounts!.screen > 0);
      assert.equal(native.evidence.layerCounts!.screen, native.evidence.steps);
      return { ok: true };
    } catch (error) { return simWorldFailure('Layer card evidence failed', String(error)); }
  },
}];
