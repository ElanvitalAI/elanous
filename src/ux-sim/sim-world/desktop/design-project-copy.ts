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
      // Enter through the actual /design page, rather than mounting its child component directly.
      const page = (await import(new URL('../../../../apps/pwa/src/app/design/page.tsx', import.meta.url).href)).default;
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
        await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, createElement(page))); });
        for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const buttons = view.root.findAll((node: any) => node.props['data-el'] === 'design.home.copy.one');
        if (buttons.length !== 1 || buttons[0].props.disabled) return { ok: false, diff: `whole result: expected one enabled copy action, observed ${buttons.length} actions and disabled ${buttons[0]?.props.disabled}` };
        await renderer.act(async () => { buttons[0].props.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
        const first = navigated; navigated = '';
        await renderer.act(async () => { view.unmount(); });
        await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, createElement(page))); });
        for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const card = view.root.findAll((node: any) => node.props['data-el'] === 'design.home.start.copy');
        if (card.length !== 1 || card[0].props.disabled) return { ok: false, diff: `whole result: expected one enabled start copy action, observed ${card.length} actions and disabled ${card[0]?.props.disabled}` };
        await renderer.act(async () => { card[0].props.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
        fromStart = navigated; navigated = first;
      } finally {
        if (view) await renderer.act(async () => { view.unmount(); });
        if (priorWindow === undefined) delete (globalThis as any).window; else (globalThis as any).window = priorWindow;
      }
      const projectId = new URLSearchParams(navigated.split('?')[1] ?? '').get('project');
      const startCopy = createDesignStore({ projectRoot: join(root, 'A copy (3)') }).listBoards().length;
      const failures: string[] = [], whole: string[] = [];
      if (!fromStart || fromStart === navigated || startCopy !== 2) whole.push(`whole result: expected a second copy with 2 boards, observed navigation ${JSON.stringify(fromStart)} and ${startCopy} boards`);
      if (!projectId) whole.push(`whole result: expected navigation to a new project, observed ${JSON.stringify(navigated)}`);
      const b = join(root, 'A copy (2)');
      const target = createDesignStore({ projectRoot: b });
      const copied = target.listBoards().map(row => target.loadBoard(row.id)!).sort((x, y) => x.id.localeCompare(y.id));
      const readCopy = (path: string) => { try { return readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; } };
      const checks = {
        collision: readFileSync(join(root, 'A copy/keep'), 'utf8') === 'untouched',
        identity: copied.length === 2 && copied.every(board => board.projectId === projectId),
        boards: copied.length === 2 && copied.every(board => {
          const original = source.loadBoard(board.id);
          return original && JSON.stringify({ ...board, projectId: original.projectId }) === JSON.stringify(original);
        }),
        system: readCopy(join(b, '.elanous/design/system/tokens.css')),
        systemDesign: readCopy(join(b, '.elanous/design/system/DESIGN.md')),
        registered: (await api.listDesignBoards({ fetchResponse: (path: string, init?: RequestInit) => client.fetchResponse(`${path}${path.includes('?') ? '&' : '?'}project=${projectId}`, init) })).boards.length,
      };
      if (copied.length) target.saveBoard({ ...copied[0]!, title: 'Edited copy' });
      try { writeFileSync(join(b, '.elanous/design/system/tokens.css'), ':root { --ink: blue; }\n'); }
      catch (error) { whole.push(`whole result: expected copied system to be editable, observed ${String(error)}`); }
      const unchanged = hash() === before;
      ctx.recorder.event('design.project-copy.observed', { ...checks, unchanged });
      if (!checks.boards) failures.push(`C1 board contents in the copied project: expected 2 boards identical to the source, observed ${JSON.stringify(copied)}`);
      if (copied.length !== 2) failures.push(`U1 board count in the copied project: expected 2 boards, observed ${copied.length}`);
      if (checks.system !== ':root { --ink: #123456; }\n') failures.push(`C1 token file text in the copied project: expected ${JSON.stringify(':root { --ink: #123456; }\n')}, observed ${JSON.stringify(checks.system)}`);
      if (checks.systemDesign !== '# System\n') failures.push(`C1 design file text in the copied project: expected ${JSON.stringify('# System\n')}, observed ${JSON.stringify(checks.systemDesign)}`);
      const ok = checks.collision && checks.identity && checks.boards && checks.system === ':root { --ink: #123456; }\n' && checks.systemDesign === '# System\n' && checks.registered === 2 && unchanged;
      if (!ok) whole.push(`whole result: expected ${JSON.stringify({ collision: true, identity: true, boards: true, system: ':root { --ink: #123456; }\n', systemDesign: '# System\n', registered: 2, unchanged: true })}, observed ${JSON.stringify({ ...checks, unchanged })}`);
      return failures.length || whole.length ? { ok: false, diff: [...failures, ...whole].join('\n') } : { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }
  },
}];
