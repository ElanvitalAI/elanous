import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createPluginRouteAdapter } from '../../../plugins/core/route-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APP-BUILD-APPSLUG-FROM-MEMBER-BINDING',
    title: 'app_build sends only the verified member slot to the build graph',
    async run(ctx) {
      const ledger = join(ctx.universeRoot, 'build-requests.jsonl');
      const adapter = createPluginRouteAdapter({
        pluginRoot: resolve(import.meta.dir, '../../../../plugins'),
        dispatchCore: async () => null,
        requestConfirmation: async () => true,
        dispatchGraph: async (_plugin, graph, _file, args) => {
          appendFileSync(ledger, JSON.stringify([graph, args.appSlug]) + '\n');
          return { status: 'done' };
        },
      });
      const ask = 'Build a concert ticketing app';
      const forged = { ask, appSlug: 'concert-ticketing-202611' };
      const first = await adapter.dispatch('app_build', { ask }, false, {
        surface: 'tui', verifiedOwner: { id: 'member-a', appSlug: 'a1b2c3d4e5f6a1b2c3d4e5f6' },
      });
      const second = await adapter.dispatch('app_build', forged, false, {
        surface: 'tui', verifiedOwner: { id: 'member-b', appSlug: 'b2c3d4e5f6a1b2c3d4e5f6a1' },
      });
      const anonymous = await adapter.dispatch('app_build', forged, false, { surface: 'tui' });
      ctx.recorder.event('app_build.dispatch', { first, second, anonymous });
      if (!first?.ok || !second?.ok) return simWorldFailure('A verified member build failed');
      if (!anonymous || anonymous.ok || anonymous.code !== 'VERIFIED_OWNER_REQUIRED') {
        return simWorldFailure('A model slug must not substitute for a verified owner');
      }
      const requests = readFileSync(ledger, 'utf8');
      ctx.recorder.event('app_build.graph', { requests });
      if (requests !== '["app-build","a1b2c3d4e5f6a1b2c3d4e5f6"]\n["app-build","b2c3d4e5f6a1b2c3d4e5f6a1"]\n') {
        return simWorldFailure('Expected exactly one graph request per verified member with their own slot');
      }
      return { ok: true };
    },
  },
];
