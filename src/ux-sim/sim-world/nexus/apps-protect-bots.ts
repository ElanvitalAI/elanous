import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { withGeneratedAppsPrivateIngress } from '../../../nexus/apps/generated-app-publish.js';
import { createAppPublishRenderEntry, withAppPublishRenderEntry } from '../../../nexus/apps/app-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Real HTTP entry, with distinct loopback sockets as the outside visitors. No
// forwarding header is used: those headers are not proof of visitor identity.
function visit(port: number, app: string, localAddress: string): Promise<{ status: number; retry: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/', localAddress,
      headers: { host: `${app}.app.localhost:${port}` }, agent: false, timeout: 5000 }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, retry: res.headers['retry-after'] }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('visitor request timed out')));
    req.on('error', reject);
    req.end();
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROTECT-BOTS', title: 'One busy visitor does not stop another app',
  async run(ctx) {
    const apps = join(ctx.universeRoot, 'apps');
    for (const slug of ['first', 'second']) {
      const dir = join(apps, slug);
      mkdirSync(join(dir, 'out'), { recursive: true });
      writeFileSync(join(dir, 'app.yaml'), `apiVersion: elanous.app/v0\nslug: ${slug}\ntitle: Test app\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n`);
      writeFileSync(join(dir, 'out', 'index.html'), '<main>ready</main>');
    }
    const loaded = loadNexusAppHost(apps, undefined, { dir: join(ctx.universeRoot, 'auth'), key: randomBytes(32).toString('hex') });
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus(); state.bus = eventBus;
    const picker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = picker.port!; picker.stop(true);
    const owner = randomBytes(32).toString('hex');
    const publishedHost = withAppPublishRenderEntry(loaded.appHost, createAppPublishRenderEntry({
      rootForApp: slug => join(ctx.universeRoot, 'published', slug), getManifest: slug => loaded.appHost.getManifest(slug),
      originForApp: slug => `http://${slug}.app.localhost`,
      // This visitor-limit scene never exercises owner publishing; deny it explicitly.
      authorizeOwner: () => false,
    }));
    const appHost = withGeneratedAppsPrivateIngress(publishedHost, () => false);
    const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), appHost,
      hostname: '127.0.0.1', startPort: port, portProbe: () => 'available', appCatalogRoot: ctx.universeRoot,
      appLifecycleSnapshots: () => [], metaApi: { bearerToken: owner, noAuth: false } });
    try {
      assert.deepEqual(loaded.issues, [], `expected two apps to mount, observed ${JSON.stringify(loaded.issues)}`);
      let accepted = 0, refused = 0, missingRetry = 0, otherStatus = 0;
      const start = Date.now();
      for (let i = 0; i < 1000; i++) {
        const result = await visit(server.port, 'first', '127.0.0.2');
        if (result.status === 200) accepted++;
        else if (result.status === 429) { refused++; if (!result.retry || Number(result.retry) <= 0) missingRetry++; }
        else otherStatus++;
      }
      const quiet = [];
      for (let i = 0; i < 5; i++) quiet.push((await visit(server.port, 'first', '127.0.0.3')).status);
      const second = (await visit(server.port, 'second', '127.0.0.2')).status;
      const report = await fetch(`${server.url}/v1/my-apps/hosted%3Afirst/limits`, { headers: { authorization: `Bearer ${owner}` }, signal: AbortSignal.timeout(5000) });
      const body = await report.text();
      const anonymous = await fetch(`${server.url}/v1/my-apps/hosted%3Afirst/limits`, { signal: AbortSignal.timeout(5000) });
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 60_000, `expected the burst in one minute; observed ${elapsed}ms`);
      let counted: unknown;
      let busiest: string | undefined;
      try {
        const parsed = JSON.parse(body) as { refused?: unknown; visitors?: Array<{ hash: string; refused: number }> };
        counted = parsed.refused;
        busiest = parsed.visitors?.[0]?.hash;
      } catch { counted = 'invalid JSON'; }
      const failures: string[] = [];
      if (!(accepted > 0 && refused > 0 && otherStatus === 0)) failures.push(`expected served requests and 429 refusals only; observed served=${accepted} refused=${refused} other=${otherStatus}`);
      if (missingRetry) failures.push(`expected every 429 to include a retry time; observed ${missingRetry} without one`);
      if (quiet.some(status => status !== 200)) failures.push(`expected five quiet visits served; observed ${quiet.join(',')}`);
      if (second !== 200) failures.push(`expected second app to serve the busy visitor; observed ${second}`);
      if (report.status !== 200) failures.push(`expected owner refusal report HTTP 200; observed ${report.status}`);
      else if (counted !== refused) failures.push(`expected owner page report ${refused} refusals; observed ${String(counted)}`);
      if (anonymous.status !== 401) failures.push(`expected anonymous report HTTP 401; observed ${anonymous.status}`);
      if (body.includes('127.0.0.2')) failures.push('expected report to omit visitor address; observed address in report');
      if (!busiest || !/^[a-f0-9]{64}$/.test(busiest)) failures.push(`expected busiest visitor hash; observed ${String(busiest)}`);
      if (failures.length) return simWorldFailure(failures.join('; '));
      const blocked = await fetch(`${server.url}/v1/my-apps/hosted%3Afirst/limits/${busiest}`, { method: 'POST', headers: { authorization: `Bearer ${owner}` }, signal: AbortSignal.timeout(5000) });
      assert.equal(blocked.status, 200, `expected owner to block busiest visitor, observed ${blocked.status}`);
      assert.equal((await visit(server.port, 'first', '127.0.0.2')).status, 429, 'expected blocked visitor to be refused');
      assert.equal((await visit(server.port, 'first', '127.0.0.3')).status, 200, 'expected another visitor to remain served');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { server.stop(); loaded.appHost.close(); }
  },
}];
