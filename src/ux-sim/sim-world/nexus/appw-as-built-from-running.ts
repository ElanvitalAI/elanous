import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeObservedArchitecture } from '../../../app-build-docs/observed.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createDynamicAppPublisher, createDynamicAppPublishRoute } from '../../../nexus/apps/dynamic-app-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-AS-BUILT-FROM-RUNNING',
  title: 'The running app is observed',
  async run(ctx) {
    const docs = join(ctx.universeRoot, 'docs');
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, 'architecture.json'), JSON.stringify({ nodes: [{ id: 'api' }, { id: 'worker' }], edges: [] }));
    await writeObservedArchitecture(ctx.universeRoot, async () => ({
      state: 'running',
      nodes: [
        { id: 'api', location: 'local', startedAt: '2026-01-01T00:00:00Z', version: 'v1' },
        { id: 'job', location: 'local', startedAt: '2026-01-01T00:00:00Z', version: 'v1' },
      ],
      requests: [],
    }));
    const path = join(docs, 'architecture.observed.json');
    const actual = JSON.parse(readFileSync(path, 'utf8')) as { nodes: Array<{ id: string; seen: string; state?: string }> };
    const marks = actual.nodes.map(n => `${n.id}:${n.seen}`).join(',');
    if (marks !== 'api:yes,worker:no,job:extra') return simWorldFailure('Expected api:yes,worker:no,job:extra', `Observed ${marks}`);
    await writeObservedArchitecture(ctx.universeRoot, async () => ({ state: 'asleep', nodes: [], requests: [] }));
    const sleep = JSON.parse(readFileSync(path, 'utf8')) as { nodes: Array<{ state?: string }> };
    if (sleep.nodes.length !== 2 || sleep.nodes.some(n => n.state !== 'asleep'))
      return simWorldFailure('Expected both nodes asleep', `Observed ${JSON.stringify(sleep.nodes)}`);
    ctx.recorder.event('observed-inventory', { plannedSeen: true, plannedMissing: true, extra: true, asleep: true });
    for (const name of ['apps', 'sources', 'seals', 'runtime']) mkdirSync(join(ctx.universeRoot, name), { mode: 0o700 });
    const { appHost } = loadNexusAppHost(join(ctx.universeRoot, 'apps'));
    const publisher = createDynamicAppPublisher({
      sourceRoot: join(ctx.universeRoot, 'sources'), sealRoot: join(ctx.universeRoot, 'seals'),
      runtimeRoot: join(ctx.universeRoot, 'runtime'), appHost, approveArtifact: () => false,
    });
    try {
      const owner = { memberId: 'member-a', userSlug: 'test-slot' };
      const route = createDynamicAppPublishRoute(publisher, async () => owner, 'http://localhost', true);
      const response = await route(new Request('http://localhost/v1/apps/demo-app/dynamic-deployment', {
        method: 'POST', headers: { cookie: 'session=synthetic', origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'refresh-observed', runId: 'run-a' }),
      }));
      if (response?.status !== 200) return simWorldFailure(
        `Expected owner refresh HTTP 200; observed ${response?.status ?? 'no response'}`,
        'owner refresh is not available',
      );
      return { ok: true };
    } finally {
      await publisher.close();
      await appHost.close();
    }
  },
}];
