import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from '../nexus/apps/app-host.js';
import { handleMyApps } from './routes.js';

test('protection and people routes coexist with app cards and versions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-repair-63466-'));
  let host: ReturnType<typeof loadNexusAppHost>['appHost'] | undefined;
  try {
    const app = join(root, 'notes');
    mkdirSync(join(app, 'out'), { recursive: true });
    writeFileSync(join(app, 'out', 'index.html'), '<main>Notes</main>');
    writeFileSync(join(app, 'app.yaml'), `apiVersion: elanous.app/v0
slug: notes
title: Notes
frontend:
  kind: static-export
  out: out
roles:
  owner: { via: nexus-session }
  viewer: { via: share-link }
  public: { via: public-read }
`);
    const loaded = loadNexusAppHost(root, undefined, { dir: join(root, 'sessions'), key: 'test-key-0123456789abcdef0123456789abcdef', protectionDirectory: join(root, 'vault') });
    host = loaded.appHost;
    expect(host.slugs).toContain('notes');
    const source = { root, host, lifecycles: () => [], versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }) };
    const request = (path: string, init?: RequestInit) => handleMyApps(new Request(`http://localhost/v1/my-apps/hosted%3Anotes${path}`, init), source);
    const protect = await request('/protect', { method: 'POST', body: JSON.stringify({ environment: 'preview', password: 'sample' }) });
    expect(protect.status).toBe(200);
    expect((await protect.json() as any).protection.enabled).toBe(true);
    const card = await request('');
    expect(card.status).toBe(200);
    const body = await card.json() as any;
    expect(body.app.protection.preview.enabled).toBe(true);
    expect(body.app.protection.live.enabled).toBe(false);
    expect(body.app.kind).toBe('site');
    const invite = await request('/people', { method: 'POST', body: JSON.stringify({ name: 'Guest', days: 1 }) });
    expect(invite.status).toBe(201);
    const people = await request('/people');
    expect(people.status).toBe(200);
    expect((await people.json() as any).people.map((person: any) => person.name)).toEqual(['Guest']);
    const versions = await request('/versions');
    expect(versions.status).toBe(200);
    expect((await versions.json() as any).versions).toEqual([]);
    const invalid = await request('/protect', { method: 'POST', body: '{}' });
    expect(invalid.status).toBe(400);
  } finally {
    host?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
