import { createRequire } from 'node:module';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store';
import { handleFleetView } from '../../../nexus/api/fleet-view';
import { DASHBOARD_PRESETS, validateChatCard } from '../../../domains/chat-card';
import type { FleetTelemetry, FleetViewModel } from '../../../domains/fleet-view';
import type { SimWorldScenario } from '../types';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const panelModule = '../../../../apps/pwa/src/components/views/GraphRunView.tsx';
const { GraphRunTabPanel } = await import(panelModule);
const start = Date.parse('2026-12-20T00:00:00Z');
const cases = ['PROOF', 'EMPTY', 'HOST-OFFLINE'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: `GOAL-FLEET-DESKTOP-VIEW-${kind}`,
  title: `L2 Fleet desktop: ${kind.toLowerCase()} via capsule registry → HTTP handler → view tab`,
  async run(ctx) {
    let now = start;
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'), () => new Date(now));
    try {
      store.upsertHost({ name: 'fixture-host', heartbeatTtlMs: 30000 });
      store.heartbeatHost('fixture-host');
      if (kind !== 'EMPTY') {
        for (const [id, driver] of [['capsule-a', 'subagent'], ['capsule-b', 'child-harness']]) {
          store.registerWorker({ id: id!, kind: 'inline-agent', host: 'fixture-host',
            goal: 'fixture private goal must not reach UI', capabilities: { fleet: { driver } } });
          store.setActualState(id!, 'working');
        }
      }
      now += 12000;
      if (kind === 'HOST-OFFLINE') now += 30000;
      const telemetry: FleetTelemetry = { capsules: { 'capsule-a': { level: 'L0', verb: 'research' }, 'capsule-b': { level: 'L3', verb: 'execute' } },
        window: { hours: 2, jobs: 10, subagentJobs: 8, landings: 6, usableOutputs: 8, memoryGbHours: 4, diskGbHours: 8 } };
      const response = handleFleetView(new Request('http://fixture.test/v1/fleet/view'), { authorize: () => true, snapshot: () => store.snapshot(), telemetry: () => telemetry });
      const model = await response.json() as FleetViewModel;
      const widget = DASHBOARD_PRESETS['hq-director'].widgets.find(w => w.kind === 'fleet')!;
      const card = validateChatCard({ card: 'chat-card@1', kind: 'fleet', version: 1,
        source: { adapters: ['world-ledger'], at: new Date(now).toISOString() }, data: { value: 2 }, actions: [], opens: widget.opens });
      const html = renderToStaticMarkup(createElement(GraphRunTabPanel, {
        requests: [widget.opens, widget.opens], resolveRun: () => null, resolveFleet: () => model,
      }));
      const actual = {
        status: response.status, card: card.ok, tabs: (html.match(/data-view-tab="/g) ?? []).length,
        rows: (html.match(/data-fleet-capsule="/g) ?? []).length,
        tiles: (html.match(/data-fleet-kpi="/g) ?? []).length, empty: html.includes('No live capsules'),
        dimmed: (html.match(/text-gray-500 opacity-50/g) ?? []).length,
        fields: kind === 'EMPTY' || ['L0', 'L3', 'subagent', 'child-harness', 'fixture-host', 'research', 'execute', kind === 'HOST-OFFLINE' ? '42 s' : '12 s'].every(s => html.includes(s)),
        values: [...html.matchAll(/data-fleet-value="[^"]+">([^<]+)/g)].map(m => m[1]),
        privateGoal: html.includes('private goal'),
      };
      const expected = { status: 200, card: true, tabs: 1, rows: kind === 'EMPTY' ? 0 : 2, tiles: 3,
        empty: kind === 'EMPTY', dimmed: kind === 'HOST-OFFLINE' ? 2 : 0, fields: true,
        values: ['2.00', '1.00', '80.00%', '3.00'], privateGoal: false };
      ctx.recorder.event('fleet.desktop', { actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } :
        { ok: false, reason: 'fleet desktop contract mismatch', diff: JSON.stringify({ actual, expected }) };
    } finally { store.close(); }
  },
}));
