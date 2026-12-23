// Exercise the Design home card, the real page client and the owner Design API in an isolated test universe.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PROJECT-COPY',
  title: 'Copy a project from its card without changing its source',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const root = mkdtempSync(join(ctx.universeRoot, 'copy-'));
    setElanousConfigDir(join(root, 'config'));
    try {
      const a = join(root, 'A');
      mkdirSync(join(a, 'design/system'), { recursive: true });
      writeFileSync(join(a, 'design/system/tokens.css'), ':root { --ink: #123456; }\n');
      writeFileSync(join(a, 'design/system/DESIGN.md'), '# System\n');
      const source = createDesignStore({ projectRoot: a });
      for (const id of ['one', 'two']) source.saveBoard(createDesignBoard({ id, projectId: 'source', title: id, themeTokens: { '--ink': '#123456' } }));
      const hash = () => createHash('sha256').update(readFileSync(source.boardPath('one'))).update(readFileSync(source.boardPath('two'))).update(readFileSync(join(a, 'design/system/tokens.css'))).update(readFileSync(join(a, 'design/system/DESIGN.md'))).digest('hex');
      const before = hash();
      mkdirSync(join(root, 'A copy')); writeFileSync(join(root, 'A copy/keep'), 'untouched');
      const deps = { resolveRepository: () => ({ repoRoot: a, repoSource: 'config' as const }) };
      const client = { fetchResponse: async (path: string, init?: RequestInit) => {
        const url = new URL(path, 'http://127.0.0.1');
        return handleDesignBoards(new Request(url, init), url.pathname, deps);
      } };
      const page = await import(new URL('../../../../apps/pwa/src/components/design/DesignHome.tsx', import.meta.url).href);
      const api = await import(new URL('../../../../apps/pwa/src/lib/design/design-boards-client.ts', import.meta.url).href);
      const { createElement } = requirePwa('react');
      const renderer = requirePwa('react-test-renderer');
      const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);
      const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
      let navigated = '', fromStart = '';
      const priorWindow = (globalThis as any).window;
      (globalThis as any).window = { location: { assign: (href: string) => { navigated = href; } } };
      let view: any;
      try {
        await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, createElement(page.DesignHome))); });
        for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const buttons = view.root.findAll((node: any) => node.props['data-el'] === 'design.home.copy.one');
        if (buttons.length !== 1 || buttons[0].props.disabled) return { ok: false, diff: 'Copy project card action missing or disabled' };
        await renderer.act(async () => { buttons[0].props.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
        const first = navigated; navigated = '';
        await renderer.act(async () => { view.unmount(); });
        await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, createElement(page.DesignHome))); });
        for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const card = view.root.findAll((node: any) => node.props['data-el'] === 'design.home.start.copy');
        if (card.length !== 1 || card[0].props.disabled) return { ok: false, diff: 'The start card for a copy is off' };
        await renderer.act(async () => { card[0].props.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
        fromStart = navigated; navigated = first;
      } finally {
        if (view) await renderer.act(async () => { view.unmount(); });
        if (priorWindow === undefined) delete (globalThis as any).window; else (globalThis as any).window = priorWindow;
      }
      const projectId = new URLSearchParams(navigated.split('?')[1] ?? '').get('project');
      const startCopy = createDesignStore({ projectRoot: join(root, 'A copy (3)') }).listBoards().length;
      if (!fromStart || fromStart === navigated || startCopy !== 2) return { ok: false, diff: `The start card made no second copy: ${fromStart} ${startCopy}` };
      if (!projectId) return { ok: false, diff: `Copy did not navigate to the new project: ${navigated}` };
      const b = join(root, 'A copy (2)');
      const target = createDesignStore({ projectRoot: b });
      const copied = target.listBoards().map(row => target.loadBoard(row.id)!).sort((x, y) => x.id.localeCompare(y.id));
      const checks = {
        collision: readFileSync(join(root, 'A copy/keep'), 'utf8') === 'untouched',
        identity: copied.length === 2 && copied.every(board => board.projectId === projectId),
        boards: copied.length === 2 && copied.every(board => {
          const original = source.loadBoard(board.id);
          return original && JSON.stringify({ ...board, projectId: original.projectId }) === JSON.stringify(original);
        }),
        system: readFileSync(join(b, '.elanous/design/system/tokens.css'), 'utf8'),
        systemDesign: readFileSync(join(b, '.elanous/design/system/DESIGN.md'), 'utf8'),
        registered: (await api.listDesignBoards({ fetchResponse: (path: string, init?: RequestInit) => client.fetchResponse(`${path}${path.includes('?') ? '&' : '?'}project=${projectId}`, init) })).boards.length,
      };
      if (copied.length) target.saveBoard({ ...copied[0]!, title: 'Edited copy' });
      writeFileSync(join(b, '.elanous/design/system/tokens.css'), ':root { --ink: blue; }\n');
      const unchanged = hash() === before;
      ctx.recorder.event('design.project-copy.observed', { ...checks, unchanged });
      const ok = checks.collision && checks.identity && checks.boards && checks.system === ':root { --ink: #123456; }\n' && checks.systemDesign === '# System\n' && checks.registered === 2 && unchanged;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ ...checks, unchanged }) };
    } finally {
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }
  },
}];
