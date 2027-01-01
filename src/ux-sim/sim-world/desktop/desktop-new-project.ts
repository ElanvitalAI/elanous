// DESKTOP-NEW-PROJECT (대표 12-06 16:5x «채팅에서 쉽게 프로젝트를 만들 수 없는 구조 — 이것부터 고쳐야» · DESKTOP-SHELL-REDESIGN §5g) —
// sim scene over the REAL daemon routes (src/nexus/api/http-server.ts routeRequest: POST/GET /v1/projects ·
// PATCH /v1/sessions/store/:id), the REAL policy (graphs/policies/desktop-new-project.yaml) and the REAL page flow
// (apps/pwa/src/lib/new-project.ts — the same functions «+ New project» and «Move to project» call).
// Done-when: no project yet → «Move to project» has nothing to offer (the menu points at New project instead).
// Done-when: a name only → the daemon makes <root>/<policy parent>/<name>, the project is registered, the page goes to that
//            project's chat page with a fresh chat remembered in its slot.
// Done-when: the same name again → «already exists» with the folder's path; «Open it» reuses the same project (no duplicate).
// Done-when: an existing folder from the picker becomes a project once (opening it twice = the same project); a cancelled
//            picker asks the daemon nothing; a bad name is refused before any request.
// Done-when: «Move to project» changes the chat's projectId (to another project · back to No project); a missing project is
//            said in one line and changes nothing.
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createSession, loadSession } from '../../../session/index.js';
import { moveTargets, parseDesktopNewProjectPolicy } from '../../../maturity/desktop-new-project.js';
import {
  createProjectByName,
  moveChatToProject,
  openFolderAsProject,
  openPickedFolder,
  startInProject,
} from '../../../../apps/pwa/src/lib/new-project.js';
import { foldersLike, readFolders } from '../../../../apps/pwa/src/lib/folder-list.js';
import { sessionSlotKey } from '../../../../apps/pwa/src/lib/daemon-session.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const OWNER = 'sim-owner';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-NEW-PROJECT',
  title: '«+ New project» from the chat: a name only makes the folder · an existing folder once · Move to project',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = parseDesktopNewProjectPolicy(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-new-project.yaml'), 'utf8')));
    const home = join(realpathSync(ctx.universeRoot), 'home');
    const config = join(ctx.universeRoot, 'config');
    const sessions = join(ctx.universeRoot, 'sessions');
    mkdirSync(home, { recursive: true });
    mkdirSync(config, { recursive: true });
    mkdirSync(sessions, { recursive: true });
    const previousSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = sessions;
    setElanousConfigDir(config);
    const asked: string[] = [];
    // The page's daemon client, answered by the daemon's real router (same-origin owner bearer).
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        asked.push(`${init?.method ?? 'GET'} ${path}`);
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${OWNER}`);
        const res = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }),
          { metaApi: { bearerToken: OWNER, noAuth: false }, projectFolderRoots: [home] } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        return res ?? new Response(null, { status: 404 });
      },
    };
    const projectsNow = async () => ((await (await client.fetchResponse('/v1/projects')).json()) as { projects: Array<{ id: string; name: string; primaryFolder?: string }> }).projects;
    try {
      // 1 · no project yet.
      check('no project yet: nothing to move a chat to', { projects: (await projectsNow()).length, targets: moveTargets(await projectsNow(), null) }, { projects: 0, targets: [] });

      // 2 · a name only → the daemon makes the folder; the page goes to the project with a fresh chat.
      const made = await createProjectByName(client, '  Shop website ');
      const madeFolder = join(home, ...policy.parent.split('/'), 'Shop website');
      check('a name only: project made with its new folder', made.ok ? { name: made.project.name, folder: made.project.primaryFolder, created: made.created, isDir: statSync(madeFolder).isDirectory() } : made,
        { name: 'Shop website', folder: madeFolder, created: true, isDir: true });
      const shop = made.ok ? made.project : { id: 'missing', name: 'missing' };
      const slots = new Map<string, string>();
      const went: string[] = [];
      const url = await startInProject(client, shop, { storage: { setItem: (k, v) => { slots.set(k, v); } }, newSessionId: () => 'chat-new-1', go: (u) => went.push(u) });
      check('the page switches to the project with a fresh chat in its slot', { url, went, slot: slots.get(sessionSlotKey(shop.id)) },
        { url: `/app/chat/?project=${encodeURIComponent(shop.id)}&new-chat=`, went: [`/app/chat/?project=${encodeURIComponent(shop.id)}&new-chat=`], slot: 'chat-new-1' });

      // 3 · the same name again → already exists, with its path; «Open it» reuses the project.
      const again = await createProjectByName(client, 'Shop website');
      check('the same name again: refused with the existing folder', again.ok ? 'created' : { error: again.error, path: again.existingPath, message: again.message },
        { error: 'folder_exists', path: madeFolder, message: 'A folder named «Shop website» already exists. Open it instead, or pick another name.' });
      const openIt = again.ok || !again.existingPath ? null : await openFolderAsProject(client, again.existingPath);
      check('«Open it» = the same project, no duplicate', { id: openIt?.ok ? openIt.project.id : null, created: openIt?.ok ? openIt.created : null, projects: (await projectsNow()).length }, { id: shop.id, created: false, projects: 1 });

      // 4 · an existing folder from the picker (once) · a cancelled picker · a bad name.
      const blogFolder = join(home, 'code', 'blog');
      mkdirSync(blogFolder, { recursive: true });
      const opened = await openPickedFolder(client, async () => blogFolder);
      const reopened = await openPickedFolder(client, async () => `${blogFolder}/`);
      check('an existing folder becomes a project once', {
        first: opened?.ok ? [opened.project.name, opened.project.primaryFolder, opened.created] : opened,
        second: reopened?.ok ? [reopened.project.id === (opened?.ok ? opened.project.id : ''), reopened.created] : reopened,
      }, { first: ['blog', blogFolder, true], second: [true, false] });
      const before = asked.length;
      const cancelled = await openPickedFolder(client, async () => null);
      const bad = await createProjectByName(client, '../outside');
      check('cancel asks nothing · a bad name is refused before any request', { cancelled, bad: bad.ok ? 'created' : bad.error, asked: asked.length - before, projects: (await projectsNow()).length },
        { cancelled: null, bad: 'invalid_name', asked: 0, projects: 2 });

      // 4b · the same from a list in the page (the page lies over the app of another computer): down, up, a word, and nothing outside the home.
      mkdirSync(join(home, 'code', '빵집'.normalize('NFD')), { recursive: true });
      mkdirSync(join(home, '.hidden'), { recursive: true });
      const top = await readFolders(client), code = await readFolders(client, top?.folders.find((one) => one.name === 'code')?.path);
      check('the list starts at the home of that computer and goes down and up', { top: top?.path, up: top?.parent, hidden: top?.folders.some((one) => one.name.startsWith('.')), code: code?.path, back: code?.parent }, { top: home, up: null, hidden: false, code: join(home, 'code'), back: home });
      check('a word finds a folder, a Korean one too', code ? [foldersLike(code, 'BLO').map((one) => one.name), foldersLike(code, '빵').length, foldersLike(code, 'zz').length] : null, [['blog'], 1, 0]);
      const fromList = await openPickedFolder(client, async () => code?.folders.find((one) => one.name === 'blog')?.path ?? null);
      check('the chosen folder is the same project', fromList?.ok ? [fromList.project.id === (opened?.ok ? opened.project.id : ''), fromList.created] : fromList, [true, false]);
      check('a folder that is gone, or outside, is no list', [await readFolders(client, join(home, 'gone')), await readFolders(client, '/')], [null, null]);

      // 5 · Move to project.
      const chat = createSession({ title: 'Pricing ideas', origin: 'pwa' }, sessions);
      const projects = await projectsNow();
      check('a chat with no project can go to either project', moveTargets(projects, null).map((t) => t.label).sort(), ['Shop website', 'blog']);
      const toShop = await moveChatToProject(client, chat.id, shop.id);
      check('moved to the shop project', { ok: toShop.ok, projectId: loadSession(chat.id, sessions)?.meta.projectId ?? null }, { ok: true, projectId: shop.id });
      check('from the shop project: the other project, then No project', moveTargets(projects, shop.id).map((t) => [t.label, t.projectId === null]), [['blog', false], ['No project', true]]);
      const toNone = await moveChatToProject(client, chat.id, null);
      const toMissing = await moveChatToProject(client, chat.id, '00000000-0000-4000-8000-000000000000');
      check('back to No project · a missing project is one line and changes nothing', { none: toNone.ok, missing: toMissing, projectId: loadSession(chat.id, sessions)?.meta.projectId ?? null },
        { none: true, missing: { ok: false, message: 'That project or chat no longer exists. The list is refreshed.' }, projectId: null });
    } finally {
      resetElanousConfigDir();
      if (previousSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousSessionRoot;
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
