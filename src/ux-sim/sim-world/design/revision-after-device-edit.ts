import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DesignCanvasEditor } from '../../../../apps/pwa/src/components/design/DesignCanvasEditor.js';
import { createDesignBoard, getDesignBoard, saveDesignBoard, type DesignBoard } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = pwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');

type RevisionBoard = DesignBoard & { revision?: string };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVISION-AFTER-DEVICE-EDIT', title: 'Device edit after a delayed save uses its revision',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (expected !== observed) failures.push(`${part}: expected ${String(expected)}, observed ${String(observed)}`);
    };
    const project = join(ctx.universeRoot, 'revision-device');
    mkdirSync(project, { recursive: true });
    const client = { fetchResponse: async (path: string, init?: RequestInit) => {
      const url = new URL(path, 'http://design.sim');
      return handleDesignBoards(new Request(url, init), url.pathname, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
    } };
    const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://design.sim' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const key of keys.slice(0, 6)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key as keyof typeof dom.window] });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
    const { createRoot } = pwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');
    const host = dom.window.document.getElementById('root')!;
    const root = createRoot(host);
    try {
      const created = await createDesignBoard(client, { id: 'board', projectId: 'project', title: 'Board', activeDevice: 'web', frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 1440, height: 900, layers: [{ id: 'button', name: 'Button', kind: 'button', dataEl: 'button', tokenRefs: {}, style: { radius: 8 } }] }] });
      if (!created.ok) throw new Error(`create expected success, observed ${created.reason}`);
      const loaded = await getDesignBoard(client, 'board');
      if (!loaded.ok) throw new Error(`load expected success, observed ${loaded.reason}`);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const sent: RevisionBoard[] = [];
      const answers: string[] = [];
      let firstRevision: string | undefined;
      const onSave = async (board: DesignBoard) => {
        sent.push(board);
        const result = await saveDesignBoard(client, board);
        answers.push(result.ok ? 'ok' : result.reason);
        if (!result.ok) throw new Error(result.reason);
        if (sent.length === 1) { firstRevision = (result.board as RevisionBoard).revision; await gate; }
        return result.board;
      };
      await act(async () => { root.render(createElement(DesignCanvasEditor, { board: loaded.board, frameId: 'frame', onSave, storage: null })); });
      const find = (selector: string) => { const el = host.querySelector(selector); if (!el) throw new Error(`expected ${selector}, observed missing`); return el as HTMLElement; };
      const click = async (selector: string) => act(async () => { find(selector).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      const radius = find('[data-el="design.canvas.prop.radius"]') as HTMLInputElement;
      radius.value = '16';
      await act(async () => { radius.closest('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
      await click('[data-el="design.canvas.save"]');
      await click('[data-el="design.canvas.device.desktop"]');
      await act(async () => { release(); await gate; });
      await click('[data-el="design.canvas.save"]');
      const reloaded = await getDesignBoard(client, 'board');
      check('C1 first answer revision exists', true, typeof firstRevision === 'string');
      check('C1 next save revision', firstRevision, sent[1]?.revision);
      check('C1 next save result', 'ok', answers[1]);
      check('C1 reloaded radius', 16, reloaded.ok ? reloaded.board.frames[0]?.layers[0]?.style?.radius : reloaded.reason);
      check('C1 reloaded device', 'desktop', reloaded.ok ? reloaded.board.activeDevice : reloaded.reason);
      check('U1 editor save calls', 2, sent.length);
      check('U1 editor device button', 'true', find('[data-el="design.canvas.device.desktop"]').getAttribute('aria-pressed'));
      check('U1 real API persisted device', 'desktop', reloaded.ok ? reloaded.board.frames[0]?.device : reloaded.reason);
      const oldWindow = await getDesignBoard(client, 'board');
      if (!oldWindow.ok) throw new Error(`E1 load expected success, observed ${oldWindow.reason}`);
      const other = await saveDesignBoard(client, { ...oldWindow.board, title: 'other window' });
      const stale = await saveDesignBoard(client, { ...oldWindow.board, title: 'stale window' });
      const final = await getDesignBoard(client, 'board');
      check('E1 other window save', true, other.ok);
      check('E1 stale refusal', 'stale-revision', stale.ok ? 'saved' : stale.reason);
      check('E1 stale status', 409, stale.ok ? 200 : stale.status);
      check('E1 other window remains', 'other window', final.ok ? final.board.title : final.reason);
    } catch (error) { failures.push(`U1: expected real editor and API path to complete, observed ${String(error)}`); }
    finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
