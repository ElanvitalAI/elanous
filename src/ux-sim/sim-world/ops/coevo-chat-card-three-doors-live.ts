// COEVO-CHAT-CARD-THREE-DOORS-LIVE — One chat result card opens live Recipe, Weave, and Video destinations.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { chatSurface } from '../desktop/coevo-chat-card-three-doors.js';
import { fakeDesktop, providerFor } from '../desktop/GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COEVO-CHAT-CARD-THREE-DOORS-LIVE',
    title: 'One chat result card opens live Recipe, Weave, and Video destinations',
    async run(ctx) {
      const runId = `coevo-live-${ctx.seed}`;
      const { focus } = fakeDesktop();
      const chatSide = await chatSurface(ctx.universeRoot);
      try {
        const card = await runOutputFirstCard(
          { say: 'Format the heading', app: 'Notes' },
          { graph: 'chat', run: runId, node: 'hand' },
          { focus, provider: providerFor('ok', 'Notes').provider },
        );
        assert.equal(card.status, 'done');
        assert.deepEqual(card.buttons.map(b => [b.door, b.label, b.disabled]), [
          ['recipe', 'Save as recipe', false],
          ['weave', 'Open in Weave', false],
          ['video', 'Make video', false],
        ]);

        const { act } = requirePwa('react-test-renderer');
        const shown = await chatSide.show(card);
        const textOf = (node: unknown): string => Array.isArray(node) ? node.map(textOf).join('') : String(node ?? '');

        // 1. Recipe door -> opens Recipe destination with the saved recipe draft.
        await shown.click('recipe');
        const recipeDest = shown.view.findByProps({ 'data-output-card-destination': 'recipe' });
        assert.equal(recipeDest.props['data-run-id'], runId);
        assert.match(textOf(recipeDest.findByProps({ 'data-door-recipe-goal': true }).props.children), /Format the heading/);
        assert.match(textOf(recipeDest.findByProps({ 'data-door-recipe-app': true }).props.children), /Notes/);
        assert.match(textOf(recipeDest.findByProps({ 'data-door-recipe-source': true }).props.children), new RegExp(`chat / ${runId} / hand`));
        assert.match(textOf(recipeDest.findByProps({ 'data-door-recipe-replay': true }).props.children), /elanous:\/\/rtcu-replay/);
        await act(async () => {
          recipeDest.findByProps({ type: 'button', children: 'Close' }).props.onClick();
        });
        assert.equal(shown.view.findAllByProps({ 'data-output-card-destination': 'recipe' }).length, 0);

        // 2. Weave door -> opens Weave destination with the graph draft and Weave editor link.
        await shown.click('weave');
        const weaveDest = shown.view.findByProps({ 'data-output-card-destination': 'weave' });
        assert.equal(weaveDest.props['data-run-id'], runId);
        assert.match(textOf(weaveDest.findByProps({ 'data-door-weave-graph': true }).props.children), /screen-recipe.*Format the heading/);
        assert.match(textOf(weaveDest.findByProps({ 'data-door-weave-entry': true }).props.children), /preview/);
        assert.match(textOf(weaveDest.findByProps({ 'data-door-weave-node': 'preview' }).props.children), /Notes.*Format the heading/);
        assert.equal(weaveDest.findByProps({ 'data-output-card-weave-editor': true }).props.href, '/app/editor/?mode=workflow');
        await act(async () => { weaveDest.props.onKeyDown({ key: 'Escape' }); });
        assert.equal(shown.view.findAllByProps({ 'data-output-card-destination': 'weave' }).length, 0);

        // 3. Video door -> opens Video destination with the storyboard shotlist.
        await shown.click('video');
        const videoDest = shown.view.findByProps({ 'data-output-card-destination': 'video' });
        assert.equal(videoDest.props['data-run-id'], runId);
        assert.match(textOf(videoDest.findByProps({ 'data-door-video-brief': true }).props.children), /Format the heading.*\d+s.*16:9/);
        assert.match(textOf(videoDest.findByProps({ 'data-door-video-shot': 'screen' }).props.children), /Notes — Format the heading/);

        // Blocked card: all three doors stay disabled and open no destination.
        const blocked = await runOutputFirstCard(
          { say: 'Format the heading', app: 'Notes' },
          { graph: 'chat', run: `${runId}-blocked`, node: 'hand' },
          { focus, provider: providerFor('offline', 'Notes').provider },
        );
        assert.equal(blocked.status, 'failed');
        const drawnBlocked = await chatSide.show(blocked);
        for (const door of ['recipe', 'weave', 'video'] as const) {
          assert.equal(drawnBlocked.door(door).props.disabled, true);
        }
        assert.equal(drawnBlocked.view.findAllByProps({ 'data-output-card-destination': true }).length, 0);

        ctx.recorder.event('coevo.three-doors.live', { runId, recipe: 1, weave: 1, video: 1 });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('Three doors live destination mismatch', String(error));
      } finally {
        await chatSide.close();
      }
    },
  },
];
