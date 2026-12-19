import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-HTTP-SERVER-3EA59E-R2',
  title: 'Nexus HTTP port selection and Telegram dispatch preserve their contracts',
  async run(ctx) {
    const api = join(import.meta.dir, '../../../nexus/api');
    const source = readFileSync(join(api, 'http-server.ts'), 'utf8');
    const lines = source.split('\n').length - 1;
    ok(lines < 7814, 'Server must shrink from the main baseline');
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    const imports = scanner.scanImports(source).map(entry => entry.path);
    for (const name of ['http-port-probe', 'telegram-dispatch-event']) {
      ok(imports.includes(`./${name}.js`), `Missing server dependency on ${name}`);
      const leaf = readFileSync(join(api, `${name}.ts`), 'utf8');
      deepStrictEqual(scanner.scanImports(leaf).map(entry => entry.path),
        name === 'http-port-probe' ? ['node:child_process'] : []);
    }

    const inbox = join(ctx.universeRoot, 'telegram.jsonl');
    writeFileSync(inbox, '');
    const state = createNexusState({ nexusVersion: '0.0.0', phase: 'test' });
    state.bus = new NexusEventBus();
    // Only the second port binds. Give each concurrent seed and engine its own listener.
    const slot = (ctx.seed - 1) * 2 + (ctx.engine === 'graph' ? 1 : 0);
    const [first, second] = simkitPorts().slice(slot);
    ok(first && second);
    const probes: number[] = [];
    const server = startNexusHttpServer({
      state, registry: new TabRegistry(state), eventBus: state.bus,
      startPort: first, portRange: 2,
      portProbe(port) {
        probes.push(port - first);
        if (port === first) return 'occupied';
        throw new Error('Probe timed out');
      },
      metaApi: { bearerToken: 'sim' },
      workflowDaemon: {
        dispatchWebhook: async () => null,
        async dispatchTelegram(event) {
          appendFileSync(inbox, JSON.stringify(event) + '\n');
          return [];
        },
      },
    });
    try {
      deepStrictEqual(probes, [0, 1]);
      equal(server.port, second);
      const send = (kind: string) => fetch(`${server.url}/v1/workflows/telegram-dispatch`, {
        method: 'POST',
        headers: { authorization: 'Bearer sim', 'content-type': 'application/json' },
        body: JSON.stringify({ event: { kind, chat: '1', user: '2', body: 'hello', extra: true } }),
      });
      const bad = await send('unknown');
      equal(bad.status, 400);
      equal(readFileSync(inbox, 'utf8'), '');
      const good = await send('message');
      equal(good.status, 200);
      deepStrictEqual(await good.json(), { results: [] });
      deepStrictEqual(JSON.parse(readFileSync(inbox, 'utf8')), { kind: 'message', chat: '1', user: '2', body: 'hello' });
      ctx.recorder.event('nexus.http', { lines, probes, statuses: [bad.status, good.status] });
      return { ok: true };
    } finally {
      server.stop();
    }
  },
}];
