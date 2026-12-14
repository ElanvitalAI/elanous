import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { getProjectContextReceptor } from '../../../project/project-context.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { createProject } from '../../../project/project-store.js';
import type { SimWorldScenario } from '../types.js';

const pwa = resolve(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(join(pwa, 'package.json'));
const { createElement } = requirePwa('react');
interface PanelTree {
  root: { findByProps(props: Record<string, string>): { props: { onClick(): void } } };
  toJSON(): unknown;
  unmount(): void;
}
const { act, create } = requirePwa('react-test-renderer') as {
  act(callback: () => Promise<void>): Promise<void>;
  create(element: unknown): PanelTree;
};
const { DaemonContext } = requirePwa(join(pwa, 'src/components/providers/DaemonProvider.tsx'));
const { ProjectKnowledgeAside } = requirePwa(join(pwa, 'src/components/chat/ProjectKnowledgeAside.tsx'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PROJECT-CONTEXT-PANEL-EMPTY',
  title: 'The desktop project chat panel lists folder instructions and context before any file is pinned',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }

    const root = realpathSync(ctx.universeRoot);
    const folder = join(root, 'workspace');
    const emptyFolder = join(root, 'empty-workspace');
    setElanousConfigDir(join(root, 'config'));
    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const token = 'sim-owner';
    const opts = { metaApi: { bearerToken: token, noAuth: false } } as NexusHttpServerOpts;
    const proxy = createDevProxyRuntimeRef();
    const knowledge = getProjectKnowledge();
    const receptor = getProjectContextReceptor();
    const { contextFolder, instructionFiles: [instruction] } = receptor.policy;
    if (!instruction) throw new Error('Project context policy has no instruction file.');

    async function fetchResponse(path: string, authorized = true): Promise<Response> {
      const request = new Request(new URL(path, pathToFileURL(root)), {
        headers: authorized ? { authorization: `Bearer ${token}` } : {},
      });
      const response = await routeRequest(request, opts, {} as never, null, proxy);
      if (!response) throw new Error('No daemon response.');
      return response;
    }

    async function panel(projectId: string, fetcher: (path: string) => Promise<Response>) {
      let tree!: PanelTree;
      let request: Promise<Response> | undefined;
      const client = { fetchResponse(path: string) { return request = fetcher(path); } };
      try {
        await act(async () => {
          tree = create(createElement(DaemonContext.Provider, { value: { client } },
            createElement(ProjectKnowledgeAside, { projectId })));
        });
        await act(async () => { tree.root.findByProps({ 'data-el': 'knowledge-panel-toggle' }).props.onClick(); });
        if (!request) throw new Error('The open panel did not request project knowledge.');
        await act(async () => { await request?.catch(() => undefined); });
        return JSON.stringify(tree.toJSON());
      } finally {
        if (tree) await act(async () => { tree.unmount(); });
      }
    }

    try {
      const dataFile = join(contextFolder, 'brief.md');
      mkdirSync(join(folder, contextFolder), { recursive: true });
      mkdirSync(join(emptyFolder, contextFolder), { recursive: true });
      writeFileSync(join(folder, instruction), '# Project guidance\nUse the project brief.\n');
      writeFileSync(join(folder, dataFile), '# Project brief\nThe booth colour is teal.\n');
      const project = createProject({ name: 'Booth', primaryFolder: folder });
      const empty = createProject({ name: 'Empty', primaryFolder: emptyFolder });
      const snapshot = () => [project.id, empty.id].map((id) => ({
        entries: knowledge.list(id), instructions: knowledge.readInstructions(id), reads: receptor.reads(id),
      }));
      const before = snapshot();

      ctx.recorder.step('open the desktop knowledge panel for a populated folder');
      const populated = await panel(project.id, fetchResponse);
      check('C1: desktop panel lists the policy instruction file and context data', {
        panel: populated.includes('What Elanous knows here'),
        instruction: populated.includes(instruction), data: populated.includes(dataFile),
        empty: populated.includes('Nothing added yet.'),
      }, { panel: true, instruction: true, data: true, empty: false });

      ctx.recorder.step('open the panel with empty, missing, unavailable and unauthorized inputs');
      const blank = await panel(empty.id, fetchResponse);
      check('E1: empty inventory explains why there is nothing to show', blank.includes('Nothing added yet.'), true);
      for (const [name, id, fetcher, reason] of [
        ['missing project', 'missing', fetchResponse, 'Project not found.'],
        ['no response', project.id, async () => { throw new Error('No daemon response.'); }, 'No daemon response.'],
        ['no permission', project.id, (path: string) => fetchResponse(path, false), 'unauthorized'],
      ] as const) {
        const rendered = await panel(id, fetcher);
        check(`E1: ${name} reports a reason without displaying project data`, {
          alert: rendered.includes('"role":"alert"'), reason: rendered.includes(reason),
          empty: rendered.includes('Nothing added yet.'), data: rendered.includes(dataFile),
        }, { alert: true, reason: true, empty: false, data: false });
      }
      check('E1: panel reads leave the knowledge ledger and read evidence unchanged', snapshot(), before);
    } finally {
      knowledge.close();
      resetElanousConfigDir();
      if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
      else globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }

    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}];
