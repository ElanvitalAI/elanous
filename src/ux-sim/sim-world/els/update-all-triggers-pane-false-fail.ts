import { runUpdateAllStep, UPDATE_ALL_STEPS, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import type { UpdatePane } from '../../../els/update-all.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UPDATE-ALL-TRIGGERS-PANE-FALSE-FAIL',
  title: 'Update-all closes the rail successfully with an OP triggers monitor',
  async run({ universeRoot, seed }) {
    const desired = 'a'.repeat(40);
    const monitor: UpdatePane = {
      host: 'simhost', reach: 'local', address: 'simhost:w8bfc943b/t/p7138a9cc',
      cwd: universeRoot, pid: seed, state: 'idle', kind: 'eln', seat: 'OP',
      title: '⏱ triggers',
      command: ['bun', 'bin/elanous.mjs', 'loop', 'trigger', 'triggers', 'OP', '--state-root', universeRoot],
    };
    let receipt: { rc: number; outcome: string } | undefined;
    const ports: UpdateAllGraphPorts = {
      wave: fileWaveIo(universeRoot), now: () => new Date(0), runId: 'triggers-monitor',
      input: { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: desired },
      liveActor: () => null,
      rail: {
        open: () => ({ ok: true, id: 'sim-rail' }),
        close: (_id, _actor, { rc, outcome }) => { receipt = { rc, outcome }; },
      },
      deps: sender => ({
        sender, target: () => ({ desired, installed: desired }),
        list: async () => ({ hosts: [{ name: monitor.host, reach: monitor.reach }], panes: [monitor] }),
        seats: () => [], seatRuntime: () => 'eln',
        migrate: async () => { throw new Error('monitor must not migrate'); },
        now: () => 0, sleep: async () => {},
      }),
      incidents: null,
    };
    for (const step of UPDATE_ALL_STEPS) {
      const outcome = await runUpdateAllStep(step, ports);
      if (outcome.outcome !== 'ok') return { ok: false, diff: `${step}: ${outcome.detail}` };
    }
    const wave = ports.wave.read();
    const result = wave?.rows[0];
    return receipt?.rc === 0 && receipt.outcome === 'ok' && wave?.requested === 0
      && wave.rows.length === 1 && result?.tab === monitor.address && result.result === 'skipped'
      && result.cause === 'triggers-monitor'
      ? { ok: true } : { ok: false, diff: JSON.stringify({ receipt, requested: wave?.requested, rows: wave?.rows }) };
  },
}];
