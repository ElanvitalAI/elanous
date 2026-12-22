import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store';
import { handleFleetView } from '../../../nexus/api/fleet-view';
import type { FleetTelemetry, FleetViewModel } from '../../../domains/fleet-view';
import { simWorldFailure, type SimWorldScenario } from '../types';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const panelModule = '../../../../apps/pwa/src/components/views/GraphRunView.tsx';
const { GraphRunTabPanel } = await import(panelModule);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-DESKTOP-VIEW',
  title: 'Fleet renders live capsule rows and three KPI tiles across host loss',
  async run(ctx) {
    let now = Date.parse('2026-12-20T00:00:00Z');
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'fleet.sqlite'), () => new Date(now));
    const telemetry: FleetTelemetry = {
      capsules: { 'capsule-a': { level: 'L0', verb: 'research' }, 'capsule-b': { level: 'L3', verb: 'execute' } },
      window: { hours: 2, jobs: 10, subagentJobs: 8, landings: 6, usableOutputs: 8, memoryGbHours: 4, diskGbHours: 8 },
    };
    const observe = async () => {
      const response = handleFleetView(new Request('http://fixture.test/v1/fleet/view'), {
        authorize: () => true, snapshot: () => store.snapshot(), telemetry: () => telemetry,
      });
      const model = await response.json() as FleetViewModel;
      const html = renderToStaticMarkup(createElement(GraphRunTabPanel, {
        requests: [{ view: 'fleet', params: {} }], resolveRun: () => null, resolveFleet: () => model,
      }));
      const dom = new JSDOM(html);
      try {
        const document = dom.window.document;
        return {
          status: response.status,
          views: document.querySelectorAll('[data-view-kind="fleet"]').length,
          rows: [...document.querySelectorAll('[data-fleet-capsule]')].map(row => ({
            cells: [...row.querySelectorAll('td')].map(cell => cell.textContent),
            state: row.getAttribute('data-host-state'),
            greyed: row.classList.contains('text-gray-500') && row.classList.contains('opacity-50'),
          })),
          tiles: [...document.querySelectorAll('[data-fleet-kpi]')].map(tile => tile.getAttribute('data-fleet-kpi')),
          values: [...document.querySelectorAll('[data-fleet-value]')].map(value => value.textContent),
          empty: document.querySelector('[data-fleet-empty]')?.textContent ?? null,
          privateGoal: html.includes('private fixture goal'),
        };
      } finally { dom.window.close(); }
    };
    try {
      store.upsertHost({ name: 'fixture-host', heartbeatTtlMs: 30000 });
      store.heartbeatHost('fixture-host');
      const empty = await observe();
      store.registerWorker({ id: 'capsule-a', kind: 'inline-agent', host: 'fixture-host',
        goal: 'private fixture goal', capabilities: { fleet: { driver: 'subagent' } } });
      store.registerWorker({ id: 'capsule-b', kind: 'inline-agent', host: 'fixture-host',
        goal: 'private fixture goal', capabilities: { fleet: { driver: 'child-harness' } } });
      store.setActualState('capsule-a', 'working');
      store.setActualState('capsule-b', 'working');
      now += 12000;
      const live = await observe();
      now += 30000;
      const offline = await observe();
      store.setActualState('capsule-a', 'done');
      store.setActualState('capsule-b', 'done');
      const completed = await observe();
      const actual = { empty, live, offline, completed };
      // Literal acceptance oracle, independent of the model and rendered output.
      const common = { status: 200, views: 1, tiles: ['output', 'share', 'landings'],
        values: ['2.00', '1.00', '80.00%', '3.00'], privateGoal: false };
      const expected = {
        empty: { ...common, rows: [], empty: 'No live capsules' },
        live: { ...common, rows: [
          { cells: ['capsule-a', 'L0', 'subagent', 'fixture-host · Online', 'research', '12 s'], state: 'online', greyed: false },
          { cells: ['capsule-b', 'L3', 'child-harness', 'fixture-host · Online', 'execute', '12 s'], state: 'online', greyed: false },
        ], empty: null },
        offline: { ...common, rows: [
          { cells: ['capsule-a', 'L0', 'subagent', 'fixture-host · Offline', 'research', '42 s'], state: 'offline', greyed: true },
          { cells: ['capsule-b', 'L3', 'child-harness', 'fixture-host · Offline', 'execute', '42 s'], state: 'offline', greyed: true },
        ], empty: null },
        completed: { ...common, rows: [], empty: 'No live capsules' },
      };
      ctx.recorder.event('fleet.desktop.lifecycle', { actual, expected });
      const { isDeepStrictEqual } = await import('node:util');
      return isDeepStrictEqual(actual, expected) ? { ok: true } :
        simWorldFailure('Fleet rows or KPI tiles differ', JSON.stringify({ actual, expected }));
    } finally { store.close(); }
  },
}];
