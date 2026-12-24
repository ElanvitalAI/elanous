// CHAT-PLACE-PANEL: one panel shows where the chat works — its folder, instructions, memory, results and running work.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { ProjectStore } from '../../../project/project-store.js';
import { loadProjectContextPolicy } from '../../../project/project-context.js';
import { handleSessionsStorePlace } from '../../../nexus/api/sessions-store.js';
import type { MetaApiOpts } from '../../../nexus/api/meta-api.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-PLACE-PANEL',
  title: 'A chat panel names its place and an empty line is not an error',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(configRoot, { recursive: true });
    const projects = new ProjectStore(configRoot);
    const folder = join(ctx.universeRoot, 'proj');
    mkdirSync(folder, { recursive: true });
    const project = projects.create({ name: 'place', primaryFolder: folder });
    const withFolder = createSession({ title: 'chat with a folder', projectId: project.id }, root);
    appendMessage(withFolder.id, { role: 'user', content: 'where do you work?', ts: new Date().toISOString() }, root);
    const policy = loadProjectContextPolicy();
    const deps = { load: (id: string) => loadSession(id, root), configRoot };
    const opts = { noAuth: true } as MetaApiOpts;
    const place = async (id: string) => {
      const response = await handleSessionsStorePlace(new Request(`http://localhost/place/${id}`), id, opts, deps);
      return { status: response.status, body: await response.json() as { ok?: boolean; place?: Record<string, unknown> } };
    };
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const main = await place(withFolder.id);
    check('place request succeeds', main.status, 200);
    check('place resolves ok', main.body.ok, true);
    check('place names the chat instance', typeof main.body.place?.instance, 'string');
    check('place names the folder', main.body.place?.folder, folder);
    check('place names the instruction files', main.body.place?.instructions, policy.instructionFiles.join(', '));
    check('place names the memory folder', main.body.place?.memory, policy.contextFolder);
    check('place names the result rows', main.body.place?.results, 1);
    check('place marks running work', main.body.place?.running, true);
    const bare = createSession({ title: 'chat without a folder' }, root);
    const empty = await place(bare.id);
    check('folder-less chat is not an error', empty.status, 200);
    check('folder-less chat resolves ok', empty.body.ok, true);
    check('folder-less chat shows an empty folder line', empty.body.place?.folder, '');
    check('folder-less chat shows empty instructions', empty.body.place?.instructions, '');
    check('folder-less chat shows empty memory', empty.body.place?.memory, '');
    check('folder-less chat shows zero results', empty.body.place?.results, 0);
    // 진행 중 줄은 시간 기준(updatedAt < 10m) — 갓 만든 세션은 true 가 맞다.
    check('folder-less chat names running work as a boolean', typeof empty.body.place?.running, 'boolean');
    const folderless = projects.create({ name: 'folderless' });
    const bound = createSession({ title: 'chat on a folder-less project', projectId: folderless.id }, root);
    const boundPlace = await place(bound.id);
    check('folder-less project still resolves ok', boundPlace.body.ok, true);
    check('folder-less project shows an empty folder line', boundPlace.body.place?.folder, '');
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];