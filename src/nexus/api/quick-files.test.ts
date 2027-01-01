import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleQuickFiles } from './quick-files.js';
import { QUICK_FILES_PATH } from './rest-route-paths.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';

test('shipped route requires the owner credential', async () => {
  const opts = { metaApi: { bearerToken: 'fixture-owner' } } as NexusHttpServerOpts;
  const call = (token?: string) => routeRequest(new Request(`http://127.0.0.1${QUICK_FILES_PATH}?q=test`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }), opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, { get: () => null } as never);
  const root = await mkdtemp(join(tmpdir(), 'quick-files-config-'));
  const old = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    expect((await call())?.status).toBe(401);
    expect((await call('incorrect'))?.status).toBe(401);
    expect((await call('fixture-owner'))?.status).toBe(200);
  } finally {
    if (old) setElanousConfigDir(old, source); else resetElanousConfigDir();
    await rm(root, { recursive: true, force: true });
  }
});

test('search and inbound event routes coexist on the shipped router', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quick-files-both-routes-'));
  const old = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    const opts = { metaApi: { bearerToken: 'fixture-owner' } } as NexusHttpServerOpts;
    const call = (path: string, headers: HeadersInit = {}) => routeRequest(
      new Request(`http://127.0.0.1${path}`, { headers }), opts,
      { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, { get: () => null } as never,
    );
    for (const path of ['/v1/event-rules/in', '/v1/event-rules/in/example']) {
      const response = await call(path);
      expect(response?.status).toBe(405);
      expect(await response?.json()).toEqual({ ok: false, result: 'method-not-allowed' });
    }
    expect((await call('/v1/quick/files?q=test'))?.status).toBe(401);
    const response = await call('/v1/quick/files?q=test', { authorization: 'Bearer fixture-owner' });
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ files: [] });
  } finally {
    if (old) setElanousConfigDir(old, source); else resetElanousConfigDir();
    await rm(root, { recursive: true, force: true });
  }
});

test('quick files route returns an empty result when system search stalls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quick-files-route-timeout-'));
  try {
    let signal: AbortSignal | undefined;
    const started = performance.now();
    const response = await handleQuickFiles(new Request(`http://localhost${QUICK_FILES_PATH}?q=report`), {
      sharedFolders: [root],
      reader: async (_query, abort) => { signal = abort; return new Promise(() => {}); },
    });
    expect(await response.json()).toEqual({ files: [] });
    expect(signal?.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000); // not-policy: scheduling tolerance for a 300 ms timeout
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('quick files route returns only names within shared folders and does not cache', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quick-files-route-'));
  try {
    const visible = join(root, '계약.txt');
    const hidden = join(root, '.private');
    await mkdir(hidden);
    await Promise.all([writeFile(visible, 'private contents'), writeFile(join(hidden, '계약.txt'), 'secret')]);
    const request = new Request(`http://localhost${QUICK_FILES_PATH}?q=${encodeURIComponent('계약')}`);
    const response = await handleQuickFiles(request, { sharedFolders: [root], reader: async () => [visible, join(hidden, '계약.txt')] });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json() as { files: Array<{ name: string }> };
    expect(body.files.map(file => file.name)).toEqual(['계약.txt']);
    expect(JSON.stringify(body)).not.toContain('private contents');
    expect((await handleQuickFiles(new Request(`http://localhost${QUICK_FILES_PATH}`, { method: 'POST' }))).status).toBe(405);
  } finally { await rm(root, { recursive: true, force: true }); }
});
