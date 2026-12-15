import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { createPublicKey } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource,
  resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { personalSpaceFor, personalSpacePolicy } from '../../../members/personal-space.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createRelayWebChatLedger, startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { loadOrCreateRelayHostIdentity } from '../../../relay/host-connector.js';
import { startRelayServer, type RelayServerOptions } from '../../../relay/relay-server.js';
import { resetUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'APPS-WEB-CELL-ORIGIN';
const { fixture } = parse(readFileSync(new URL(
  '../../worlds/packs/nexus/APPS-WEB-CELL-ORIGIN.yaml', import.meta.url,
), 'utf8')) as { fixture: {
  loopback: string; handle: string; external_origin: string; chat_path: string;
  relay_ready_timeout_ms: number; relay_poll_ms: number;
} };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Nexus serves chat documents only to same-origin frames',
  async run(ctx) {
    const previousDir = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    let relay: ReturnType<typeof startRelayServer> | undefined;
    let nexus: ReturnType<typeof startNexusHttpServer> | undefined;
    try {
      const origin = new URL(personalSpaceFor(fixture.handle).webChatOrigin);
      const staticDir = join(ctx.universeRoot, 'pwa');
      const appsDir = join(ctx.universeRoot, 'apps');
      mkdirSync(join(staticDir, 'chat'), { recursive: true });
      mkdirSync(appsDir, { recursive: true });
      writeFileSync(join(staticDir, 'chat', 'index.html'), '<html><head></head><body>Chat fixture</body></html>');

      const identity = await loadOrCreateRelayHostIdentity();
      const publicKey = createPublicKey(identity.hostSigningKey).export({ format: 'jwk' }).x!;
      relay = startRelayServer({
        hostname: fixture.loopback,
        trustedHostKeys: new Map([[identity.serverId, publicKey]]),
        publicDomain: personalSpacePolicy().publicDomain as RelayServerOptions['publicDomain'],
        publicServerId: identity.serverId,
        publicUserId: fixture.handle,
      });
      const relayUrl = new URL(`http://${fixture.loopback}:${relay.port}`);
      writeFileSync(join(ctx.universeRoot, 'config.json'), JSON.stringify({
        nexus: { relay: { enabled: true, url: `ws://${relayUrl.host}/host` } },
      }));
      resetUserConfig();

      const { appHost } = loadNexusAppHost(appsDir);
      // Seed the verified pin as a fixture. HTTP forwarding and Nexus routing are real.
      createRelayWebChatLedger(appHost).handles.add(fixture.handle);
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const portPicker = Bun.serve({ hostname: fixture.loopback, port: 0, fetch: () => new Response() });
      const startPort = portPicker.port!;
      portPicker.stop(true);
      nexus = startNexusHttpServer({
        state, eventBus: new NexusEventBus(), registry: new TabRegistry(state),
        staticDir, appHost, hostname: fixture.loopback, startPort,
        portProbe: () => 'available',
      });

      const ready = AbortSignal.timeout(fixture.relay_ready_timeout_ms);
      while (!relay.stats(identity.serverId).host) {
        ready.throwIfAborted();
        await Bun.sleep(fixture.relay_poll_ms);
      }
      for (const [surface, url, host, allowedOrigin] of [
        ['listener', new URL(fixture.chat_path, nexus.url), new URL(nexus.url).host, nexus.url],
        ['relay', new URL(fixture.chat_path, relayUrl), origin.host, origin.origin],
      ] as const) {
        const statuses: number[] = [];
        for (const [site, requestOrigin] of [
          ['same-origin', allowedOrigin], ['cross-site', fixture.external_origin], [undefined, undefined],
        ] as const) {
          const headers = new Headers({ host, 'sec-fetch-dest': 'iframe' });
          if (site) headers.set('sec-fetch-site', site);
          if (requestOrigin) headers.set('origin', requestOrigin);
          const response = await fetch(url, { headers, signal: AbortSignal.timeout(fixture.relay_ready_timeout_ms) });
          statuses.push(response.status);
          const body = await response.text();
          if (site === 'same-origin') {
            match(body, /Chat fixture/);
            match(body, /name="elanous-app-frame-guard"/);
            strictEqual(response.headers.get('content-security-policy'), "frame-ancestors 'self'");
          }
        }
        ctx.recorder.event('chat-frame-http-status', { surface, statuses });
        deepStrictEqual(statuses, [200, 403, 403], `${surface} GET ${fixture.chat_path}: ${statuses.join(', ')}`);
      }
      ctx.recorder.event('done-when', { cell, pass: true });
      return { ok: true };
    } finally {
      nexus?.stop();
      relay?.stop();
      if (previousDir) setElanousConfigDir(previousDir, previousSource);
      else resetElanousConfigDir();
      resetUserConfig();
    }
  },
}];
