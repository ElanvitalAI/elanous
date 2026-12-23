import { strict as assert } from 'node:assert';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const scenes = [
  ['GOAL-IMMUNE-DISK-PRESSURE-ANTIGEN-PROOF', 'Route away and resolve after measured recovery'],
  ['IMMUNE-DISK-PROBE-LOSS', 'Missing or invalid measurements cannot close a disk case'],
  ['IMMUNE-DISK-CONCURRENT', 'Two pressured hosts cannot route work to each other'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(([id, title]) => ({
  id, title,
  async run(ctx) {
    try {
      const stateRoot = ctx.universeRoot;
      const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const routes: (string | null)[] = [];
      const post = () => 1;
      const tick = (minute: number, probes: HostProbe[]) => {
        const now = new Date(Date.UTC(2026, 11, 22, 0, minute));
        return runResidentPulse({
          stateRoot, now, memory, onlySub: 'lease', probes: () => probes, supervisors: () => [],
          fuelSnapshot: () => null, refreshFuel() {}, credentials: () => [], scanSecrets: () => [], post, beat() {},
          heavy: () => ({
            view: { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null },
            ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: r => { routes.push(r.host); }, post, audit() {} },
            close() {},
          }),
        }).cases!;
      };
      const probe = (index: number, diskFreeMb: number | null): HostProbe => ({
        host: `sim-${index}`, paid: false, reachable: true, load1: index, ncpu: 8, diskFreeMb,
      });
      const low = probe(1, 0), spare = probe(3, 50000);
      const incident = `disk-pressure:${low.host}`;
      if (id === 'IMMUNE-DISK-CONCURRENT') {
        const other = probe(2, 200);
        const cases = tick(0, [low, other, spare]);
        assert.deepEqual(cases.acting.sort(), [incident, `disk-pressure:${other.host}`]);
        assert.deepEqual(routes, [spare.host, spare.host]);
      } else {
        assert.deepEqual(tick(0, [low, spare]).acting, [incident]);
        assert.deepEqual(routes, [spare.host]);
        if (id === 'IMMUNE-DISK-PROBE-LOSS') {
          const unknown = [{ ...low, reachable: false }, probe(1, null), probe(1, -1), probe(1, NaN)];
          for (const [i, p] of unknown.entries()) {
            assert.deepEqual(tick(i + 1, [p, spare]).resolved, []);
            assert.equal(readCases(stateRoot, 'guardian-lease').find(c => c.id === incident)?.state, 'acting');
          }
        }
        assert.deepEqual(tick(20, [probe(1, 50000), spare]).resolved, [incident]);
      }
      ctx.recorder.event('sup:disk-pressure', { id, routes });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'disk-pressure-mismatch', diff: String(error) }; }
  },
}));
