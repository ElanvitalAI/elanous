import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseShotlist } from '../../../kit/atelier-storyboard/shotlist.js';
import { renderOutputCard, runOutputFirstCard, type OutputCard } from '../../../rtcu/output-first-card.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { pushToolCards } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { ChatBlock, ChatMessage } from '../../../../apps/pwa/src/lib/chat-message-types';
import { OUTPUT_CARD_ACTION_PATH, outputCardActionBody, type OutputCardEvent } from '../../../../apps/pwa/src/lib/output-card';
import { fakeDesktop, providerFor } from './GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
interface View {
  props: Record<string, any>;
  findAllByProps(props: Record<string, unknown>): View[];
  findByProps(props: Record<string, unknown>): View;
}
interface Renderer { root: View; unmount(): void }
const owner = 'sim-owner-bearer';

/** The chat's real path: a tool answer carrying the card → the chat block (pushToolCards) → the chat message renders it
 *  (ChatMessageView → OutputCardView) → a person clicks a door or submits a correction → the card's daemon client posts
 *  through the product router (routeRequest · owner auth) → the daemon handler → the recipe ledger.
 *  Only the network listener is replaced (the client hands its request straight to the router). */
export async function chatSurface(root: string) {
  const { createElement } = requirePwa('react');
  const { act, create } = requirePwa('react-test-renderer');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const pwa = '../../../../apps/pwa/src/components/';
  const [{ ChatMessageView }, { DaemonContext }] = await Promise.all([
    import(new URL(`${pwa}chat/ChatMessage.tsx`, import.meta.url).href),
    import(new URL(`${pwa}providers/DaemonProvider.tsx`, import.meta.url).href),
  ]);
  const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
  const opts: NexusHttpServerOpts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    metaApi: { bearerToken: owner, noAuth: false }, outputCardRoot: root };
  const proxy = createDevProxyRuntimeRef();
  const post = async (path: string, body: string, auth = true) => {
    const request = new Request(`https://nexus.test.invalid${path}`, {
      method: 'POST', body, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${owner}` } : {}) },
    });
    const response = await routeRequest(request, opts, {} as Parameters<typeof routeRequest>[2], null, proxy);
    return response ?? new Response(null, { status: 404 });
  };
  const posts: number[] = [];
  /** Doors whose request never reaches the daemon (the connection is lost on the way). */
  const lost = new Set<string>();
  const client = {
    async fetchJson(path: string, init: RequestInit) {
      const { event } = JSON.parse(String(init.body)) as { event: OutputCardEvent };
      if ('door' in event && lost.has(event.door)) throw new Error('The connection was lost');
      const response = await post(path, String(init.body));
      posts.push(response.status);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
  };
  const trees: Renderer[] = [];
  return {
    posts,
    lost,
    /** The tool answer reaches the chat and the assistant message draws its card. */
    async show(card: OutputCard) {
      const blocks: ChatBlock[] = [];
      pushToolCards(blocks, { content: [{ type: 'text', text: JSON.stringify(card) }] });
      const message: ChatMessage = { id: `m-${card.ref.run}`, role: 'assistant', text: '', timestamp: 0, blocks } as ChatMessage;
      let tree!: Renderer;
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: { client } }, createElement(ChatMessageView, { message })));
      });
      trees.push(tree);
      const views = tree.root.findAllByProps({ 'data-elanous-output-card': true });
      assert.equal(views.length, 1, `expected exactly one output-card view, observed ${views.length}`);
      const [view] = views;
      if (!view) throw new Error('the chat message did not draw the result card');
      return {
        view,
        door: (door: string) => view.findByProps({ 'data-output-card-door': door }),
        async click(door: string) { await act(async () => { await view.findByProps({ 'data-output-card-door': door }).props.onClick(); }); },
        async correct(text: string) {
          await act(async () => { view.findByProps({ 'aria-label': 'Correction' }).props.onChange({ target: { value: text } }); });
          await act(async () => { await view.findByProps({ 'data-output-card-correction': true }).props.onSubmit({ preventDefault() {} }); });
        },
      };
    },
    /** A request no card would send (wrong run · forged buttons · no credential). */
    async raw(card: OutputCard, event: OutputCardEvent, auth = true) {
      return (await post(OUTPUT_CARD_ACTION_PATH, outputCardActionBody(card, event), auth)).status;
    },
    async close() { for (const tree of trees) await act(async () => tree.unmount()); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-CHAT-CARD-THREE-DOORS',
  title: 'One result card opens recipe, weave and video and records feedback',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { focus } = fakeDesktop();
    const make = (wiring: 'ok' | 'offline' | 'no-key', run: string) =>
      runOutputFirstCard({ say: 'Format the heading', app: 'Notes' },
        { graph: 'chat', run, node: 'hand' }, { focus, provider: providerFor(wiring, 'Notes').provider });
    const chatSide = await chatSurface(root);
    try {
      const card = await make('ok', 'chat-42');
      assert.equal(card.status, 'done');
      assert.deepEqual(card.buttons.map(b => [b.door, b.label, b.runId, b.disabled]), [
        ['recipe', 'Save as recipe', 'chat-42', false],
        ['weave', 'Open in Weave', 'chat-42', false],
        ['video', 'Make video', 'chat-42', false],
      ]);
      const chat = renderOutputCard(card);
      assert.match(chat, /\[Save as recipe\] \[Open in Weave\] \[Make video\]/);
      assert.doesNotMatch(chat, /click 12 34/);
      assert.ok(card.evidence.frameHashes.length > 0);
      for (const hash of card.evidence.frameHashes) assert.ok(!chat.includes(hash));

      const shown = await chatSide.show(card);
      assert.equal(shown.view.props['data-run-id'], 'chat-42');
      for (const button of card.buttons) {
        assert.equal(shown.door(button.door).props.disabled, false);
        await shown.click(button.door);
        assert.equal(shown.door(button.door).props['data-saved'], 'true');
        await shown.click(button.door); // a second click keeps the same rows
      }
      assert.deepEqual(chatSide.posts, [200, 200, 200, 200, 200, 200]);
      assert.equal(await chatSide.raw(card, { door: 'recipe', runId: 'chat-42' }, false), 401);
      assert.equal(await chatSide.raw(card, { door: 'recipe', runId: 'other' }), 409);
      for (const [wiring, status] of [['offline', 'failed'], ['no-key', 'needs-human']] as const) {
        const blocked = await make(wiring, wiring);
        assert.equal(blocked.status, status);
        const drawn = await chatSide.show(blocked);
        assert.equal(drawn.door('recipe').props.disabled, true);
        // A client that re-enables the door is refused: the daemon re-derives the buttons from status.
        const forged = { ...blocked, buttons: blocked.buttons.map(b => ({ ...b, disabled: false })) };
        assert.equal(await chatSide.raw(forged, { door: 'recipe', runId: wiring }), 409);
        // A blocked card takes no correction: the box is closed and a direct request is refused.
        assert.equal(drawn.view.findByProps({ 'aria-label': 'Correction' }).props.disabled, true);
        assert.equal(await chatSide.raw(blocked, { correction: 'Try again' }), 409);
      }
      const db = new Database(join(root, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = () => db.query<{ graph: string; run_id: string; node: string; kind: string; payload: string }, []>(
          'SELECT * FROM recipe_ledger ORDER BY rowid').all();
        assert.deepEqual(rows().map(row => row.kind), ['recipe', 'promotion', 'weave', 'video']);
        await shown.correct('Use the second heading');
        assert.equal(chatSide.posts.at(-1), 200);
        assert.equal(shown.view.findByProps({ 'aria-label': 'Correction' }).props.value, '');
        const records = rows();
        assert.deepEqual(records.map(row => row.kind), ['recipe', 'promotion', 'weave', 'video', 'repair']);
        for (const row of records) assert.deepEqual([row.graph, row.run_id, row.node], ['chat', 'chat-42', 'hand']);
        const [recipe, promotion, weave, video, repair] = records.map(row => JSON.parse(row.payload));
        assert.deepEqual([recipe.goal, recipe.target_app, recipe.source.run], ['Format the heading', 'Notes', 'chat-42']);
        assert.deepEqual(weave.nodes, [{ id: 'preview', type: 'computer-use', requires: 'computer-use.run@1',
          with: { goal: 'Format the heading', target_app: 'Notes', irreversible: [] } }]);
        assert.equal(weave.entry, 'preview');
        assert.equal(parseShotlist(video).ok, true);
        assert.equal(video.scenes[0].shots[0].action, 'Notes — Format the heading');
        assert.deepEqual([promotion, repair], [{ door: 'recipe' }, { correction: 'Use the second heading' }]);
        ctx.recorder.event('rtcu.card.ledger', { rows: records.map(({ run_id, kind }) => ({ run_id, kind })) });
      } finally {
        db.close();
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Card or ledger mismatch', String(error));
    } finally {
      await chatSide.close();
    }
  },
}];
