import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from './app-host.js';
import { AppProtectionVault } from './app-protection.js';
import { createAppPublishRenderEntry, withAppPublishRenderEntry } from './app-publish.js';

const manifest = `apiVersion: elanous.app/v0
slug: voice-note
title: Voice notes
frontend:
  kind: static-export
  out: out
tables:
  notes:
    columns:
      id: { type: text, primary: true }
      title: { type: text }
roles:
  owner: { via: nexus-session }
  public: { via: public-read }
rpc:
  list:
    sql: SELECT id, title FROM notes ORDER BY id
    params: {}
    allow: [owner]
`;

function cookieFrom(response: Response, name: string): string {
  const header = response.headers.get('set-cookie') ?? '';
  const match = header.split(/, (?=\w+=)/).map(value => value.split(';', 1)[0]!).find(value => value.startsWith(`${name}=`));
  if (!match) throw new Error(`missing ${name} cookie`);
  return match;
}
function appRequest(host: ReturnType<typeof loadNexusAppHost>['appHost'], path = '/', init?: RequestInit): Promise<Response> {
  return host.handle(new Request(`http://voice-note.app.localhost${path}`, { ...init, headers: { host: 'voice-note.app.localhost', ...(init?.headers ?? {}) } })) as Promise<Response>;
}

test('APPS-PROTECT-PASSWORD gates the app, locks a visitor, and clears cookies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-app-protection-'));
  let now = 1_700_000_000_000;
  try {
    const appDir = join(root, 'voice-note');
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'app.yaml'), manifest);
    writeFileSync(join(appDir, 'out', 'index.html'), '<main>private app</main>');
    const loaded = loadNexusAppHost(root, undefined, {
      dir: join(root, 'sessions'),
      key: 'test-key-0123456789abcdef0123456789abcdef',
      now: () => now,
      protectionDirectory: join(root, 'vault'),
      protectionLockoutMs: 60_000,
    });
    const { appHost } = loaded;
    if (!appHost.slugs.includes('voice-note')) throw new Error(JSON.stringify(loaded.issues));
    appHost.setProtection('voice-note', 'preview', 'correct-word');

    const gate = await appRequest(appHost);
    expect(gate.status).toBe(401);
    expect(await gate.text()).not.toContain('private app');
    let visitor = cookieFrom(gate, 'elanous_app_visitor');
    const wrong = () => appRequest(appHost, '/__protection', {
      method: 'POST', body: new URLSearchParams({ password: 'wrong-word' }),
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: visitor },
    });
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const response = await wrong();
      visitor = cookieFrom(response, 'elanous_app_visitor');
      expect(response.status).toBe(401);
    }
    const locked = await wrong();
    expect(locked.status).toBe(429);
    visitor = cookieFrom(locked, 'elanous_app_visitor');
    expect(appHost.protectionStatus('voice-note', 'preview').lockedVisitors).toBe(1);
    const blocked = await appRequest(appHost, '/', { headers: { cookie: visitor } });
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).not.toContain('private app');

    now += 60_001;
    const accepted = await appRequest(appHost, '/__protection', {
      method: 'POST', body: new URLSearchParams({ password: 'correct-word' }),
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: visitor },
    });
    expect(accepted.status).toBe(303);
    expect(accepted.headers.getSetCookie()).toHaveLength(2);
    const access = cookieFrom(accepted, 'elanous_app_protection');
    const app = await appRequest(appHost, '/index.html', { headers: { cookie: `${visitor}; ${access}` } });
    expect(app.status).toBe(200);
    expect(await app.text()).toContain('private app');
    now += 3_600_000;
    const expired = await appRequest(appHost, '/index.html', { headers: { cookie: access } });
    expect(expired.status).toBe(401);
    expect(await expired.text()).not.toContain('private app');

    appHost.clearProtection('voice-note', 'preview');
    expect(appHost.protectionStatus('voice-note', 'preview').enabled).toBe(false);
    const unprotected = await appRequest(appHost, '/index.html');
    expect(unprotected.status).toBe(200);
    expect(await unprotected.text()).toContain('private app');
    expect(existsSync(join(root, 'voice-note', 'app.json'))).toBe(false);
    const vault = readFileSync(join(root, 'vault', 'app-protection-vault.json'), 'utf8');
    expect(vault).not.toContain('correct-word');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('a corrupt protection vault does not silently disable protection', () => {
  const root = mkdtempSync(join(tmpdir(), 'protection-corrupt-'));
  try {
    writeFileSync(join(root, 'app-protection-vault.json'), '{broken');
    expect(() => new AppProtectionVault({ directory: root })).toThrow();
    writeFileSync(join(root, 'app-protection-vault.json'), 'null');
    expect(() => new AppProtectionVault({ directory: root })).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('published share goes through the real host password gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'protection-share-'));
  const apps = join(root, 'apps');
  try {
    const appDir = join(apps, 'voice-note');
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'app.yaml'), manifest);
    writeFileSync(join(appDir, 'out', 'index.html'), '<main>private app</main>');
    const host = loadNexusAppHost(apps, undefined, { dir: join(root, 'sessions'), key: 'test-key-0123456789abcdef0123456789abcdef' }).appHost;
    const entry = createAppPublishRenderEntry({
      getManifest: slug => host.getManifest(slug), authorizeOwner: () => true,
      rootForApp: slug => join(root, 'published', slug),
      originForApp: () => 'https://voice-note--test.elanous.app',
    });
    const publish = await entry.handleApiRequest(new Request('http://nexus.invalid/v1/apps/voice-note/publish', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markdown: 'Confidential shared content' }),
    }));
    expect(publish?.status).toBe(201);
    const { id } = await publish!.json() as { id: string };
    const wrapped = withAppPublishRenderEntry(host, entry);
    host.setProtection('voice-note', 'preview', 'correct-word');
    const share = (cookie?: string) => wrapped.handle(new Request(`http://voice-note.app.localhost/share/${id}`, { headers: { host: 'voice-note.app.localhost', ...(cookie ? { cookie } : {}) } }));
    const gate = await share();
    expect(gate?.status).toBe(401);
    expect(await gate!.text()).not.toContain('Confidential shared content');
    const visitor = cookieFrom(gate!, 'elanous_app_visitor');
    const accepted = await wrapped.handle(new Request('http://voice-note.app.localhost/__protection', {
      method: 'POST', headers: { host: 'voice-note.app.localhost', cookie: visitor, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'correct-word' }),
    }));
    expect(accepted?.status).toBe(303);
    const access = cookieFrom(accepted!, 'elanous_app_protection');
    const response = await share(`${visitor}; ${access}`);
    expect(response?.status).toBe(200);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(await response!.text()).toContain('Confidential shared content');
    host.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('preview and live public hostnames have separate gates and cookies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'protection-addresses-'));
  try {
    const appDir = join(root, 'voice-note');
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'app.yaml'), manifest);
    writeFileSync(join(appDir, 'out', 'index.html'), '<main>private app</main>');
    const host = loadNexusAppHost(root, undefined, { dir: join(root, 'sessions'), key: 'test-key-0123456789abcdef0123456789abcdef' }, 'alice').appHost;
    const request = async (address: string, path = '/', init?: RequestInit) => await host.handle(new Request(`https://${address}${path}`, {
      ...init, headers: { host: address, ...(init?.headers ?? {}) },
    })) as Response;
    const preview = 'voice-note-sim--alice.elanous.app';
    const live = 'voice-note--alice.elanous.app';
    host.setProtection('voice-note', 'preview', 'preview word');
    expect((await request(preview)).status).toBe(401);
    expect((await request(live)).status).toBe(200);
    const unlocked = await request(preview, '/__protection', { method: 'POST', body: new URLSearchParams({ password: 'preview word' }) });
    expect(unlocked.status).toBe(303);
    expect(unlocked.headers.getSetCookie()).toHaveLength(2);
    expect(unlocked.headers.getSetCookie().every(c => c.includes('; Secure'))).toBe(true);
    const access = cookieFrom(unlocked, 'elanous_app_protection');
    expect((await request(preview, '/', { headers: { cookie: access } })).status).toBe(200);
    host.setProtection('voice-note', 'live', 'live word');
    expect((await request(live, '/', { headers: { cookie: access } })).status).toBe(401);
    expect((await request('voice-note--other.elanous.app', '/', { headers: { cookie: access } })).status).toBe(401);
    host.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a submission interrupted by clearing cannot issue a valid cookie', async () => {
  const root = mkdtempSync(join(tmpdir(), 'protection-interrupted-'));
  try {
    const vault = new AppProtectionVault({ directory: root });
    vault.set('notes', 'preview', 'correct-word');
    let release!: (data: FormData) => void;
    const request = new Request('https://notes.app.localhost/__protection', { method: 'POST' });
    request.formData = () => new Promise<FormData>(resolve => { release = resolve; });
    const pending = vault.guard(request, 'notes', 'preview') as Promise<Response>;
    vault.clear('notes', 'preview');
    const form = new FormData(); form.set('password', 'correct-word'); release(form);
    const response = await pending;
    expect(response.status).toBe(409);
    expect(response.headers.getSetCookie()).toHaveLength(0);
    vault.set('notes', 'preview', 'correct-word');
    expect((vault.guard(new Request('https://notes.app.localhost/'), 'notes', 'preview') as Response).status).toBe(401);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent submissions honor a lock reached while their forms are read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'protection-concurrent-'));
  try {
    const vault = new AppProtectionVault({ directory: root, lockoutMs: 60000 });
    vault.set('notes', 'preview', 'correct-word');
    const visitor = cookieFrom(vault.guard(new Request('https://notes.app.localhost/'), 'notes', 'preview') as Response, 'elanous_app_visitor');
    const releases: ((data: FormData) => void)[] = [];
    const pending = Array.from({ length: 11 }, () => {
      const request = new Request('https://notes.app.localhost/__protection', { method: 'POST', headers: { cookie: visitor } });
      request.formData = () => new Promise<FormData>(resolve => { releases.push(resolve); });
      return vault.guard(request, 'notes', 'preview') as Promise<Response>;
    });
    for (let index = 0; index < releases.length; index++) {
      const form = new FormData(); form.set('password', index === 10 ? 'correct-word' : 'wrong-word'); releases[index]!(form);
    }
    const responses = await Promise.all(pending);
    expect(responses.map(response => response.status)).toEqual([401, 401, 401, 401, 401, 401, 401, 401, 401, 429, 429]);
    expect(vault.status('notes', 'preview').lockedVisitors).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
