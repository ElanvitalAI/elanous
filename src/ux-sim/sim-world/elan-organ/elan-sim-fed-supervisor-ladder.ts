import { loadHomeostasisPolicy, runHomeostasisCycle } from '../../../kit/coord-homeostasis/live.js';
import { buildAgentDump, loadLoopDumpPolicy } from '../../../loop-agent/v3/loop-dump.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-FED-SUPERVISOR-LADDER',
  title: 'Federated KPI prescriptions climb one rung per deadline and card L0 once',
  async run(ctx) {
    const policy = loadHomeostasisPolicy();
    const dumpPolicy = loadLoopDumpPolicy();
    const id = 'dispatch-fixture';
    const decisions: string[] = [];
    const tick = async (minute: number, healthy = false) => {
      const now = new Date(Date.UTC(2026, 11, 17, 0, minute));
      const at = now.toISOString();
      const dump = buildAgentDump({
        id, address: id.toUpperCase(), name: 'Dispatch', host: '', space: 'SUP', l0: 'TC', rank: null,
        level: 'live', levelBy: 'yaml', liveness: 'alive', lastTickAt: at, cadenceMin: 15, staleAfterMin: 45,
        refused: null, rightsProfile: null, llm: { voiceModel: null, turnsPerHour: null, voicePerHourMax: null },
        kpis: [{ line: 'staffed', ok: healthy }], kpiHistory: null,
        triggers: [{ graphId: `${id}-agent`, stage: 'live', lastStatus: 'ok', lastAt: at, lastWindow: null, schedule: '' }],
        fires: [], journal: [], cases: [], exec: [], lastTick: null, judgeTurnsMs: [], voiceTurnsMs: [],
        speak: [], mail: null, incidents: [], logs: [], unreadable: [],
      }, now, dumpPolicy, 60);
      const { diagnosis } = await runHomeostasisCycle({
        stateRoot: ctx.universeRoot, policy, now,
        ports: {
          dump: async () => ({ at, dir: null, sinceMin: 60, loops: [dump], seats: [], hosts: [], hostErrors: [],
            read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
          liaison: () => ({ owner: 'TC', slaMin: 30 }), fleet: () => null, overduePromises: () => 0,
          infra: () => ({ ok: true, at, rows: [] }), retiredHosts: () => new Set(), hasDeputy: () => false,
          consumed: () => ({ rows: [], complete: true }), drill: async () => null,
          post(_key, to, body, kind) {
            if (kind === 'decision') decisions.push(`${to}:${body.match(/Rung: ([a-z-]+)/)?.[1]}`);
            return 1;
          },
        },
      });
      const rx = diagnosis.state.prescriptions[`${id}:acting`];
      const observed = [minute, rx?.rung ?? null, decisions.slice()];
      ctx.recorder.event('federation.prescription', { observed, transitions: diagnosis.prescriptions });
      return observed;
    };
    const trace = [];
    for (const minute of [0, 59, 60, 60, 90, 120, 180, 240, 241, 242]) trace.push(await tick(minute, minute === 241));
    const expected = [
      [0, 'surgery', []], [59, 'surgery', []],
      [60, 'quick-win', ['OP:quick-win']], [60, 'quick-win', ['OP:quick-win']], [90, 'quick-win', ['OP:quick-win']],
      [120, 'medium-term', ['OP:quick-win']], [180, 'long-term', ['OP:quick-win']], [240, 'long-term', ['OP:quick-win']],
      [241, null, ['OP:quick-win']], [242, 'surgery', ['OP:quick-win']],
    ];
    return JSON.stringify(trace) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(JSON.stringify(trace), 'Unexpected prescription progression or L0 delivery');
  },
}];
