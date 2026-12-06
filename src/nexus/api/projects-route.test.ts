import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { listProjects } from '../../project/project-store.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';
import { isPublicRoute } from './public-routes.js';

const token = 'projects-test-owner';
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'elanous-projects-route-'));
  setElanousConfigDir(root);
});
afterEach(() => {
  resetElanousConfigDir();
  rmSync(root, { recursive: true, force: true });
});

async function request(method: string, body?: unknown, bearer = token, path = '/v1/projects'): Promise<Response> {
  const req = new Request(`http://nexus.test${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const response = await routeRequest(req, { metaApi: { bearerToken: token, noAuth: false }, projectFolderRoots: [join(root, 'allowed')] } as NexusHttpServerOpts,
    {} as never, null, createDevProxyRuntimeRef());
  if (!response) throw new Error('no response from projects route');
  return response;
}

test('GET /v1/projects/folders browses only inside the allowed root and only for the authenticated owner', async () => {
  const allowed = join(realpathSync(root), 'allowed');
  const parent = join(allowed, 'folder space');
  const outside = join(realpathSync(root), 'outside');
  mkdirSync(join(parent, 'child'), { recursive: true });
  mkdirSync(join(parent, '.hidden'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(parent, 'not-a-folder'), 'file');
  symlinkSync(join(parent, 'child'), join(parent, 'link'));
  symlinkSync(outside, join(parent, 'escape'));
  const path = `/v1/projects/folders?path=${encodeURIComponent(parent)}`;
  expect(isPublicRoute('GET', '/v1/projects/folders', { setupMode: false })).toBe(false);
  for (const bearer of ['', 'wrong-owner']) {
    const res = await request('GET', undefined, bearer, path);
    expect(res.status).toBe(401);
  }
  const res = await request('GET', undefined, token, path);
  expect(res.status).toBe(200);
  // dot-folders, files and a symlink that leaves the root are not listed
  expect(await res.json()).toEqual({ path: parent, parent: allowed, folders: [
    { name: 'child', path: join(parent, 'child') },
    { name: 'link', path: join(parent, 'link') },
  ] });
  // with no path the picker opens at the root, which has no parent to climb to
  const top = await request('GET', undefined, token, '/v1/projects/folders');
  expect(await top.json()).toEqual({ path: allowed, parent: null, folders: [{ name: 'folder space', path: parent }] });
  for (const escape of [outside, join(allowed, '..'), join(parent, '..', '..', 'outside'), join(parent, 'escape'), '/']) {
    const refused = await request('GET', undefined, token, `/v1/projects/folders?path=${encodeURIComponent(escape)}`);
    expect(refused.status).toBe(403);
  }
  expect((await request('GET', undefined, token, '/v1/projects/folders?path=relative')).status).toBe(400);
  expect((await request('GET', undefined, token, `/v1/projects/folders?path=${encodeURIComponent(join(parent, 'not-a-folder'))}`)).status).toBe(400);
  expect((await request('GET', undefined, token, `/v1/projects/folders?path=${encodeURIComponent(join(allowed, 'missing'))}`)).status).toBe(404);
});

test('GET and POST /v1/projects require owner authentication and stay off the public routes', async () => {
  for (const method of ['GET', 'POST']) {
    expect(isPublicRoute(method, '/v1/projects', { setupMode: false })).toBe(false);
    expect(isPublicRoute(method, '/v1/projects', { setupMode: true })).toBe(false);
    const res = await request(method, method === 'POST' ? { name: 'Not written' } : undefined, '');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    const wrongBearer = await request(method, method === 'POST' ? { name: 'Not written' } : undefined, 'wrong-owner');
    expect(wrongBearer.status).toBe(401);
  }
  expect(listProjects()).toEqual([]);
});

test('GET /v1/projects/:id/autopsy requires owner authentication', async () => {
  const created = await request('POST', { name: 'Example' });
  const body = await created.json() as { project: { id: string } };
  const path = `/v1/projects/${body.project.id}/autopsy`;
  expect(isPublicRoute('GET', path, { setupMode: false })).toBe(false);
  expect((await request('GET', undefined, '', path)).status).toBe(401);
  expect((await request('GET', undefined, 'wrong-owner', path)).status).toBe(401);
  const response = await request('GET', undefined, token, path);
  expect(response.status).toBe(200);
  const autopsy = await response.json() as { project: { id: string }; attribution: { status: string; reason?: string } };
  expect(autopsy.project.id).toBe(body.project.id);
  expect(autopsy.attribution).toEqual({ status: 'unavailable', reason: 'ledger-project-id-missing' });
  const missing = await request('GET', undefined, token, '/v1/projects/11111111-1111-4111-8111-111111111111/autopsy');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: 'not-found' });
  for (const invalid of ['/v1/projects//autopsy', '/v1/projects/no-id/autopsy',
    `/v1/projects/${body.project.id}/extra/autopsy`, '/v1/projects/%25/autopsy']) {
    const bad = await request('GET', undefined, token, invalid);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_request', reason: 'invalid project id' });
  }
});

test('authenticated POST persists a project and GET lists it from the project store', async () => {
  const allowed = join(realpathSync(root), 'allowed');
  const folder = join(allowed, 'source');
  mkdirSync(folder, { recursive: true });
  const created = await request('POST', { name: 'A', primaryFolder: folder });
  expect(created.status).toBe(201);
  const { project } = await created.json() as { project: { id: string; name: string; primaryFolder: string; createdAt: string } };
  expect(project).toMatchObject({ name: 'A', primaryFolder: folder });
  expect(project.id).toBeTruthy();
  expect(project.createdAt).toBeTruthy();
  expect(listProjects()).toEqual([project]);
  const listed = await request('GET');
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({ projects: [project] });
  const max = await request('POST', { name: 'N'.repeat(80) });
  expect(max.status).toBe(201);
  expect((await max.json() as { project: { name: string; primaryFolder?: string } }).project)
    .toEqual(expect.objectContaining({ name: 'N'.repeat(80) }));
  expect(listProjects()).toHaveLength(2);
});

test('POST rejects a primaryFolder outside the allowed roots with 403 outside_allowed_roots', async () => {
  const allowed = join(realpathSync(root), 'allowed');
  mkdirSync(allowed, { recursive: true });
  const outside = join(realpathSync(root), 'outside');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(allowed, 'escape'));
  for (const escape of [outside, join(allowed, 'escape')]) {
    const refused = await request('POST', { name: 'Escape', primaryFolder: escape });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'outside_allowed_roots' });
  }
  expect(listProjects()).toEqual([]);
});

test('POST rejects missing, blank, oversized, and non-string names before writing', async () => {
  for (const name of [undefined, '', '  ', 'N'.repeat(81), 123, null]) {
    const res = await request('POST', { name });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_name' });
  }
  expect(listProjects()).toEqual([]);
});

test('POST rejects invalid JSON and non-absolute primaryFolder before writing', async () => {
  const malformed = await request('POST', '{oops');
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toEqual({ error: 'invalid_json' });
  const relative = await request('POST', { name: 'Test', primaryFolder: '../wrong' });
  expect(relative.status).toBe(400);
  expect(await relative.json()).toEqual({ error: 'invalid_primary_folder' });
  expect(listProjects()).toEqual([]);
});

test('POST rejects a primaryFolder outside projectFolderRoots with 403 and still accepts an inside-root folder', async () => {
  const allowed = join(realpathSync(root), 'allowed');
  const inside = join(allowed, 'source');
  const outside = join(realpathSync(root), 'outside');
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const refused = await request('POST', { name: 'Outside', primaryFolder: outside });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: 'outside_allowed_roots' });
  expect(listProjects()).toEqual([]);
  const created = await request('POST', { name: 'Inside', primaryFolder: inside });
  expect(created.status).toBe(201);
  const { project } = await created.json() as { project: { name: string; primaryFolder: string } };
  expect(project).toMatchObject({ name: 'Inside', primaryFolder: inside });
  expect(listProjects()).toEqual([expect.objectContaining({ name: 'Inside', primaryFolder: inside })]);
});

test('POST /v1/projects newFolder: makes <root>/<policy parent>/<name> and registers it · an existing folder is 409 with its path', async () => {
  const allowed = join(realpathSync(root), 'allowed');
  mkdirSync(allowed, { recursive: true });
  const made = await request('POST', { name: 'shop site', newFolder: true });
  expect(made.status).toBe(201);
  const madeBody = await made.json() as { project: { name: string; primaryFolder: string }; created: boolean };
  expect({ name: madeBody.project.name, primaryFolder: madeBody.project.primaryFolder, created: madeBody.created })
    .toEqual({ name: 'shop site', primaryFolder: join(allowed, 'Elanous', 'shop site'), created: true });
  expect(realpathSync(join(allowed, 'Elanous', 'shop site'))).toBe(join(allowed, 'Elanous', 'shop site'));
  const again = await request('POST', { name: 'shop site', newFolder: true });
  expect(again.status).toBe(409);
  expect(await again.json()).toEqual({ error: 'folder_exists', path: join(allowed, 'Elanous', 'shop site') });
  for (const name of ['../escape', 'a/b', '.hidden', 'con:x']) {
    const bad = await request('POST', { name, newFolder: true });
    expect([name, bad.status, await bad.json()]).toEqual([name, 400, { error: 'invalid_name' }]);
  }
  const both = await request('POST', { name: 'x', newFolder: true, primaryFolder: allowed });
  expect(both.status).toBe(400);
  expect(listProjects().map((p) => p.name)).toEqual(['shop site']);
});

test('POST /v1/projects: the same real folder (symlink · trailing slash) = the same project · a symlinked parent step outside the roots makes nothing', async () => {
  const real = realpathSync(root);
  const allowed = join(real, 'allowed');
  mkdirSync(join(allowed, 'blog'), { recursive: true });
  symlinkSync(join(allowed, 'blog'), join(allowed, 'blog-link'));
  const first = await request('POST', { name: 'blog', primaryFolder: join(allowed, 'blog') });
  const firstBody = await first.json() as { project: { id: string }; created: boolean };
  expect([first.status, firstBody.created]).toEqual([201, true]);
  for (const path of [join(allowed, 'blog-link'), `${join(allowed, 'blog')}/`]) {
    const again = await request('POST', { name: 'blog', primaryFolder: path });
    const body = await again.json() as { project: { id: string }; created: boolean };
    expect([again.status, body.project.id, body.created]).toEqual([200, firstBody.project.id, false]);
  }
  // The policy's parent step «Elanous» is a symlink that leaves the roots: refused, nothing made outside.
  const outside = join(real, 'outside');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(allowed, 'Elanous'));
  const refused = await request('POST', { name: 'leak', newFolder: true });
  expect([refused.status, await refused.json()]).toEqual([403, { error: 'outside_allowed_roots' }]);
  expect(readdirSync(outside)).toEqual([]);
  expect(listProjects().length).toBe(1);
});
