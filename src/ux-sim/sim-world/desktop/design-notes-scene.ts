// LIVE-EYES-DESIGN-NOTES — a fictional person speaks about a board in the real studio and live-talk card.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createDesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { studioDoor } from '../../../../apps/pwa/src/lib/design/studio-door';
import { DesignStudio } from '../../../../apps/pwa/src/components/design/DesignStudio';
import { LiveTalk } from '../../../../apps/pwa/src/components/look/LiveTalk';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
const { parseHTML } = requirePwa('linkedom') as typeof import('../../../../apps/pwa/node_modules/linkedom');

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)); // wait-reason: the live transcript is settled after the speaker pauses
const until = async (description: string, condition: () => boolean) => { for (let i = 0; i < 400 && !condition(); i++) await wait(10); assert.ok(condition(), `expected ${description}`); }; // not-policy: test patience

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-DESIGN-NOTES', title: 'Spoken design remarks become notes at their places',
  async run(ctx) {
    const folder = join(ctx.universeRoot, `design-notes-${ctx.seed}`); mkdirSync(folder, { recursive: true });
    const store = createDesignStore({ projectRoot: folder });
    const start = applyCanvasOps(createDesignBoard({ id: 'board', projectId: 'fiction', title: 'Made-up board', updatedAt: '2026-01-01T00:00:00.000Z' }), [{ op: 'add-frame', id: 'frame', title: 'Screen', width: 400, height: 300, layers: [
      { id: 'button', kind: 'text', text: 'Button', at: { x: 10, y: 10, w: 100, h: 24 } },
      { id: 'label', kind: 'text', text: 'Label', at: { x: 10, y: 50, w: 100, h: 24 } },
      { id: 'heading', kind: 'text', text: 'Heading', at: { x: 10, y: 90, w: 100, h: 24 } },
    ] }], '2026-01-01T00:00:00.000Z').board;
    store.saveBoard(start);
    const before = JSON.stringify(start.frames), w = world(folder);
    const client = { ...w.client, fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://local${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
    const door = studioDoor(client as never, 'board'), first = await door.look(); assert.ok(first, 'expected the fictional board to open');
    const saved = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.getElementById('root')!; const root = (requirePwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client')).createRoot(host);
    try {
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: { client } as never }, createElement(DesignStudio, { board: first, door }), createElement(LiveTalk, { chat: null, onPage: false, close: () => {}, begin: w.begin }))); });
      await until('live session opened', () => w.posted.length === 1);
      w.service({ type: 'session.started' });
      const press = async (selector: string) => { const element = host.querySelector(selector); assert.ok(element, `expected ${selector} to exist`); await act(async () => { element.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }); };
      const say = async (sentence: string) => { await act(async () => { w.service({ type: 'session.input_transcript.delta', delta: sentence }); w.service({ type: 'session.output_transcript.delta', delta: 'Okay.' }); await wait(1500); }); };
      const point = async (id: string) => {
        const element = host.querySelector(`[data-el="design.studio.stage"] [data-layer-id="${id}"]`);
        assert.ok(element, `expected the drawing to contain ${id}`);
        await act(async () => { element.dispatchEvent(new Event('pointermove', { bubbles: true })); });
      };
      await point('button'); await say('The button is too small');
      await point('label'); await say('The label is hard to read');
      await point('heading'); await say('The heading is too dark');
      await until('three notes saved', () => (store.loadBoard('board')?.layerNotes?.length ?? 0) === 3);
      const notes = store.loadBoard('board')!.layerNotes!;
      assert.deepEqual(notes.map((n) => [n.frameId, n.layerId, n.text]), [['frame', 'button', 'The button is too small'], ['frame', 'label', 'The label is hard to read'], ['frame', 'heading', 'The heading is too dark']], 'C1: expected the three remarks at their selected elements');
      assert.equal(host.querySelector('[data-el="live.design-notes-count"]')?.textContent, '3', 'C1: expected the card to show a count of three');
      assert.equal(host.querySelectorAll('[data-el="live.design-notes"] li').length, 3, 'C1: expected three reviewable card entries');
      assert.equal(JSON.stringify(store.loadBoard('board')!.frames), before, 'C2: expected the board drawing to remain unchanged');
      await act(async () => { host.querySelector('[data-el="design.studio.stage"]')!.dispatchEvent(new Event('pointerout', { bubbles: true })); });
      await press('[data-el="design.studio.frame-row"]'); await say('This needs another place');
      assert.match(host.querySelector('[data-el="live.design-notes"]')?.textContent ?? '', /Select or point to a place|메모할 곳/u, 'E1: expected the card to ask for a place');
      assert.equal(store.loadBoard('board')!.layerNotes!.length, 3, 'E1: expected no unplaced note');
      await say('아니 그건 빼'); await until('last note removed', () => store.loadBoard('board')!.layerNotes!.length === 2);
      assert.deepEqual(store.loadBoard('board')!.layerNotes!.map((n) => n.layerId), ['button', 'label'], 'E2: expected only the last note removed');
      await press('[data-el="live.design-notes"] li button');
      await until('reviewed note discarded', () => store.loadBoard('board')!.layerNotes!.length === 1);
      assert.deepEqual(store.loadBoard('board')!.layerNotes!.map((n) => n.layerId), ['label'], 'expected the first reviewed note to be discarded');
      assert.equal(JSON.stringify(store.loadBoard('board')!.frames), before, 'U1: expected the fictional review to leave the drawing unchanged');
      ctx.recorder.event('design-remarks', { count: 3, anchors: ['button', 'label', 'heading'], removed: 'heading' });
      return { ok: true };
    } finally { await act(async () => root.unmount()); Object.assign(globalThis, saved); delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT; }
  },
}];
