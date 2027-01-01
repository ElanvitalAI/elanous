// BRD's real coordinator tick and TC watch, using synthetic devices and a private phase ledger. BRD's number (the cells that can be placed) goes the
// real way: SUPPLY's own tick file → the situation board → BRD's tick. The phase target is a land target, so TRAIN-MANAGER shows it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { judgeSub, subWatchStep, type SubTick } from '../../../kit/elan-organ/subcoord-watch.js';
import { liveStageTargets } from '../../../kit/elan-organ/stage-jam-live.js';
import { loadStageJamPolicy } from '../../../kit/elan-organ/stage-jam.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { world } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUBKPI-MISJUDGE-BRD', title: 'BRD phase KPI verdict and TC watch agree',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'brd'); const now = new Date();
    const dir = situationDir(root); mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'supply-refill'), { recursive: true });
    const tick = async (value: number | null, id = 'brd', lands = 12) => {
      writeFileSync(join(root, 'supply-refill/tick.json'), JSON.stringify(value === null ? {} : { at: now.toISOString(), placeable: value }));
      writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 }, landsLastHour: lands, greensLastHour: 6, land: { readyToLand: 3, slots: 2 },
        hands: { free: [], holdingIdle: [] }, frozen: [], readyCells: 10, awaitingPregate: [] }, dir);
      const w = world({ root, ready: 0, claims: value });
      const ports: Partial<CoordinatorTickPorts> = {
        stateRoot: root, now,
        agentPorts: async card => ({ memory: fileAgentMemory(root, card.id, card.supervisor), llm: null, post: () => 1, beat: () => {}, close: () => {} }),
        loadBody: async () => w.body, nodeRunners: () => ({}), replacedTab: () => null, inboxPass: async () => null,
        flushSpeakers: async () => {}, staleSec: () => undefined, mail: () => {}, print: () => {}, setExitCode: () => {},
      };
      const prev = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root;
      try { await runCoordinatorTickCli({ id }, ports); }
      finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
      return JSON.parse(readFileSync(join(root, `loop-agents/${id}/last-tick.json`), 'utf8')) as { kpiLine: string; kpiOk: boolean | null; acted: string[] };
    };
    const sub = (t: Awaited<ReturnType<typeof tick>>): SubTick => ({ ageMin: 0, kpiOk: t.kpiOk, kpiLine: t.kpiLine, acted: t.acted.length });
    const targets = () => liveStageTargets(root, now);
    const met = await tick(59); const metWatch = judgeSub('BRD', sub(met), targets(), 30, 0, 2);
    ctx.recorder.event('brd.met', { met, metWatch });
    if (met.kpiLine !== 'placeable_roster_depth 59 칸 (target ≥ 40)' || met.kpiOk !== true || metWatch.facts['subcoord_kpi_misjudge:BRD'] !== 0 || metWatch.facts['subcoord_breached:BRD'] !== 0) return simWorldFailure('59 must satisfy target 40 and agree with watch', JSON.stringify({ met, metWatch }));
    const missed = await tick(0); const missedWatch = judgeSub('BRD', sub(missed), targets(), 30, 0, 2);
    ctx.recorder.event('brd.missed', { missed, missedWatch });
    if (missed.kpiLine !== 'placeable_roster_depth 0 칸 (target ≥ 40)' || missed.kpiOk !== false || missedWatch.facts['subcoord_kpi_misjudge:BRD'] !== 0 || missedWatch.facts['subcoord_breached:BRD'] !== 1) return simWorldFailure('zero must breach and agree with watch', JSON.stringify({ missed, missedWatch }));
    const policy = livePhasePolicy(); const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'Synthetic phase' }, policy, standingTargets(), liveCaps(policy), new Date(now.getTime() - 60000));
    if (!set.ok) return simWorldFailure('phase refused', JSON.stringify(set));
    appendRow(root, set.row);
    const phase = await tick(59, 'train-manager', 31); const phaseWatch = judgeSub('TRAIN-MANAGER', sub(phase), targets(), 30, 0, 2);
    if (phase.kpiLine !== 'lands_per_hour 31 /h (target ≥ 30)' || phase.kpiOk !== true || phaseWatch.facts['subcoord_target_gap:TRAIN-MANAGER'] !== 0 || phaseWatch.facts['subcoord_kpi_misjudge:TRAIN-MANAGER'] !== 0) return simWorldFailure('phase target must govern the land KPI and the watch', JSON.stringify({ phase, phaseWatch }));
    const unknown = await tick(null); const unknownWatch = judgeSub('BRD', sub(unknown), targets(), 30, 0, 2);
    if (!unknown.kpiLine.includes('unknown') || unknownWatch.facts['subcoord_kpi_misjudge:BRD'] !== undefined) return simWorldFailure('unknown must not verify a judgement', JSON.stringify({ unknown, unknownWatch }));
    const filed: Array<{ id: string; source: string; body: string }> = [];
    const spec = loadOrgans().find(o => o.spec?.id === 'tc')?.spec; const sp = loadStageJamPolicy('tc');
    if (!spec || !sp) return simWorldFailure('TC policy unavailable', 'TC policy unavailable');
    const breachStep = () => subWatchStep({ spec, now, rxFile: prescriptionsPath(root, 'tc'), policy: sp, ticks: { BRD: { ...sub(missed), acted: 0 } }, targets: targets(), ledger: loadElanLedgerPolicy(), link: () => ({ deputy: null, up: null }), mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: id => id } });
    let breachRows: readonly string[] = [];
    for (let i = 0; i < sp.subcoords!.idleTicks; i++) breachRows = breachStep()?.rows ?? [];
    if (!breachRows.some(row => row.includes(':idle:BRD'))) return simWorldFailure('sustained breach must trigger TC action', JSON.stringify(breachRows));
    const incident: SubTick = { ageMin: 0, kpiOk: false, kpiLine: 'ready_to_claim_per_hour 59 칸/h (target ≥ 50)', acted: 0 };
    const step = () => subWatchStep({ spec, now, rxFile: prescriptionsPath(root, 'tc'), policy: sp, ticks: { BRD: incident }, targets: { ready_to_claim_per_hour: 50 }, ledger: loadElanLedgerPolicy(), link: () => ({ deputy: null, up: null }), mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: (id, _title, _owner, source, body) => { filed.push({ id, source: String(source), body }); return id; } } });
    step(); step();
    ctx.recorder.event('brd.intake', { filed });
    if (filed.length !== 1 || filed[0]?.id !== 'TC-SUBKPI-MISJUDGE-BRD' || filed[0]?.source !== 'ledger:tc:subcoord:misjudge:BRD' || !filed[0]?.body.includes('subcoord_kpi_misjudge:BRD <= 0')) return simWorldFailure('incident intake must file exactly once', JSON.stringify(filed));
    return { ok: true };
  },
}];
