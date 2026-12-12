import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { join, resolve } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createProjectByName, moveChatToProject } from '../../../../apps/pwa/src/lib/new-project.js';
import { createSession, loadSession } from '../../../session/index.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const { fixture } = parse(readFileSync(resolve(import.meta.dir, '../../worlds/packs/desktop/design-theme-tokens-1.yaml'), 'utf8')) as {
  fixture: Record<'test' | 'cli' | 'origin' | 'owner' | 'home' | 'config' | 'sessions' | 'project' | 'otherProject' | 'missingProject' | 'event' | 'theme' | 'spec' | 'injectionState', string>;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-THEME-TOKENS-1',
  title: 'Private themes remain scoped and invalid tokens preserve the active theme',
  async run(ctx) {
    const home = join(ctx.universeRoot, fixture.home);
    const config = join(ctx.universeRoot, fixture.config);
    mkdirSync(home, { recursive: true });
    mkdirSync(config, { recursive: true });
    setElanousConfigDir(config);
    const sessions = join(ctx.universeRoot, fixture.sessions);
    mkdirSync(sessions, { recursive: true });
    const previousSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = sessions;
    const owner = fixture.owner;
    let requests = 0;
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        requests += 1;
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${owner}`);
        return await routeRequest(new Request(`${fixture.origin}${path}`, { ...init, headers }),
          { metaApi: { bearerToken: owner, noAuth: false }, projectFolderRoots: [home] } as NexusHttpServerOpts,
          {} as never, null, createDevProxyRuntimeRef()) ?? new Response(null, { status: 404 });
      },
    };
    let projectId = '';
    let otherProjectId = '';
    try {
      const invalid = await createProjectByName(client, '');
      if (invalid.ok || !invalid.message || requests !== 0) {
        return { ok: false, diff: 'empty project was not rejected before the request' };
      }
      const created = await createProjectByName(client, fixture.project);
      if (!created.ok || !created.project.id) {
        return { ok: false, diff: `project creation failed: ${JSON.stringify(created)}` };
      }
      const other = await createProjectByName(client, fixture.otherProject);
      if (!other.ok || !other.project.id || other.project.id === created.project.id) {
        return { ok: false, diff: `other project creation failed: ${JSON.stringify(other)}` };
      }
      projectId = created.project.id;
      otherProjectId = other.project.id;
      const chat = createSession({ title: fixture.project, origin: 'pwa', projectId }, sessions);
      const missing = await moveChatToProject(client, chat.id, fixture.missingProject);
      if (missing.ok || !missing.message || loadSession(chat.id, sessions)?.meta.projectId !== projectId) {
        return { ok: false, diff: `missing project was not rejected without changing session: ${JSON.stringify(missing)}` };
      }
      const offline = await moveChatToProject({ fetchResponse: async () => { throw new Error('offline'); } }, chat.id, otherProjectId);
      if (offline.ok || !offline.message || loadSession(chat.id, sessions)?.meta.projectId !== projectId) {
        return { ok: false, diff: `offline move was not rejected without changing session: ${JSON.stringify(offline)}` };
      }
      ctx.recorder.event('theme-project-validation', { rejected: invalid.message, missing: missing.message, offline: offline.message, projectId, otherProjectId });
    } finally {
      resetElanousConfigDir();
      if (previousSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousSessionRoot;
    }
    const spec = join(ctx.universeRoot, fixture.spec);
    writeFileSync(spec, JSON.stringify({ ledger: [{ event: fixture.event, data: { projectId, otherProjectId, theme: fixture.theme } }] }));
    const injection = Bun.spawn([process.execPath, fixture.cli, `--test=${join(ctx.universeRoot, fixture.injectionState)}`, 'sim', 'inject', spec, '--json'], {
      cwd: ROOT, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe',
    });
    const [injectionExit, injectionOut, injectionErr] = await Promise.all([
      injection.exited, new Response(injection.stdout).text(), new Response(injection.stderr).text(),
    ]);
    if (injectionExit !== 0) return { ok: false, diff: `CLI injection failed: ${injectionErr}` };
    let injected: { projectId: string; otherProjectId: string; theme: string };
    try {
      const receipt = JSON.parse(injectionOut) as { ledgerRows: Array<{ event: string; data: { projectId: string; otherProjectId: string; theme: string; injected: boolean } }> };
      const row = receipt.ledgerRows.find((entry) => entry.event === fixture.event);
      if (!row?.data.injected || row.data.projectId !== projectId || row.data.otherProjectId !== otherProjectId || row.data.theme !== fixture.theme) throw new Error('wrong injected event');
      injected = row.data;
    } catch (error) {
      return { ok: false, diff: `invalid CLI injection receipt: ${String(error)} ${injectionOut}` };
    }
    const child = Bun.spawn(sceneChildTestCommand([fixture.test]), {
      cwd: ROOT, env: { ...sceneChildTestEnv(), THEME_SCENE_INPUT: JSON.stringify(injected) }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    const output = stdout + stderr;
    const ok = exit === 0 && /\b[1-9]\d* pass\b/.test(output) && /\b0 fail\b/.test(output);
    ctx.recorder.event('theme-provider-regression', { exit, summary: output.match(/\d+ pass[\s\S]*?\d+ fail/)?.[0] ?? 'missing summary' });
    if (!ok) return { ok: false, diff: output.match(/^\(fail\).*$/m)?.[0] ?? `ThemeProvider regression failed: ${output.slice(-600)}` };
    return { ok: true };
  },
}];
