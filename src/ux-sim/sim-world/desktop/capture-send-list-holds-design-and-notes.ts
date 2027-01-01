import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mock } from 'bun:test';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { handleVaultFilePut, handleVaultGet } from '../../../nexus/api/vault-api.js';
import { _resetObsidianCacheForTests } from '../../../acp/fs-roots.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = pwa('react');
const { act } = React;
const { createRoot } = pwa('react-dom/client');
mock.module('next/navigation', () => ({ usePathname: () => '/chat', useRouter: () => ({ push() {} }) }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTURE-SEND-LIST-HOLDS-DESIGN-AND-NOTES',
  title: 'A capture goes from Send to a new design',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/chat' });
    const keys = ['window', 'document', 'navigator', 'localStorage', 'FileReader', 'IS_REACT_ACT_ENVIRONMENT', 'Element', 'HTMLElement', 'Node', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
    const previous = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    put('window', dom.window); put('document', dom.window.document); put('navigator', dom.window.navigator); put('localStorage', dom.window.localStorage);
    put('IS_REACT_ACT_ENVIRONMENT', true);
    for (const key of ['Element', 'HTMLElement', 'Node', 'MutationObserver', 'getComputedStyle'] as const) put(key, dom.window[key]);
    put('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(fn, 0)); put('cancelAnimationFrame', clearTimeout);
    put('FileReader', class { result = ''; onload?: () => void; readAsDataURL(file: Blob) { void file.arrayBuffer().then(bytes => { this.result = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); } });
    const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:scene'; URL.revokeObjectURL = () => {};
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { SharePicker } = await import('../../../../apps/pwa/src/components/share/SharePicker.js');
    const vault = join(ctx.universeRoot, 'capture-vault');
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, 'Existing.md'), 'Original note');
    const oldVault = process.env.OBSIDIAN_VAULT;
    process.env.OBSIDIAN_VAULT = vault; _resetObsidianCacheForTests();
    const client = {
      fetchResponse: async (path: string, init?: RequestInit) => path === '/v1/vault/file'
        ? handleVaultFilePut(new Request(`http://localhost${path}`, init))
        : handleDesignBoards(new Request(`http://localhost${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: ctx.universeRoot, repoSource: 'project' }) }),
      fetchJson: async (path: string) => path.startsWith('/v1/vault/')
        ? (await handleVaultGet(new Request(`http://localhost${path}`), path.split('?')[0]!.split('/').pop()!)).json()
        : {},
    };
    const root = createRoot(dom.window.document.getElementById('root'));
    try {
      await act(async () => root.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId() {}, setConfig() {} } }, React.createElement(SharePicker))));
      const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).png().toBuffer();
      const file = new File([new Uint8Array(png)], 'capture.png', { type: 'image/png' });
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array(png), 'capture file keeps PNG bytes');
      let done!: (result: string) => void;
      const sent = new Promise<string>((resolve) => { done = resolve; });
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:share', { cancelable: true, detail: { items: [{ kind: 'picture', title: 'Capture', file }], sent: done } })); });
      assert.equal(createDesignStore({ projectRoot: ctx.universeRoot }).listBoards().length, 0, 'opening does not send');
      const button = dom.window.document.querySelector('[data-el="share.new-design"]') as HTMLButtonElement | null;
      assert.ok(button, 'new design destination is offered');
      await act(async () => {
        button.click(); button.click();
        // Wait for the real save callback; source: 내부 문서 `SIMKIT`.
        const result = await Promise.race([sent, new Promise<string>((_, reject) => setTimeout(() => reject(new Error('design save did not finish')), 5_000))]);
        assert.equal(result, 'sent');
      });
      const boards = createDesignStore({ projectRoot: ctx.universeRoot }).listBoards();
      assert.equal(boards.length, 1, 'one design was created');
      const board = createDesignStore({ projectRoot: ctx.universeRoot }).loadBoard(boards[0]!.id)!;
      assert.equal(board.title, 'Capture');
      assert.equal(board.frames[0]!.layers[0]!.kind, 'image');
      ctx.recorder.event('capture.new-design', { boards: boards.length, image: true });

      let secondDone!: (result: string) => void;
      const secondSent = new Promise<string>((resolve) => { secondDone = resolve; });
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:share', { cancelable: true, detail: { items: [{ kind: 'picture', title: 'Second capture', file }], sent: secondDone } })); });
      const existing = dom.window.document.querySelector(`[data-el="share.design"][data-design="${board.id}"]`) as HTMLButtonElement | null;
      assert.ok(existing, 'existing design is offered');
      await act(async () => {
        existing.click();
        // Wait for the actual share completion; source: 내부 문서 `SIMKIT`.
        assert.equal(await Promise.race([secondSent, new Promise<string>((_, reject) => setTimeout(() => reject(new Error('design update did not finish')), 5_000))]), 'sent');
      });
      assert.equal(createDesignStore({ projectRoot: ctx.universeRoot }).loadBoard(board.id)!.frames[0]!.layers.length, 2, 'capture is added without replacing the first layer');

      let removedSent = false;
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:share', { cancelable: true, detail: { items: [{ kind: 'picture', title: 'Retained capture', file }], sent: () => { removedSent = true; } } })); });
      const gone = dom.window.document.querySelector(`[data-el="share.design"][data-design="${board.id}"]`) as HTMLButtonElement | null;
      assert.ok(gone, 'design was listed before it was deleted');
      assert.equal(createDesignStore({ projectRoot: ctx.universeRoot }).deleteBoard(board.id), true);
      await act(async () => { gone.click(); });
      // Wait for the failed read to reach the picker; source: 내부 문서 `SIMKIT`.
      const end = Date.now() + 5_000;
      while (!dom.window.document.body.textContent?.includes('Choose another design')) {
        assert.ok(Date.now() < end, 'the picker did not explain that the design is unavailable');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      assert.equal(removedSent, false, 'the capture was not marked sent');
      assert.ok(dom.window.document.querySelector('[data-el="share.what"]')?.textContent?.includes('Retained capture'));
      ctx.recorder.event('capture.existing-design', { added: true, deletedKept: true });

      const note = dom.window.document.querySelector('[data-el="share.note"][data-note="Existing.md"]') as HTMLButtonElement | null;
      assert.ok(note, 'existing note is offered');
      await act(async () => { note.click(); });
      // Wait for the real vault write and callback; source: 내부 문서 `SIMKIT`.
      const noteEnd = Date.now() + 5_000;
      while (!removedSent) {
        assert.ok(Date.now() < noteEnd, 'note update did not finish');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      const content = await readFile(join(vault, 'Existing.md'), 'utf8');
      assert.equal(content, `Original note\n\n![Capture](data:image/png;base64,${png.toString('base64')})\n`);
      let newSent = false;
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:share', { cancelable: true, detail: { items: [{ kind: 'picture', title: 'New note capture', file }], sent: () => { newSent = true; } } })); });
      const newNote = dom.window.document.querySelector('[data-el="share.new-note"]') as HTMLButtonElement | null;
      assert.ok(newNote, 'new note is offered');
      await act(async () => { newNote.click(); newNote.click(); });
      // Wait for the real new-note save; source: 내부 문서 `SIMKIT`.
      const newEnd = Date.now() + 5_000;
      while (!newSent) {
        assert.ok(Date.now() < newEnd, 'new note save did not finish');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      const created = (await readdir(vault)).filter(name => name.startsWith('Capture-') && name.endsWith('.md'));
      assert.equal(created.length, 1);
      assert.equal(await readFile(join(vault, created[0]!), 'utf8'), `\n\n![Capture](data:image/png;base64,${png.toString('base64')})\n`);
      let failedSent = false;
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:share', { cancelable: true, detail: { items: [{ kind: 'picture', title: 'Unsent note capture', file }], sent: () => { failedSent = true; } } })); });
      const missing = dom.window.document.querySelector('[data-el="share.note"][data-note="Existing.md"]') as HTMLButtonElement | null;
      assert.ok(missing, 'note was listed before deletion');
      await unlink(join(vault, 'Existing.md'));
      await act(async () => { missing.click(); });
      // Wait for the failed vault read to be shown; source: 내부 문서 `SIMKIT`.
      const failureEnd = Date.now() + 5_000;
      while (!dom.window.document.body.textContent?.includes('Choose another note')) {
        assert.ok(Date.now() < failureEnd, 'missing note error did not appear');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      assert.equal(failedSent, false);
      assert.ok(dom.window.document.querySelector('[data-el="share.what"]')?.textContent?.includes('Unsent note capture'));
      ctx.recorder.event('capture.notes', { existing: true, created: true, failedKept: true });
      return { ok: true };
    } finally {
      await act(async () => root.unmount());
      if (oldVault === undefined) delete process.env.OBSIDIAN_VAULT; else process.env.OBSIDIAN_VAULT = oldVault;
      _resetObsidianCacheForTests();
      URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
      for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
      dom.window.close();
    }
  },
}];