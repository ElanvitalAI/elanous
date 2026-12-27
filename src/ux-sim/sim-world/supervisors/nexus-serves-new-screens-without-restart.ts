import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishStaticGeneration } from '../../../../apps/pwa/scripts/publish-static-generation.js';
import { resolvePwaStaticDir } from '../../../nexus/static-dir-resolve.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-SERVES-NEW-SCREENS-WITHOUT-RESTART',
  title: 'New screens are served without a restart',
  async run(ctx) {
    const app = join(ctx.universeRoot, 'apps/pwa');
    const source = join(ctx.universeRoot, 'export');
    mkdirSync(join(source, '_next'), { recursive: true });
    mkdirSync(join(source, 'term'), { recursive: true });
    writeFileSync(join(source, '_next', 'asset.js'), 'asset');
    writeFileSync(join(source, 'term', 'index.html'), 'terminal');
    writeFileSync(join(source, 'index.html'), 'old screen');
    await publishStaticGeneration(source, app);
    const staticDir = resolvePwaStaticDir({ argvBin: join(ctx.universeRoot, 'bin/elanous.mjs'), env: { NODE_ENV: 'test' } });
    if (!staticDir) return simWorldFailure('startup missed the old build');
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
      startPort: simkitPorts()[0], staticDir, metaApi: { bearerToken: 'fixture', noAuth: true } });
    try {
      const page = async (path: string) => { const r = await fetch(`${server.url}${path}`); return [r.status, await r.text()] as const; };
      const before = await page('/app/hq/');
      if (before[0] !== 404) return simWorldFailure(`new page existed before build: ${before[0]}`);
      writeFileSync(join(source, 'index.html'), 'new screen');
      mkdirSync(join(source, 'hq'));
      writeFileSync(join(source, 'hq', 'index.html'), 'new HQ screen');
      // A failed/incomplete generation must leave the active pointer untouched.
      const incomplete = join(ctx.universeRoot, 'incomplete');
      mkdirSync(incomplete);
      writeFileSync(join(incomplete, 'index.html'), 'half screen');
      let rejected = false;
      try { await publishStaticGeneration(incomplete, app); } catch { rejected = true; }
      const during = await page('/app/');
      if (!rejected || during[0] !== 200 || during[1] !== 'old screen') return simWorldFailure('incomplete build replaced old screens');
      const originalPid = process.pid;
      await publishStaticGeneration(source, app);
      const after = await page('/app/hq/');
      if (process.pid !== originalPid) return simWorldFailure(`expected nexus process ${originalPid} to stay running, got ${process.pid}`);
      ctx.recorder.event('nexus.rebuild', { before: before[0], after: after[0] });
      if (after[0] !== 200 || after[1] !== 'new HQ screen') return simWorldFailure(`new HQ page: expected 200 and new HQ screen, got ${after[0]} ${after[1]}`);
      return { ok: true };
    } finally { server.stop(); }
  },
}];
