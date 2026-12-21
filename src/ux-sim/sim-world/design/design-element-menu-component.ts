import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { listProjectComponents } from '../../../../apps/desktop/src/design/element-menu-artifacts.js';
import type { Tab } from '../../../../apps/desktop/src/browser-pane-types.js';
import { browserFeature, wireDesignProject } from '../../../../apps/desktop/src/features/browser/index.js';
import { shownProjectFolder, shownProjectId, type ShownProjectSource } from '../../../../apps/desktop/src/features/browser/shown-project.js';
import type { ShellContext } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { listDesignBoards } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import settings from '../../worlds/packs/design/design-element-menu-component.yaml';
import policy from '../../../../graphs/policies/desktop-design-element-menu.yaml';
import type { SimWorldScenario } from '../types.js';

const { fixture } = settings;
const html = '<!doctype html><title>Element menu fixture</title><button id="card">Book a room</button>';
const png = Buffer.from(fixture.png, 'base64');

function git(root: string, args: string[]): string {
  const result = runGitCommand(root, args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ELEMENT-MENU-COMPONENT',
  title: 'Save a picked element as a project component and screenshot',
  async run(ctx) {
    const root = ctx.universeRoot;
    // Two folder projects: the one the app page shows (`?project=`) and the last opened one (activeProjectId).
    const shownDir = join(root, fixture.projects.shown.folder);
    const lastDir = join(root, fixture.projects.last.folder);
    mkdirSync(shownDir, { recursive: true });
    mkdirSync(lastDir, { recursive: true });
    const projects: ShownProjectSource = {
      state: () => ({ activeProjectId: fixture.projects.last.id }),
      listProjects: async () => [
        { project: { id: fixture.projects.last.id, name: fixture.projects.last.name }, displayPath: lastDir },
        { project: { id: fixture.projects.shown.id, name: fixture.projects.shown.name }, displayPath: shownDir },
      ],
    };
    const appUrl = `${fixture.app_url}?project=${encodeURIComponent(fixture.projects.shown.id)}`;
    const page = join(root, fixture.file);
    writeFileSync(page, html);
    const url = pathToFileURL(page).href;
    const dom = new JSDOM(readFileSync(page, 'utf8'), { url, runScripts: 'outside-only' });
    try {
      git(root, ['init', '--quiet']);
      git(root, ['add', '--', fixture.file]);
      const element = dom.window.document.querySelector(fixture.selector)!;
      let box = { ...fixture.box };
      element.getBoundingClientRect = () => new dom.window.DOMRect(box.x, box.y, box.width, box.height);
      Object.defineProperty(element, 'innerText', { value: element.textContent });
      const tab = { view: { webContents: { isDestroyed: () => false } } } as Tab;
      const notes: string[] = [];
      const clips: unknown[] = [];
      let pending: Promise<string> | undefined;
      const pane: BrowserPane = Object.assign(Object.create(BrowserPane.prototype), {
        policy: desktopBrowserPolicy(),
        home: root,
        window: { webContents: { executeJavaScript: async () => true } },
        pageFacts: () => ({ url, title: dom.window.document.title }),
        pushState: ({ note }: { note: string }) => notes.push(note),
        log() {}, stopPick: async () => {},
        chromeTarget: () => null, tab: () => tab,
        history: { list: () => [] }, downloads: [], personTabs: [], tabs: {}, multiPicks: [],
        cdpFor: () => async (method: string, params: Record<string, unknown> = {}) => {
          if (method === 'DOM.resolveNode') {
            assert.equal(params.backendNodeId, fixture.backend_node_id);
            return { object: { objectId: fixture.selector } };
          }
          if (method === 'Runtime.callFunctionOn') {
            assert.equal(params.objectId, fixture.selector);
            const fn = dom.window.eval(`(${params.functionDeclaration})`) as (...args: unknown[]) => unknown;
            const args = (params.arguments as Array<{ value: unknown }>).map(({ value }) => value);
            return { result: { value: fn.apply(element, args) } };
          }
          if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: fixture.viewport };
          if (method === 'Page.captureScreenshot') {
            // The automatic chat attachment capture runs at pick time. Only project requests count here.
            if (params.captureBeyondViewport) return {};
            assert.equal(params.format, 'png');
            clips.push(params.clip);
            return { data: fixture.png };
          }
          throw new Error(`Unexpected CDP command: ${method}`);
        },
        savePickArtifact(kind: 'component' | 'screenshot') {
          pending = BrowserPane.prototype.savePickArtifact.call(pane, kind);
          return pending;
        },
      });
      // The same rule the right panel's Files root uses (features/browser · panelProjectSync): URL project first.
      assert.equal(shownProjectId(appUrl, fixture.projects.last.id), fixture.projects.shown.id);
      assert.equal(shownProjectId(fixture.app_url, fixture.projects.last.id), fixture.projects.last.id);
      assert.equal(await shownProjectFolder(fixture.app_url, projects), lastDir);
      // The real feature: its register() keeps the app route (onShellRoute) and wireDesignProject() is the exact wiring
      // wireBrowserPane runs on the window (only the Electron-bound pane construction is left out).
      const routeHooks: Array<(url: string) => void> = [];
      const hooks = new Proxy({}, {
        get: (_target, name) => (...args: unknown[]) => {
          if (name === 'onShellRoute') routeHooks.push(args[0] as (url: string) => void);
        },
      });
      const shell = {
        state: {}, hooks, bus: { emit() {} },
        capabilities: { projectFoldersController: () => projects },
      } as unknown as ShellContext;
      browserFeature.register(shell);
      assert.equal(routeHooks.length, 1);
      for (const hook of routeHooks) hook(appUrl);
      wireDesignProject(shell, pane);
      await pane['onPicked'](tab, fixture.backend_node_id);

      async function click(label: string) {
        pending = undefined;
        const item = pane.menuTemplate()[0]?.submenu?.find((row) => row.label === label);
        assert.equal(item?.enabled, true, label);
        assert.ok(item?.click, label);
        item.click();
        assert.ok(pending, `${label} did not reach the artifact handler`);
        const note = await pending;
        assert.equal(notes.at(-1), note);
        return note;
      }

      assert.match(await click('Save Component'), /^Saved component:/u);
      const components = listProjectComponents(shownDir);
      assert.equal(components.length, 1);
      assert.equal(components[0]?.layers.length, 1);
      assert.deepEqual(components[0]?.layers[0]?.bounds, fixture.box);
      assert.equal(components[0]?.layers[0]?.pickedFrom?.selector, fixture.selector);

      assert.match(await click('Screenshot'), /^Saved screenshot to project outputs:/u);
      const outputs = join(shownDir, policy.project.state_directory, policy.project.outputs_directory);
      const filenames = readdirSync(outputs).filter((name) => name.endsWith('.png'));
      assert.equal(filenames.length, 1);
      assert.deepEqual(readFileSync(join(outputs, filenames[0]!)), png);
      assert.deepEqual(clips, [{ ...fixture.box, scale: policy.screenshot.scale }]);
      const gitVisible = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', fixture.projects.shown.folder]);
      assert.equal(gitVisible, '');
      // The route names a different last-opened project: nothing lands there.
      assert.equal(existsSync(join(lastDir, policy.project.state_directory)), false);

      // The saved component shows in the Design home's list: nexus GET /v1/design/boards → the page's boards client
      // (DesignHome.loadDesignHomeState reads the same call · the row render is DesignHome.components.test.tsx).
      // The daemon's default Design repository is the OTHER project; `?project=` (the page's own) selects the shown one.
      const folders: Record<string, string> = { [fixture.projects.shown.id]: shownDir, [fixture.projects.last.id]: lastDir };
      const daemon = {
        fetchResponse: (path: string, init?: RequestInit) => {
          const url = new URL(`http://sim${path}`);
          assert.equal(url.pathname, DESIGN_BOARDS_PATH);
          return handleDesignBoards(new Request(url, init), url.pathname, {
            resolveRepository: () => ({ repoRoot: lastDir, repoSource: 'config' }),
            projectFolder: (id) => folders[id] ?? null,
          });
        },
      };
      const listed = await listDesignBoards(daemon, fixture.projects.shown.id);
      assert.equal(listed.reason, null);
      assert.equal(listed.repoRoot, shownDir);
      assert.deepEqual(listed.components, [{ id: components[0]!.id, name: components[0]!.name, layerCount: 1 }]);
      const otherList = await listDesignBoards(daemon, null);
      assert.equal(otherList.repoRoot, lastDir);
      assert.deepEqual(otherList.components, []);
      assert.equal((await listDesignBoards(daemon, 'project-unknown')).reason, 'no-repository');

      box = { ...fixture.box, x: fixture.viewport.clientWidth + fixture.box.width };
      for (const label of ['Save Component', 'Screenshot']) assert.match(await click(label), /^The element is outside the visible page$/u);
      box = { ...fixture.box, width: 0 };
      for (const label of ['Save Component', 'Screenshot']) assert.match(await click(label), /it has no size on the page$/u);
      assert.equal(listProjectComponents(shownDir).length, 1);
      assert.equal(listProjectComponents(lastDir).length, 0);
      assert.equal(readdirSync(outputs).filter((name) => name.endsWith('.png')).length, 1);
      assert.equal(clips.length, 1);
      ctx.recorder.event('design.element-menu-artifacts', {
        components: components.length, screenshots: filenames.length, tracked: 0, refusals: notes.slice(-4),
        project: 'url-project', lastProjectWrites: 0, homeListed: listed.components.length,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      dom.window.close();
    }
  },
}];
