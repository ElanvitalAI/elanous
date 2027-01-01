import { strictEqual } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createAppPublishRenderEntry, withAppPublishRenderEntry } from '../../../nexus/apps/app-publish.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { openAppVersionStore } from '../../../nexus/apps/app-versions.js';
import type { SimWorldScenario } from '../types.js';

const manifest = `apiVersion: elanous.app/v0
slug: protected-app
title: Protected app
frontend:
  kind: static-export
  out: out
roles:
  public: { via: public-read }
`;

function cookieFrom(response: Response, name: string): string {
  const header = response.headers.get('set-cookie') ?? '';
  const match = header.split(/, (?=\w+=)/).map(value => value.split(';', 1)[0]!).find(value => value.startsWith(`${name}=`));
  if (!match) throw new Error(`missing ${name} cookie`);
  return match;
}

async function request(host: ReturnType<typeof loadNexusAppHost>['appHost'], path = '/', init?: RequestInit): Promise<Response> {
  return await host.handle(new Request(`http://protected-app.app.localhost${path}`, {
    ...init,
    headers: { host: 'protected-app.app.localhost', ...(init?.headers ?? {}) },
  })) as Response;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROTECT-PASSWORD',
  title: 'A password in front of an app, set with one press',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot || tmpdir(), `protect-password-${ctx.seed}-`));
    let now = 1_700_000_000_000;
    const password = `generated-${ctx.seed}-${Date.now()}-${Math.random()}`;
    try {
      const appDir = join(root, 'protected-app');
      mkdirSync(join(appDir, 'out'), { recursive: true });
      writeFileSync(join(appDir, 'app.yaml'), manifest);
      writeFileSync(join(appDir, 'out', 'index.html'), '<main>private app</main>');
      const loaded = loadNexusAppHost(root, undefined, {
        dir: join(root, 'sessions'),
        key: 'sim-key-0123456789abcdef0123456789abcdef',
        now: () => now,
        protectionDirectory: join(root, 'vault'),
        protectionLockoutMs: 60_000,
      });
      const host = loaded.appHost;
      strictEqual(loaded.issues.length, 0, 'app fixture must mount');
      const source = { root, host, lifecycles: () => [], versions: () => openAppVersionStore(join(root, 'versions')) };
      const ownerPath = 'http://nexus.invalid/v1/my-apps/hosted%3Aprotected-app';
      const configured = await handleMyApps(new Request(`${ownerPath}/protect`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ environment: 'preview', password }),
      }), source);
      strictEqual(configured.status, 200, 'the owner protection action enables preview protection');

      const firstGate = await request(host);
      strictEqual(firstGate.status, 401, 'a visitor without the word sees the gate');
      strictEqual((await firstGate.text()).includes('private app'), false, 'the gate must not reveal app content');
      let firstVisitor = cookieFrom(firstGate, 'elanous_app_visitor');
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const wrong = await request(host, '/__protection', {
          method: 'POST',
          body: new URLSearchParams({ password: `wrong-${attempt}` }),
          headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: firstVisitor },
        });
        strictEqual(wrong.status, 401, 'the first visitor remains allowed to retry');
        firstVisitor = cookieFrom(wrong, 'elanous_app_visitor');
      }
      const accepted = await request(host, '/__protection', {
        method: 'POST',
        body: new URLSearchParams({ password }),
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: firstVisitor },
      });
      strictEqual(accepted.status, 303, 'the correct word grants access');
      const firstAccess = cookieFrom(accepted, 'elanous_app_protection');
      const app = await request(host, '/index.html', { headers: { cookie: `${firstVisitor}; ${firstAccess}` } });
      strictEqual(app.status, 200, 'the visitor with the word reaches the app');
      strictEqual((await app.text()).includes('private app'), true, 'the granted response contains the app');
      const entry = createAppPublishRenderEntry({ getManifest: slug => host.getManifest(slug), authorizeOwner: () => true,
        rootForApp: slug => join(root, 'published', slug), originForApp: () => 'https://protected-app--example.elanous.app' });
      const published = await entry.handleApiRequest(new Request('http://nexus.invalid/v1/apps/protected-app/publish', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markdown: 'private shared content' }),
      }));
      strictEqual(published?.status, 201, 'publishing the app fixture succeeds');
      const shareId = (await published!.json() as { id: string }).id;
      const wrapped = withAppPublishRenderEntry(host, entry);
      const shared = (cookie?: string) => wrapped.handle(new Request(`http://protected-app.app.localhost/share/${shareId}`, {
        headers: { host: 'protected-app.app.localhost', ...(cookie ? { cookie } : {}) },
      }));
      const shareGate = await shared();
      strictEqual(shareGate?.status, 401, 'published content is also gated without the word');
      strictEqual((await shareGate!.text()).includes('private shared content'), false, 'the share gate does not reveal the content');
      const shareAccess = await shared(`${firstVisitor}; ${firstAccess}`);
      strictEqual(shareAccess?.status, 200, 'the password cookie unlocks the published content');
      strictEqual(shareAccess?.headers.get('cache-control'), 'no-store', 'protected published content cannot be cached publicly');
      strictEqual((await shareAccess!.text()).includes('private shared content'), true, 'the authorized share contains the content');

      const secondGate = await request(host);
      let secondVisitor = cookieFrom(secondGate, 'elanous_app_visitor');
      for (let attempt = 0; attempt < 9; attempt += 1) {
        const wrong = await request(host, '/__protection', {
          method: 'POST',
          body: new URLSearchParams({ password: `other-${attempt}` }),
          headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: secondVisitor },
        });
        strictEqual(wrong.status, 401, 'the tenth attempt is the first lockout response');
        secondVisitor = cookieFrom(wrong, 'elanous_app_visitor');
      }
      const locked = await request(host, '/__protection', {
        method: 'POST',
        body: new URLSearchParams({ password: `other-final` }),
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: secondVisitor },
      });
      strictEqual(locked.status, 429, 'ten wrong attempts lock the visitor');
      secondVisitor = cookieFrom(locked, 'elanous_app_visitor');
      strictEqual(host.protectionStatus('protected-app', 'preview').lockedVisitors, 1, 'the owner status shows one locked visitor');
      const ownerResponse = await handleMyApps(new Request(ownerPath), source);
      strictEqual(ownerResponse.status, 200, 'the owner page can read protection status');
      const owner = await ownerResponse.json() as { app: { protection: { preview: { lockedVisitors: number }; live: { enabled: boolean } } } };
      strictEqual(owner.app.protection.preview.lockedVisitors, 1, 'the owner page data shows one locked visitor');
      strictEqual(owner.app.protection.live.enabled, false, 'preview protection does not enable live protection');
      const blocked = await request(host, '/', { headers: { cookie: secondVisitor } });
      strictEqual(blocked.status, 429, 'a locked visitor remains blocked');
      strictEqual((await blocked.text()).includes('private app'), false, 'lockout does not reveal app content');
      now += 60_001;
      strictEqual((await request(host, '/__protection', {
        method: 'POST',
        body: new URLSearchParams({ password }),
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: secondVisitor },
      })).status, 303, 'the policy duration ends the lockout');

      const cleared = await handleMyApps(new Request(`${ownerPath}/protect`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ environment: 'preview', enabled: false }),
      }), source);
      strictEqual(cleared.status, 200, 'the owner action clears preview protection');
      strictEqual(host.protectionStatus('protected-app', 'preview').enabled, false, 'clearing disables protection');
      const afterClear = await request(host, '/index.html', { headers: { cookie: firstAccess } });
      strictEqual(afterClear.status, 200, 'clearing ends the gate for old cookies');
      strictEqual((await afterClear.text()).includes('private app'), true, 'clearing preserves the app response');
      host.setProtection('protected-app', 'preview', password);
      const stale = await request(host, '/index.html', { headers: { cookie: firstAccess } });
      strictEqual(stale.status, 401, 'a cookie issued before clearing cannot unlock newly enabled protection');
      strictEqual((await stale.text()).includes('private app'), false, 'a revoked cookie cannot reveal app content');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
