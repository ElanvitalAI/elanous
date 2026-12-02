import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../nexus/api/event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from '../../nexus/api/http-server.js';
import { handlePluginReadinessRequest, type PluginReadinessRouteOptions } from '../../nexus/api/plugin-readiness-route.js';
import { createNexusState } from '../../nexus/state/state.js';
import { TabRegistry } from '../../nexus/state/tab-registry.js';
import { setPluginCredentials } from './plugin-credentials.js';
import {
  evaluatePluginReadiness,
  listPluginReadinessStatuses,
  loadPluginReadinessPolicy,
} from './plugin-readiness.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function seedInstalledPlugin(
  root: string,
  name: string,
  requiredFields: readonly string[],
  ext?: Record<string, unknown>,
): void {
  const pkgDir = join(root, 'plugins', 'local', name, '1.0.0');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'plugin.ts'), 'export default {}');
  writeFileSync(
    join(pkgDir, 'plugin.json'),
    JSON.stringify({
      id: name,
      version: '1.0.0',
      main: './plugin.ts',
      ...(ext ? { extensions: { 'ai.elanous': ext } } : {}),
      contributes: {
        connectors: [
          {
            id: `${name}-conn`,
            fields: requiredFields.map((field) => ({ name: field })),
          },
        ],
      },
    }),
  );
}

function dispatchNexus(
  req: Request,
  pluginReadiness: PluginReadinessRouteOptions,
  wiredAuth = true,
) {
  const bus = new NexusEventBus();
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts: NexusHttpServerOpts = {
    state,
    registry: new TabRegistry(state),
    eventBus: bus,
    pluginReadiness,
    ...(wiredAuth ? { metaApi: { bearerToken: 'owner-token', noAuth: false } } : {}),
  };
  return routeRequest(
    req,
    opts,
    { requestIP: () => ({ address: '203.0.113.1' }) } as never,
    null,
    createDevProxyRuntimeRef(),
  );
}

describe('PLUGIN-READINESS-STATUS — readiness checklist, degradation & Nexus route', () => {
  test('declarative policy loads cleanly', () => {
    const policy = loadPluginReadinessPolicy();
    expect(policy.policyId).toBe('plugin-readiness-status');
    expect(policy.neverExposeSecretValues).toBe(true);
    expect(policy.allowKeylessDegraded).toBe(true);
    expect(policy.allowCreditEditionFallback).toBe(true);
    expect(policy.statuses).toEqual(['ready', 'degraded', 'blocked']);
  });

  test('records live signals via Nexus POST route, invalidates stale key validation on credential change, preserves null for unmeasured signals, and never leaks secrets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-readiness-'));
    temps.push(root);
    seedInstalledPlugin(root, 'market-feed', ['api_key']);
    seedInstalledPlugin(root, 'search-lite', ['api_key'], { keylessSupported: true });
    seedInstalledPlugin(root, 'credit-pro', ['api_key']);
    seedInstalledPlugin(root, 'strict-vault', ['api_key', 'api_secret']);

    const secretToken = 'super-secret-value-never-expose-9999';
    setPluginCredentials('market-feed', { api_key: secretToken }, root);

    // Unmeasured plugin keeps null for creditsAvailable and quotaBalance.exhausted (never fabricates false).
    const unmeasured = evaluatePluginReadiness('strict-vault', { root });
    expect(unmeasured.creditsAvailable).toBeNull();
    expect(unmeasured.quotaBalance.exhausted).toBeNull();
    expect(unmeasured.keyValidationPassed).toBeNull();
    expect(unmeasured.status).toBe('blocked');

    // Unauthenticated GET and POST are rejected fail-closed with 401.
    expect((await dispatchNexus(new Request('http://localhost/v1/plugins/readiness'), { root }))?.status).toBe(401);
    expect((await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/market-feed/signals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keyValidationPassed: true }),
      }),
      { root },
    ))?.status).toBe(401);

    // Record measured signals through the live Nexus POST /v1/plugins/readiness/:name/signals route.
    const authHeaders = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };
    const postMarket = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/market-feed/signals', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          keyValidationPassed: true,
          quotaBalance: { remainingPercent: 82, balanceLabel: '82% left' },
        }),
      }),
      { root },
    );
    expect(postMarket?.status).toBe(200);

    const postCredit = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/credit-pro/signals', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ creditsAvailable: true }),
      }),
      { root },
    );
    expect(postCredit?.status).toBe(200);

    const postStrict = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/strict-vault/signals', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ keyValidationPassed: false }),
      }),
      { root },
    );
    expect(postStrict?.status).toBe(200);

    // Query live Nexus GET /v1/plugins/readiness and verify full snapshot + zero secret leakage.
    const routedList = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness', { headers: { authorization: 'Bearer owner-token' } }),
      { root },
    );
    expect(routedList?.status).toBe(200);
    expect(routedList?.headers.get('cache-control')).toBe('no-store');
    const routedListText = await routedList!.text();
    expect(routedListText).not.toContain(secretToken);

    const snapshot = listPluginReadinessStatuses({ root, extraPluginNames: ['not-installed-yet'] });
    const byName = new Map(snapshot.plugins.map((p) => [p.pluginName, p]));
    expect(byName.get('market-feed')).toMatchObject({
      installed: true,
      keysPresent: ['api_key'],
      missingKeys: [],
      keyValidationPassed: true,
      quotaBalance: { remainingPercent: 82, balanceLabel: '82% left', exhausted: false },
      creditsAvailable: null,
      keylessDegraded: false,
      status: 'ready',
    });
    expect(byName.get('credit-pro')).toMatchObject({
      installed: true,
      keysPresent: [],
      missingKeys: ['api_key'],
      creditsAvailable: true,
      status: 'ready',
    });
    expect(byName.get('search-lite')).toMatchObject({
      installed: true,
      keylessDegraded: true,
      status: 'degraded',
    });
    expect(byName.get('strict-vault')).toMatchObject({
      installed: true,
      keyValidationPassed: false,
      status: 'blocked',
    });
    expect(byName.get('not-installed-yet')).toMatchObject({
      installed: false,
      status: 'blocked',
    });
    expect(snapshot.summary).toEqual({ ready: 2, degraded: 1, blocked: 2, total: 5 });

    // Rotating the credential file invalidates stale keyValidationPassed automatically.
    setPluginCredentials('market-feed', { api_key: 'rotated-secret-never-expose-2222' }, root);
    const credFile = join(root, 'plugins', 'credentials', 'market-feed.json');
    const future = new Date(Date.now() + 5000);
    utimesSync(credFile, future, future);
    const afterRotate = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/market-feed', { headers: { authorization: 'Bearer owner-token' } }),
      { root },
    );
    expect(afterRotate?.status).toBe(200);
    const afterRotateBody = (await afterRotate!.json()) as { ok: boolean; plugin: { keyValidationPassed: boolean | null } };
    expect(afterRotateBody.plugin.keyValidationPassed).toBeNull();

    // Exhausted quota recorded via live Nexus route blocks even when key is present.
    const postExhausted = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/market-feed/signals', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ keyValidationPassed: true, quotaBalance: { remainingPercent: 0, exhausted: true } }),
      }),
      { root },
    );
    expect(postExhausted?.status).toBe(200);
    const exhaustedBody = (await postExhausted!.json()) as { plugin: { status: string; remainingStep: string } };
    expect(exhaustedBody.plugin.status).toBe('blocked');
    expect(exhaustedBody.plugin.remainingStep).toContain('quota');

    // Direct handler & routed unknown single plugin both return 404.
    const unknownRes = await handlePluginReadinessRequest(
      new Request('http://127.0.0.1/v1/plugins/readiness/does-not-exist'),
      { root },
    );
    expect(unknownRes?.status).toBe(404);
    const routedMissing = await dispatchNexus(
      new Request('http://localhost/v1/plugins/readiness/ghost-plugin', { headers: { authorization: 'Bearer owner-token' } }),
      { root },
    );
    expect(routedMissing?.status).toBe(404);
  });
});
