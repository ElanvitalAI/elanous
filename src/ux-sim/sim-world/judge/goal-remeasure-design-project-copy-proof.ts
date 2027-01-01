// Real Design page and daemon client, over loopback to the real authenticated Nexus HTTP server.
// The renderer stands in for the browser device; the project and all daemon state live in the sim universe.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createProject } from '../../../project/project-store.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REMEASURE-DESIGN-PROJECT-COPY-PROOF',
  title: 'Copy a project from the Design page through the real daemon',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'design-copy-proof-'));
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(join(root, 'config'));
    const oldWindow = (globalThis as any).window;
    let view: any;
    let server: ReturnType<typeof startNexusHttpServer> | undefined;
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design-copy.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      const projectRoot = join(root, 'Source');
      mkdirSync(join(projectRoot, 'design/system'), { recursive: true });
      writeFileSync(join(projectRoot, 'design/system/tokens.css'), ':root { --ink: #123456; }\n');
      writeFileSync(join(projectRoot, 'design/system/DESIGN.md'), '# System\n');
      writeFileSync(join(projectRoot, 'private.txt'), 'not design');
      const project = createProject({ name: 'Source', primaryFolder: projectRoot });
      const source = createDesignStore({ projectRoot });
      for (const id of ['one', 'two']) source.saveBoard(createDesignBoard({ id, projectId: project.id, title: id, themeTokens: { '--ink': '#123456' } }));
      const hash = () => createHash('sha256').update(readFileSync(source.boardPath('one'))).update(readFileSync(source.boardPath('two'))).update(readFileSync(join(projectRoot, 'design/system/tokens.css'))).update(readFileSync(join(projectRoot, 'design/system/DESIGN.md'))).digest('hex');
      const before = hash();
      mkdirSync(join(root, 'Source copy'));
      writeFileSync(join(root, 'Source copy/keep'), 'untouched');
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const eventBus = new NexusEventBus();
      state.bus = eventBus;
      const port = simkitPorts()[(ctx.seed - 1) * 2 + (ctx.engine === 'graph' ? 1 : 0)];
      if (!port) throw new Error('missing allocated sim port');
      server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus, startPort: port, portRange: 1, metaApi: { bearerToken: 'sim-owner' } });
      const { DaemonClient } = await import(new URL('../../../../apps/pwa/src/lib/daemon-client.ts', import.meta.url).href);
      const config = { baseUrl: server.url, token: 'sim-owner', provider: '' };
      const client = new DaemonClient(config);
      const active = await client.fetchResponse('/v1/desktop/active-project', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id }) });
      check('U1 select project over real HTTP', active.status, 200);
      const page = (await import(new URL('../../../../apps/pwa/src/app/design/page.tsx', import.meta.url).href)).default;
      const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);
      const { createElement } = requirePwa('react');
      const renderer = requirePwa('react-test-renderer');
      const value = { client, config, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
      let navigated = '';
      (globalThis as any).window = { location: { assign: (href: string) => { navigated = href; } } };
      await renderer.act(async () => { view = renderer.create(createElement(DaemonContext.Provider, { value }, createElement(page))); });
      for (let i = 0; i < 40 && !view.root.findAll((node: any) => node.props['data-el'] === 'design.home.copy.one').length; i++) {
        await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      const buttons = view.root.findAll((node: any) => node.props['data-el'] === 'design.home.copy.one');
      check('C1 enabled copy action', buttons.length === 1 && !buttons[0].props.disabled, true);
      if (buttons.length === 1 && !buttons[0].props.disabled) {
        await renderer.act(async () => { buttons[0].props.onClick(); });
        for (let i = 0; i < 40 && !navigated; i++) await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      const copyId = new URLSearchParams(navigated.split('?')[1] ?? '').get('project');
      check('C1 navigation to copied project', Boolean(copyId && copyId !== project.id && navigated.startsWith('/app/design/?project=')), true);
      const copyRoot = join(root, 'Source copy (2)');
      const copied = createDesignStore({ projectRoot: copyRoot });
      const response = await client.fetchResponse(`/v1/design/boards?project=${encodeURIComponent(copyId ?? '')}`);
      check('U1 copied project opens through real daemon', response.status, 200);
      const body = await response.json() as { boards?: Array<{ id: string; projectId: string }> };
      check('C1 two registered boards', body.boards?.map(b => b.id).sort(), ['one', 'two']);
      check('C1 copied project identity', body.boards?.every(b => b.projectId === copyId), true);
      const copiedOne = copied.loadBoard('one');
      check('C1 board content', copiedOne?.title, 'one');
      const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
      check('C1 copied tokens', read(join(copyRoot, '.elanous/design/system/tokens.css')), ':root { --ink: #123456; }\n');
      check('C1 copied design', read(join(copyRoot, '.elanous/design/system/DESIGN.md')), '# System\n');
      check('C1 arbitrary files not copied', read(join(copyRoot, 'private.txt')), null);
      check('C1 collision kept', read(join(root, 'Source copy/keep')), 'untouched');
      if (copiedOne) copied.saveBoard({ ...copiedOne, title: 'Edited copy' });
      check('C1 source unchanged after editing copy', hash(), before);
      check('C1 source board remains unchanged', source.loadBoard('one')?.title, 'one');
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      if (view) { const renderer = requirePwa('react-test-renderer'); await renderer.act(async () => { view.unmount(); }); }
      if (oldWindow === undefined) delete (globalThis as any).window; else (globalThis as any).window = oldWindow;
      server?.stop();
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
