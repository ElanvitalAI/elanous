import { expect, test } from 'bun:test';
import { createDesignBoard, designBoardHref, getDesignBoard, listDesignBoards, saveDesignBoard, type DesignBoard } from './design-boards-client';
import { withProject } from './design-project';

type Call = { path: string; init?: RequestInit };
function fake(responder: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  return { calls, client: { fetchResponse: async (path: string, init?: RequestInit) => { calls.push({ path, init }); return responder({ path, init }); } } };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const board: DesignBoard = { schema: 1, id: 'b1', projectId: 'p', title: 'B', activeDevice: 'web', themeTokens: {}, components: {}, steps: [], frames: [], updatedAt: '2026-12-12T00:00:00.000Z' };

test('list passes rows and the empty reason through · offline never throws', async () => {
  const ok = fake(() => json({ ok: true, repoRoot: '/p', reason: null, boards: [{ id: 'b1', title: 'B' }] }));
  expect(await listDesignBoards(ok.client)).toMatchObject({ boards: [{ id: 'b1' }], reason: null, repoRoot: '/p' });
  expect(ok.calls[0]!.path).toBe('/v1/design/boards');
  const none = fake(() => json({ ok: true, repoRoot: null, reason: 'no-repository', boards: [] }));
  expect(await listDesignBoards(none.client)).toMatchObject({ boards: [], reason: 'no-repository' });
  const down = fake(() => { throw new Error('net'); });
  expect(await listDesignBoards(down.client)).toEqual({ boards: [], components: [], reason: 'offline', repoRoot: null });
});

test('get / create / save hit the right method and path · refusals carry reasons', async () => {
  const f = fake(({ init }) => (init?.method === 'PUT' ? json({ ok: false, reason: 'invalid-board', errors: ['x'] }, 400) : json({ ok: true, board })));
  expect(await getDesignBoard(f.client, 'b 1')).toEqual({ ok: true, board });
  expect(f.calls[0]!.path).toBe('/v1/design/boards/b%201');
  expect(await createDesignBoard(f.client, { title: 'New' })).toEqual({ ok: true, board });
  expect(f.calls[1]!.init?.method).toBe('POST');
  expect(JSON.parse(String(f.calls[1]!.init?.body))).toEqual({ title: 'New' });
  expect(await saveDesignBoard(f.client, board)).toEqual({ ok: false, reason: 'invalid-board', errors: ['x'], status: 400 });
  expect(f.calls[2]!.path).toBe('/v1/design/boards/b1');
  expect(designBoardHref('a b')).toBe('/design/board?id=a%20b');
});

test('the page project rides on every Design call and link (?project=) · none → unchanged', async () => {
  const f = fake(() => json({ ok: true, repoRoot: '/p', reason: null, boards: [], components: [{ id: 'c1', name: 'Card', layerCount: 1 }] }));
  expect((await listDesignBoards(f.client, 'p 1')).components).toEqual([{ id: 'c1', name: 'Card', layerCount: 1 }]);
  expect(f.calls[0]!.path).toBe('/v1/design/boards?project=p%201');
  await listDesignBoards(f.client, null);
  expect(f.calls[1]!.path).toBe('/v1/design/boards');
  expect(withProject('/design/board?id=b1', 'p1')).toBe('/design/board?id=b1&project=p1');
  expect(withProject('/design/board?id=b1', null)).toBe('/design/board?id=b1');
});
