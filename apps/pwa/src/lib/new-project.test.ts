// DESKTOP-NEW-PROJECT — the page flow of «+ New project» / «Move to project» against a scripted daemon.
import { expect, test } from 'bun:test';
import { DESKTOP_NEW_PROJECT, createProjectByName, moveChatToProject, projectNameForLine, openFolderAsProject, openPickedFolder, sayNoProject, startInProject } from './new-project';
import { ACTIVATE_FAILED_MESSAGE } from './design/open-design-folder';
import { screenWords, type Words } from './screen-words';

function scripted(answers: Record<string, { status: number; body: unknown }>) {
  const asked: string[] = [];
  return {
    asked,
    client: {
      async fetchResponse(path: string, init?: RequestInit) {
        const key = `${init?.method ?? 'GET'} ${path}`;
        asked.push(init?.body ? `${key} ${String(init.body)}` : key);
        const a = answers[key] ?? { status: 404, body: { error: 'not_found' } };
        return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
      },
    },
  };
}

test('the policy pack loads in the page', () => {
  expect(DESKTOP_NEW_PROJECT).toEqual({ parent: 'Elanous', nameMax: 80 });
});

test('a name only asks the daemon to make the folder · 409 keeps the existing path', async () => {
  const ok = scripted({ 'POST /v1/projects': { status: 201, body: { project: { id: 'p1', name: 'Shop', primaryFolder: '/w/me/Elanous/Shop' }, created: true } } });
  expect(await createProjectByName(ok.client, ' Shop ')).toEqual({ ok: true, project: { id: 'p1', name: 'Shop', primaryFolder: '/w/me/Elanous/Shop' }, created: true });
  expect(ok.asked).toEqual(['POST /v1/projects {"name":"Shop","newFolder":true}']);
  const exists = scripted({ 'POST /v1/projects': { status: 409, body: { error: 'folder_exists', path: '/w/me/Elanous/Shop' } } });
  expect(await createProjectByName(exists.client, 'Shop')).toEqual({
    ok: false, error: 'folder_exists', message: 'A folder named «Shop» already exists. Open it instead, or pick another name.', existingPath: '/w/me/Elanous/Shop',
  });
  const none = scripted({});
  expect((await createProjectByName(none.client, 'a/b')).ok).toBe(false);
  expect(none.asked).toEqual([]);
});

test('every reason for no project is said in the language of the screen', async () => {
  const korean: Words = (text, values) => screenWords(text, true, values);
  const said = async (body: unknown, name = '가게') => {
    const made = await createProjectByName(scripted({ 'POST /v1/projects': { status: 409, body } }).client, name);
    return made.ok ? 'made' : sayNoProject(korean, made);
  };
  expect(await said({ error: 'folder_exists', path: '/w/me/Elanous/가게' })).toBe('«가게» 폴더가 이미 있어요. 그 폴더를 열거나 다른 이름을 골라 주세요.');
  for (const error of ['invalid_name', 'outside_allowed_roots', 'folder_unavailable', 'teapot']) expect(await said({ error }), error).toMatch(/^[^A-Za-z]*$/);
  for (const name of ['', 'a/b', '.a', 'x'.repeat(DESKTOP_NEW_PROJECT.nameMax + 1)]) expect(await said({}, name), name).toMatch(/[가-힣]/);
  expect(korean(ACTIVATE_FAILED_MESSAGE)).toMatch(/[가-힣]/);
  const made = await createProjectByName(scripted({ 'POST /v1/projects': { status: 409, body: { error: 'folder_exists' } } }).client, 'Shop');
  expect(made.ok ? '' : sayNoProject((text, values) => screenWords(text, false, values), made)).toBe('A folder named «Shop» already exists. Open it instead, or pick another name.');
});

test('an existing folder: reused when known, registered otherwise · cancel asks nothing', async () => {
  const known = scripted({ 'GET /v1/projects': { status: 200, body: { projects: [{ id: 'p1', name: 'blog', primaryFolder: '/w/me/blog' }] } } });
  expect(await openFolderAsProject(known.client, '/w/me/blog')).toEqual({ ok: true, project: { id: 'p1', name: 'blog', primaryFolder: '/w/me/blog' }, created: false });
  expect(known.asked).toEqual(['GET /v1/projects']);
  const fresh = scripted({ 'GET /v1/projects': { status: 200, body: { projects: [] } }, 'POST /v1/projects': { status: 201, body: { project: { id: 'p2', name: 'api' } } } });
  expect(await openFolderAsProject(fresh.client, '/w/me/api')).toEqual({ ok: true, project: { id: 'p2', name: 'api' }, created: true });
  expect(fresh.asked[1]).toBe('POST /v1/projects {"name":"api","primaryFolder":"/w/me/api"}');
  const cancel = scripted({});
  expect(await openPickedFolder(cancel.client, async () => null)).toBe(null);
  expect(cancel.asked).toEqual([]);
});

test('start in the project: active project told, fresh chat in its slot, its chat page loaded', async () => {
  const s = scripted({ 'POST /v1/desktop/active-project': { status: 200, body: { ok: true } } });
  const slots: Array<[string, string]> = [];
  const went: string[] = [];
  const url = await startInProject(s.client, { id: 'p1', name: 'Shop' }, { storage: { setItem: (k, v) => { slots.push([k, v]); } }, newSessionId: () => 'c-new', go: (u) => went.push(u) });
  expect([url, went, slots.map(([, v]) => v), s.asked]).toEqual(['/app/chat/?project=p1&new-chat=', ['/app/chat/?project=p1&new-chat='], ['c-new'], ['POST /v1/desktop/active-project {"projectId":"p1"}']]);
});

test('move a chat: PATCH projectId · null = No project · 404 is one line', async () => {
  const s = scripted({ 'PATCH /v1/sessions/store/c1': { status: 200, body: { ok: true } } });
  expect(await moveChatToProject(s.client, 'c1', 'p1')).toEqual({ ok: true, message: '' });
  expect(await moveChatToProject(s.client, 'c1', null)).toEqual({ ok: true, message: '' });
  expect(s.asked).toEqual(['PATCH /v1/sessions/store/c1 {"projectId":"p1"}', 'PATCH /v1/sessions/store/c1 {"projectId":null}']);
  expect(await moveChatToProject(s.client, 'gone', 'p1')).toEqual({ ok: false, message: 'That project or chat no longer exists. The list is refreshed.' });
});

test('a folder name for a request typed in the chat', () => {
  for (const [line, name] of [
    ['동네 빵집 홈페이지 만들어 줘', '동네 빵집 홈페이지'], ['홈페이지 만들어줘', '홈페이지'], ['우리 가게 메뉴판 하나 만들어 주세요!', '우리 가게 메뉴판'],
    ['Make me a home page', 'Make me a home page'], ['만들어 줘', '만들어 줘'], ['../../etc: "x"?', 'etc x'], ['...', 'Elanous project'],
    ['a'.repeat(200), 'a'.repeat(40)],
  ] as const) expect(projectNameForLine(line)).toBe(name);
});
