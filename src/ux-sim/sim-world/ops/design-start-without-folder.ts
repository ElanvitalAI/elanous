import { createRequire } from 'node:module';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-START-WITHOUT-FOLDER',
  title: 'Design start asks for a folder',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const renderer = requirePwa('react-test-renderer');
    const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);
    const page = (await import(new URL('../../../../apps/pwa/src/app/design/page.tsx', import.meta.url).href)).default;
    const requests: string[] = [];
    const client = { fetchResponse: (path: string, init?: RequestInit) => { requests.push(`${init?.method ?? 'GET'} ${path}`); return handleDesignBoards(new Request(`http://sim${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: null, repoSource: null }) }); } };
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shell = new EventTarget() as EventTarget & { open: (url: string) => void };
    const opened: string[] = [];
    shell.open = (url) => { opened.push(url); };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: shell });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Electron/1.0' } });
    let view: any;
    try {
      await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value: { client, config: {}, setConfig() {}, sessionId: '', setSessionId() {} } }, createElement(page))); });
      for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(r => setTimeout(r, 0)); });
      const canvas = view.root.findByProps({ 'data-el': 'design.home.start.canvas' });
      const enabled = canvas.props.disabled === false;
      await renderer.act(async () => { canvas.props.onClick(); });
      const questions = view.root.findAllByProps({ 'data-el': 'design.home.folder-question' });
      const text = questions[0]?.findAllByType('p')[0]?.children.join('');
      ctx.recorder.event('design.start.folder', { enabled, text });
      if (!enabled || text !== 'Choose or create a project folder to start.') return { ok: false, diff: `canvas enabled=${enabled}, folder question=${JSON.stringify(text)}`, reason: 'New canvas must ask for a folder' };
      for (const id of ['board', 'clone', 'copy']) {
        const button = view.root.findByProps({ 'data-el': `design.home.start.${id}` });
        if (button.props.disabled !== false) return { ok: false, diff: `${id} disabled`, reason: 'Start cards must be enabled without a folder' };
        await renderer.act(async () => button.props.onClick());
        const question = view.root.findByProps({ 'data-el': 'design.home.folder-question' });
        if (question.findByType('p').children.join('') !== 'Choose or create a project folder to start.') return { ok: false, diff: `${id} did not ask for a folder`, reason: 'Start cards must ask for a folder' };
      }
      if (requests.some(request => !request.startsWith('GET '))) return { ok: false, diff: JSON.stringify(requests), reason: 'Start cards must not start work without a folder' };
      const before = requests.length;
      await renderer.act(async () => view.root.findByProps({ 'data-el': 'design.home.folder-question' }).findByType('button').props.onClick());
      if (opened.length !== 1 || opened[0] !== 'elanous://pick-folder?key=design-project&list=1') return { ok: false, diff: JSON.stringify(opened), reason: 'Folder question must open the desktop picker' };
      await renderer.act(async () => {
        const event = new Event('elanous-desktop-folder');
        Object.defineProperty(event, 'detail', { value: { key: 'design-project', path: null } });
        shell.dispatchEvent(event);
        await new Promise(r => setTimeout(r, 0));
      });
      const remaining = view.root.findAllByProps({ 'data-el': 'design.home.folder-question' });
      const afterText = remaining[0]?.findAllByType('p')[0]?.children.join('');
      ctx.recorder.event('design.start.cancelled', { picker: opened[0], requestsAfterCancel: requests.length - before, questionCount: remaining.length, text: afterText });
      if (requests.length !== before || remaining.length !== 1 || afterText !== 'Choose or create a project folder to start.') return { ok: false, diff: `requests=${requests.length - before}, questions=${remaining.length}, text=${JSON.stringify(afterText)}`, reason: 'Cancelling the folder picker must leave the question and not start work' };
      return { ok: true };
    } finally {
      if (view) await renderer.act(async () => view.unmount());
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator); else Reflect.deleteProperty(globalThis, 'navigator');
    }
  },
}];
