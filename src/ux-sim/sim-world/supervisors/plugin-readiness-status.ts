/**
 * SIM-WORLD scenario: SUP-PLUGIN-READINESS-STATUS
 * Exercises the live Nexus POST /v1/plugins/readiness/:name/signals + GET /v1/plugins/readiness
 * routes across 5 deterministic seeds, verifying secret-free readiness classification,
 * measured credit-edition fallback, keyless degradation, quota exhaustion / invalid-key blocking,
 * and null preservation for unmeasured signals.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { setPluginCredentials } from '../../../plugins/install/plugin-credentials.js';
import {
  loadPluginReadinessPolicy,
  type PluginReadinessEntry,
  type PluginReadinessSummary,
} from '../../../plugins/install/plugin-readiness.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function seedPlugin(root: string, name: string, fields: readonly string[], ext?: Record<string, unknown>): void {
  const dir = join(root, 'plugins', 'local', name, '1.0.0');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.ts'), 'export default {}');
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      id: name,
      version: '1.0.0',
      main: './plugin.ts',
      ...(ext ? { extensions: { 'ai.elanous': ext } } : {}),
      contributes: { connectors: [{ id: `${name}-c`, fields: fields.map((f) => ({ name: f })) }] },
    }),
  );
}

async function runPluginReadinessSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadPluginReadinessPolicy();
  const root = mkdtempSync(join(tmpdir(), `sim-plugin-ready-s${seed}-`));
  try {
    const readyName = `alpha-ready-${seed}`;
    const creditName = `credit-ready-${seed}`;
    const degName = `beta-deg-${seed}`;
    const quotaBlkName = `quota-blk-${seed}`;
    const unmeasuredName = `gamma-unmeasured-${seed}`;
    seedPlugin(root, readyName, ['api_key']);
    seedPlugin(root, creditName, ['api_key']);
    seedPlugin(root, degName, ['api_key'], { keylessSupported: true });
    seedPlugin(root, quotaBlkName, ['api_key']);
    seedPlugin(root, unmeasuredName, ['api_key']);

    const canary = `secret-canary-${seed}-never-expose`;
    setPluginCredentials(readyName, { api_key: canary }, root);
    setPluginCredentials(quotaBlkName, { api_key: `${canary}-q` }, root);

    const bus = new NexusEventBus();
    const state = createNexusState({ nexusVersion: 'sim', phase: 'sim' });
    const token = `sim-owner-${seed}`;
    const opts: NexusHttpServerOpts = {
      state,
      registry: new TabRegistry(state),
      eventBus: bus,
      metaApi: { bearerToken: token, noAuth: false },
      pluginReadiness: { root },
    };
    const callNexus = (req: Request) => routeRequest(
      req,
      opts,
      { requestIP: () => ({ address: '203.0.113.1' }) } as never,
      null,
      createDevProxyRuntimeRef(),
    );
    const postSignal = (name: string, payload: Record<string, unknown>) => callNexus(
      new Request(`http://localhost/v1/plugins/readiness/${name}/signals`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    );

    const quotaSignal = seed % 2 === 0
      ? { keyValidationPassed: false }
      : { keyValidationPassed: true, quotaBalance: { remainingPercent: 0, exhausted: true } };
    const p1 = await postSignal(readyName, { keyValidationPassed: true, quotaBalance: { remainingPercent: 75 } });
    const p2 = await postSignal(creditName, { creditsAvailable: true });
    const p3 = await postSignal(quotaBlkName, quotaSignal);

    const res = await callNexus(
      new Request('http://localhost/v1/plugins/readiness', {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    const bodyText = res ? await res.text() : '';
    const parsed = JSON.parse(bodyText) as {
      ok: boolean;
      summary: PluginReadinessSummary;
      plugins: PluginReadinessEntry[];
    };
    const map = new Map(parsed.plugins.map((p) => [p.pluginName, p]));

    const checks = {
      policyLoaded: policy.policyId === 'plugin-readiness-status',
      postsOk: p1?.status === 200 && p2?.status === 200 && p3?.status === 200,
      readyOk: map.get(readyName)?.status === 'ready' && map.get(readyName)?.keysPresent.includes('api_key'),
      creditFallbackOk: map.get(creditName)?.status === 'ready' && map.get(creditName)?.creditsAvailable === true,
      degradedOk: map.get(degName)?.status === 'degraded' && map.get(degName)?.keylessDegraded === true,
      quotaOrValidationBlockedOk: map.get(quotaBlkName)?.status === 'blocked',
      unmeasuredNullOk: map.get(unmeasuredName)?.status === 'blocked'
        && map.get(unmeasuredName)?.creditsAvailable === null
        && map.get(unmeasuredName)?.quotaBalance.exhausted === null,
      noSecretLeak: !bodyText.includes(canary),
      httpOk: res?.status === 200 && parsed.ok === true,
    };

    if (!Object.values(checks).every(Boolean)) {
      return { ok: false, reason: 'plugin-readiness-sim-failed', diff: JSON.stringify(checks) };
    }

    ctx.recorder.event('sup:plugin-readiness-status', {
      seed,
      summary: parsed.summary,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-PLUGIN-READINESS-STATUS',
    title: 'PLUGIN-READINESS-STATUS: installed plugin readiness status and keyless degradation',
    run: runPluginReadinessSim,
  },
];
