// #45351 — distinct successful actions isolate the KPI verdict from repeated-action and stale-tick flags.
import { resolve } from 'node:path';
import { judgeFleet, readFleetReading, verdictCell } from '../../../kit/fleet-audit/index.js';
import { effectRatio, tickRunRatio } from '../../../kit/fleet-audit/accountability.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { readJournal } from '../../../loop-agent/journal.js';
import { checkoutFleetPolicy } from '../../elan-sim/worlds/fleet-audit.js';
import { seedAgent } from '../supervisors/fleet-audit.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-SUP-AUDIT-FALSE-NORMAL',
  title: 'Supervisor audit detects 20 actions without KPI recovery',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date('2026-12-12T05:00:00Z');
    const policy = checkoutFleetPolicy(resolve(import.meta.dir, '../../../..'));
    const member = { id: 'brd', l0: 'BRD', trigger: 'brd-agent', cadenceMin: 2 };
    const journal = Array.from({ length: 20 }, (_, i) => ({
      status: 'acted' as const, what: 'Triaged a cell', agoMin: 39 - i * 2,
    }));
    seedAgent(root, { ...member, tickAgoMin: 1, kpiOk: false, breachAgoMin: 300, journal }, now.getTime());
    const mem = fileAgentMemory(root, member.id, member.l0);
    const history = journal.map(({ agoMin }) => ({ at: new Date(now.getTime() - agoMin * 60_000).toISOString(), v: 3 }));
    mem.writeState({ ...mem.readState(), ticks: 20, kpiHistory: history });
    const state = mem.readState();
    const rows = readJournal(agentHome(root, member.id), now.getTime() - policy.windowMin * 60_000, now.getTime());
    const acct = {
      opProxy: 0, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0,
      effectRatio: effectRatio(rows, policy.acct),
      tickRun: tickRunRatio(state.kpiHistory.map(() => 'done'), policy.acct),
    };
    const audit = () => {
      const reading = readFleetReading(root, member, now, policy.windowMin);
      return judgeFleet(reading ? [{ ...reading, acct }] : [], policy, now);
    };
    const busy = audit();
    const noResults = busy.filter(v => v.flags.includes('breach-long')).length;
    const normal = busy.filter(v => verdictCell(v) === '정상').length;
    ctx.recorder.event('audit', { ticks: state.ticks, acted: busy[0]?.acted, noResults, normal, cells: busy.map(verdictCell) });
    ctx.recorder.event('simkit.metric', { name: 'no_results', value: noResults, unit: 'count' });
    if (state.ticks !== 20 || state.kpiHistory.length !== 20 || state.kpiHistory.some(h => h.v !== 3)
      || busy.length !== 1 || busy[0]?.acted !== 20 || busy[0].kpi !== 3 || busy[0].health !== 'sick'
      || busy[0].flags.length !== 1 || noResults !== 1 || normal !== 0) {
      return simWorldFailure(JSON.stringify({ busy, history: state.kpiHistory }), 'Expected one sustained KPI breach and zero normal verdicts');
    }

    mem.writeState({ ...state, lastTickAt: now.toISOString(), ticks: 21, lastKpi: 0, kpiOk: true, breachSince: null,
      kpiHistory: [...state.kpiHistory, { at: now.toISOString(), v: 0 }] });
    const recovered = audit();
    ctx.recorder.event('recovery', { cells: recovered.map(verdictCell) });
    if (recovered.length !== 1 || recovered[0]?.health !== 'ok' || verdictCell(recovered[0]) !== '정상') {
      return simWorldFailure(JSON.stringify(recovered), 'Expected normal after KPI recovery');
    }
    return { ok: true };
  },
}];
