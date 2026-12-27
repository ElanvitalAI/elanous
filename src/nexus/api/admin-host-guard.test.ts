import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueTempToken } from '../../auth/temp-tokens.js';
import { getElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import {
  ADMIN_NEXUS_APP_ENTRY,
  ADMIN_NEXUS_HOST,
  guardAdminNexusHostRequest,
  HQ_WEB_TOKEN_LABEL,
  isAdminNexusHostRequest,
} from './admin-host-guard.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';

const OPERATOR_TOKEN = 'op-secret-bearer-token-for-admin-host-test';
let webSession = '';
const configBefore = getElanousConfigDir();
const configHere = mkdtempSync(join(tmpdir(), 'admin-host-tokens-'));
beforeAll(() => { setElanousConfigDir(configHere); webSession = issueTempToken({ label: `${HQ_WEB_TOKEN_LABEL}.laptop` }).token; });
afterAll(() => { setElanousConfigDir(configBefore); rmSync(configHere, { recursive: true, force: true }); });

function makeServerOpts(overrides: Partial<NexusHttpServerOpts> = {}): NexusHttpServerOpts {
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const eventBus = new NexusEventBus();
  state.bus = eventBus;
  const registry = new TabRegistry(state);
  return {
    state,
    eventBus,
    registry,
    metaApi: { bearerToken: OPERATOR_TOKEN, noAuth: false },
    ...overrides,
  };
}

const fakeServer = {
  upgrade: () => false,
  requestIP: () => ({ address: '127.0.0.1' }),
};

async function dispatch(req: Request, opts: NexusHttpServerOpts): Promise<Response | undefined> {
  return routeRequest(req, opts, fakeServer, null, createDevProxyRuntimeRef());
}

describe('ADMIN-ELANOUS-AI-HQ-NEXUS: admin.elanous.ai default-deny operator-only guard', () => {
  test('unauthenticated HTML navigation to admin.elanous.ai returns 401 operator login screen with no-store', async () => {
    const opts = makeServerOpts();
    const res = await dispatch(
      new Request(`https://${ADMIN_NEXUS_HOST}/`, {
        method: 'GET',
        headers: { host: ADMIN_NEXUS_HOST, accept: 'text/html' },
      }),
      opts,
    );
    expect(res?.status).toBe(401);
    expect(res?.headers.get('content-type')).toContain('text/html');
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(res?.headers.get('www-authenticate')).toContain(ADMIN_NEXUS_HOST);
    expect(await res?.text()).toContain('Operator Sign-In Required');
  });

  test('zero path exposure: every previously public or static path on admin.elanous.ai returns 401 without operator auth', async () => {
    const staticDir = mkdtempSync(join(tmpdir(), 'admin-host-pwa-'));
    try {
      mkdirSync(staticDir, { recursive: true });
      writeFileSync(join(staticDir, 'index.html'), '<html><body>HQ PWA</body></html>');
      const opts = makeServerOpts({ staticDir });
      const paths = [
        '/',
        '/app',
        '/app/',
        '/app/index.html',
        '/v1/health',
        '/v1/nexus',
        '/v1/nexus/tabs',
        '/v1/nexus/templates',
        '/v1/me',
        '/v1/push/vapid-public-key',
        '/unknown-probe',
      ];
      for (const path of paths) {
        const res = await dispatch(
          new Request(`https://${ADMIN_NEXUS_HOST}${path}`, {
            method: 'GET',
            headers: { host: ADMIN_NEXUS_HOST, accept: 'application/json' },
          }),
          opts,
        );
        expect(res?.status).toBe(401);
        expect(res?.headers.get('cache-control')).toBe('no-store');
      }
    } finally {
      rmSync(staticDir, { recursive: true, force: true });
    }
  });

  test('fails closed against bypasses: noAuth=true, same-origin shortcut, member emt_* token, setup elsb_* token, missing bearer, and Host spoofing', async () => {
    // 1) Even with metaApi.noAuth=true and loopback same-origin headers, admin.elanous.ai stays 401
    const noAuthOpts = makeServerOpts({ metaApi: { bearerToken: OPERATOR_TOKEN, noAuth: true } });
    const sameOriginAttempt = await dispatch(
      new Request(`https://${ADMIN_NEXUS_HOST}/v1/health`, {
        headers: {
          host: ADMIN_NEXUS_HOST,
          origin: `https://${ADMIN_NEXUS_HOST}`,
          'sec-fetch-site': 'same-origin',
        },
      }),
      noAuthOpts,
    );
    expect(sameOriginAttempt?.status).toBe(401);

    // 2) Member token (emt_*) and setup token (elsb_*) never unlock admin.elanous.ai
    const opts = makeServerOpts();
    for (const token of ['emt_member_token_sample', 'elsb_setup_token_sample', 'wrong-token']) {
      const res = await dispatch(
        new Request(`https://${ADMIN_NEXUS_HOST}/v1/nexus`, {
          headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${token}` },
        }),
        opts,
      );
      expect(res?.status).toBe(401);
    }

    // 3) Missing metaApi or unset bearerToken fails closed with 401
    const noMetaRes = guardAdminNexusHostRequest(
      new Request(`https://${ADMIN_NEXUS_HOST}/v1/health`, {
        headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${OPERATOR_TOKEN}` },
      }),
      undefined,
    );
    expect(noMetaRes?.status).toBe(401);

    const noBearerRes = guardAdminNexusHostRequest(
      new Request(`https://${ADMIN_NEXUS_HOST}/v1/health`, {
        headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${OPERATOR_TOKEN}` },
      }),
      { noAuth: true },
    );
    expect(noBearerRes?.status).toBe(401);

    // 4) Host header targeting admin.elanous.ai over loopback URL or mismatched Host on admin URL both fail closed
    const viaLoopbackWithAdminHost = await dispatch(
      new Request('http://127.0.0.1:19999/v1/health', {
        headers: { host: ADMIN_NEXUS_HOST },
      }),
      opts,
    );
    expect(viaLoopbackWithAdminHost?.status).toBe(401);

    const mismatchedHostHeader = await dispatch(
      new Request(`https://${ADMIN_NEXUS_HOST}/v1/health`, {
        headers: { host: 'evil.example', authorization: `Bearer ${OPERATOR_TOKEN}` },
      }),
      opts,
    );
    expect(mismatchedHostHeader?.status).toBe(401);
  });

  test('the long-lived owner key and other short owner tokens do not open it, while they still work at home', async () => {
    const opts = makeServerOpts();
    const others = [OPERATOR_TOKEN, issueTempToken({ label: 'temp' }).token, issueTempToken({ label: 'hq-desktop.mba' }).token,
      issueTempToken({ label: `${HQ_WEB_TOKEN_LABEL}x` }).token, issueTempToken({ label: HQ_WEB_TOKEN_LABEL, now: Date.now() - 86_400_000, ttlMs: 1000 }).token];
    for (const token of others) for (const path of ['/', '/app', '/v1/nexus/tabs', '/v1/health']) {
      const res = await dispatch(new Request(`https://${ADMIN_NEXUS_HOST}${path}`, { headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${token}` } }), opts);
      expect(res?.status).toBe(401);
    }
    const home = (token: string) => dispatch(new Request('http://127.0.0.1:19999/v1/nexus/tabs', { headers: { authorization: `Bearer ${token}` } }), opts);
    expect((await home(OPERATOR_TOKEN))?.status).toBe(200);
    expect((await home('wrong'))?.status).toBe(401);
    expect(guardAdminNexusHostRequest(new Request(`https://${ADMIN_NEXUS_HOST}/v1/nexus/tabs`, { headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${webSession}` } }), opts.metaApi)).toBeUndefined();
  });

  test('authenticated operator on admin.elanous.ai redirects / -> /app, serves /app PWA and /v1/health, and stays isolated from member appHost', async () => {
    const staticDir = mkdtempSync(join(tmpdir(), 'admin-host-authed-'));
    let appHostCalled = 0;
    try {
      mkdirSync(staticDir, { recursive: true });
      writeFileSync(join(staticDir, 'index.html'), '<html><body>HQ Admin PWA</body></html>');
      const opts = makeServerOpts({
        staticDir,
        appHost: {
          handle: () => {
            appHostCalled++;
            return new Response('member app leaked', { status: 200 });
          },
        } as unknown as NexusHttpServerOpts['appHost'],
      });

      const rootRes = await dispatch(
        new Request(`https://${ADMIN_NEXUS_HOST}/`, {
          headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${webSession}` },
        }),
        opts,
      );
      expect(rootRes?.status).toBe(302);
      expect(rootRes?.headers.get('location')).toBe(ADMIN_NEXUS_APP_ENTRY);
      expect(rootRes?.headers.get('cache-control')).toBe('no-store');

      const appRes = await dispatch(
        new Request(`https://${ADMIN_NEXUS_HOST}/app`, {
          headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${webSession}` },
        }),
        opts,
      );
      expect(appRes?.status).toBe(200);
      expect(await appRes?.text()).toContain('HQ Admin PWA');

      const healthRes = await dispatch(
        new Request(`https://${ADMIN_NEXUS_HOST}/v1/health`, {
          headers: { host: ADMIN_NEXUS_HOST, authorization: `Bearer ${webSession}` },
        }),
        opts,
      );
      expect(healthRes?.status).toBe(200);
      expect(appHostCalled).toBe(0);

      // Non-admin loopback host keeps existing behavior untouched
      expect(isAdminNexusHostRequest(new Request('http://127.0.0.1:19999/v1/health'))).toBe(false);
      const loopbackHealth = await dispatch(new Request('http://127.0.0.1:19999/v1/health'), makeServerOpts());
      expect(loopbackHealth?.status).toBe(200);
    } finally {
      rmSync(staticDir, { recursive: true, force: true });
    }
  });
});
