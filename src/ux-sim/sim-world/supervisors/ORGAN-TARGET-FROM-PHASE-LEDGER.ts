// ORGAN-TARGET-FROM-PHASE-LEDGER (대표 12-17 13:1x «파이프라인별 압력을 높여 시간당 착지 30» · 13:2x «얼라인 방법»).
// Before: three target sources — TRAIN-MANAGER's tick printed «lands_per_hour 8 /h (target ≥ 50)» (YAML $targets) with kpiOk true
// (its control KPI hot_file_churn_refusals held), BRD's control line said ≥ 30 (phase) while its report line said ≥ 50 (YAML).
// After: one reader (kit/op-phase/live.ts organTargetInForce) — the phase ledger's land target in force over the YAML base — and the
// flow verdict comes with the line (coordinatorKpi.ok), so the tick's kpiOk cannot contradict the printed line.
// Scene: synthetic stateRoot · lands 8 in the last hour · ① no phase row → target = YAML base (50) · ② `eln phase set ACCEL --land 30`
// row → TRAIN-MANAGER and BRD both read 30 · TRAIN-MANAGER verdict ok=false (8 < 30) · ④ the real tick record path
// (runCoordinatorTickCli = the `eln loop agent tick` body · real card ⊕ body · stub outside ports → last-tick.json) keeps controlKpiOk true but writes kpiOk false · the KPI
// rollup reads it as 위반 · ⑤ flow unmeasured (no situation board) → flowKpiOk null · «flow unmeasured» · the rollup does not count
// it as met · ③ lands 31 → ok=true.
// r1e (the incident ladder): the flow verdict enters supervisorTick's own breach judgement BEFORE it decides — ④ with a breach
// already open (since 2 h · past escalate_after_min 90) and the control KPI held, the 8/30 tick keeps the breach open («ongoing»)
// and cards the L0 (kpi-breach:train-manager:<since>) · ⑤ an unmeasured flow does not resolve it · ⑥ lands 31 → «recovered».
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runKpiRollup, type RollupSpec } from '../../../kit/kpi/rollup.js';
import { decideSet, showReport } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveAgentDefs, liveCaps, liveVerdicts, measuredOf, livePhasePolicy, organTargetInForce, standingTargets } from '../../../kit/op-phase/live.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { readLedger } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-TARGET-FROM-PHASE-LEDGER',
  title: 'Every organ reads its KPI target from the OP phase ledger in force, and the flow verdict matches the printed line',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'organ-target');
    const now = new Date('2026-12-17T04:05:00Z');
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    const situation = (lands: number) => writeSituation(root, {
      now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 }, landsLastHour: lands, greensLastHour: 1,
      land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null,
    }, situationDir(root), { resourceLedger: join(root, 'empty-resource-ledger.jsonl') });
    situation(8);
    // train-manager also declares land_refusal_top1_cleared_1h as a primary KPI; keep it measured and met so this scenario isolates lands_per_hour.
    const home = join(root, 'loop-agents', 'train-manager');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'train-supervision.json'), JSON.stringify({ at: now.toISOString(), kpi: { land_refusal_top1_cleared_1h: 1 } }));
    const standing = standingTargets().landsPerHour;
    // ① no phase row: the YAML base is the target
    const before = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, now);
    ctx.recorder.event('organ-target.before', before);
    if (!before || before.target !== standing || before.ok !== false) return fail(`no phase row → the standing target ${standing} and kpiOk false`, before);
    const brdBefore = organTargetInForce('BRD', 'ready_to_claim_per_hour_min', { ready_to_claim_per_hour_min: standing }, root, now.getTime());
    if (brdBefore !== standing) return fail(`BRD must read the same target ${standing} via organTargetInForce`, { brdBefore });
    // ② the decider sets ACCEL --land 30 (the shipped phase policy · one desired row)
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: '대표: 착지 30/h' }, policy, standingTargets(), liveCaps(policy), new Date(now.getTime() - 60_000));
    if (!set.ok) return fail('the ACCEL row was refused', set);
    appendRow(root, set.row);
    const train = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, now);
    ctx.recorder.event('organ-target.train', train);
    if (!train || train.target !== 30 || !train.line.includes('(target ≥ 30)')) return fail('TRAIN-MANAGER must read the phase land target 30', train);
    if (train.ok !== false) return fail('lands 8 under target 30 must be a flow breach (kpiOk false), not ok', train);
    const brd = organTargetInForce('BRD', 'ready_to_claim_per_hour_min', { ready_to_claim_per_hour_min: standing }, root, now.getTime());
    if (brd !== 30) return fail('BRD must read the same phase land target 30 through the same reader', { brd });
    // ④ the CLI tick command itself (runCoordinatorTickCli = `eln loop agent train-manager tick` · cli.ts is a thin wrapper) on this
    // stateRoot · the real card ⊕ agent.yaml ⊕ supervisorTick ⊕ the real train-manager body — only the outside is stubbed: mail/bus
    // ports, the body's gh/PR list (no open PRs), the inbox pass, speakers, node runners. Its control KPI holds (churn 0 in an empty
    // land ledger) · the flow line misses (8 < 30) → last-tick.json kpiOk false · the KPI rollup reads 위반.
    const mailed: string[] = []; const printed: string[] = [];
    const ports: Partial<CoordinatorTickPorts> = {
      stateRoot: root, now,
      agentPorts: async (card) => ({ memory: fileAgentMemory(root, card.id, card.supervisor), llm: null,
        post: (key) => {
          mailed.push(key);
          // A new board arrives after judgement, while the breach notification is being sent.
          if (key.startsWith('kpi-breach:train-manager:')) situation(31);
          return mailed.length;
        }, beat: () => {}, close: () => {} }),
      loadBody: async (_id, env) => createTrainManagerBody(env, { readLedger: () => readLedger(root), listPrs: async () => [], policy: () => null,
        post: (key) => { mailed.push(key); return null; } }),
      nodeRunners: () => ({ 'risk-report.respond': async () => 'ok' as const }),
      replacedTab: () => null,
      inboxPass: async () => null,
      flushSpeakers: async () => {},
      staleSec: () => undefined,
      mail: (key) => { mailed.push(key); },
      print: (_v, _json, text) => { printed.push(text); },
      setExitCode: () => {},
    };
    const tickOnce = async () => {
      const prev = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root; // supervisorTick's phase overlay (phaseTickBegin) reads the same temp stateRoot
      try { return await runCoordinatorTickCli({ id: 'train-manager' }, ports); }
      finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
    };
    const spec: RollupSpec = { targets: [{ id: 'train-manager', trigger: 'train-manager-agent', label: '착지', show: 'verdict', tick: null }], probes: [], silentMin: 60, staleMin: 60 };
    const rollup = () => runKpiRollup(spec, { stateRoot: root, now, rows: [], installedSha: () => null });
    // the incident is already open: a breach since 2 h (past escalate_after_min 90) · the previous tick's verdict false
    const mem = fileAgentMemory(root, 'train-manager', 'OP');
    const openSince = new Date(now.getTime() - 120 * 60_000).toISOString();
    mem.writeState({ ...mem.readState(), kpiOk: false, breachSince: openSince });
    await tickOnce();
    const onDisk = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const latest = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, now);
    ctx.recorder.event('organ-target.mid-tick-update', { latest, recorded: onDisk.kpiLine, verdict: onDisk.kpiOk });
    if (latest?.ok !== true || onDisk.kpiOk !== false || onDisk.flowKpiOk !== false) {
      return fail('A board update during escalation must not replace the missed flow verdict', { latest, recorded: onDisk.kpiLine, verdict: onDisk.kpiOk });
    }
    // Use the phase show report at the tick clock, including the target displayed in its gap table.
    const { active, rows } = liveActive(root, now.getTime());
    const defs = liveAgentDefs(policy);
    const report = showReport(rows, defs.subs, defs.bases, active, measuredOf(liveVerdicts(root)), policy, now.getTime());
    const landing = report.targetGaps.find(gap => gap.name === '착지/h')?.want;
    ctx.recorder.event('organ-target.phase-show', { landing, tick: onDisk.kpiLine });
    if (landing !== 30 || onDisk.kpiLine !== 'lands_per_hour 8 /h (target ≥ 30)') {
      return fail('Phase show and the train-manager tick must both report a landing target of 30/h', { landing, tick: onDisk.kpiLine });
    }
    const held = mem.readState();
    ctx.recorder.event('organ-target.ladder', { breach: onDisk.breach, escalated: onDisk.escalated, kpiOk: held.kpiOk, breachSince: held.breachSince, mailed });
    if (onDisk.breach !== 'ongoing' || held.kpiOk !== false || held.breachSince !== openSince) return fail('flow 8/30 with the control KPI held must keep the open breach (ongoing · since kept), never «recovered»', { breach: onDisk.breach, held });
    if (onDisk.escalated !== true || !mailed.includes(`kpi-breach:train-manager:${openSince}`)) return fail('the ongoing flow breach past escalate_after_min must card the L0 (소집)', { escalated: onDisk.escalated, mailed });
    const r1 = rollup();
    ctx.recorder.event('organ-target.tick', { onDisk, r1, printed, mailed });
    if (!printed.some(t => t.includes('(target ≥ 30)'))) return fail('the CLI tick must print the flow line with the target in force 30', printed);
    if (onDisk.controlKpiOk !== true || onDisk.flowKpiOk !== false || onDisk.kpiOk !== false) return fail('last-tick.json: controlKpiOk true · flowKpiOk false · kpiOk false · target 30', onDisk);
    if (r1.ok !== false || !r1.value.includes('착지 위반')) return fail('the KPI rollup must read TRAIN-MANAGER as 위반', r1);
    // ⑤ flow unmeasured: no situation board → «flow unmeasured» · flowKpiOk null · the body's kpiOk stays · rollup = 미측정 (not met)
    const board = situationDir(root);
    if (existsSync(board)) rmSync(board, { recursive: true, force: true });
    await tickOnce();
    const unmeasured = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const r2 = rollup();
    ctx.recorder.event('organ-target.unmeasured', { unmeasured, r2 });
    if (unmeasured.flowKpiOk !== null || !String(unmeasured.kpiLine).includes('flow unmeasured') || unmeasured.controlKpiOk !== true) return fail('unmeasured flow: flowKpiOk null · «flow unmeasured» · controlKpiOk kept', unmeasured);
    if (r2.ok === true || !r2.value.includes('착지 미측정')) return fail('the rollup must not count an unmeasured flow KPI as met', r2);
    const stillOpen = mem.readState();
    if (unmeasured.breach === 'recovered' || stillOpen.kpiOk !== false || stillOpen.breachSince !== openSince) return fail('an unmeasured flow must not resolve the open breach', { breach: unmeasured.breach, stillOpen });
    // ③ the flow recovers above the target in force
    situation(31);
    const after = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, now);
    if (!after || after.ok !== true) return fail('lands 31 over target 30 must be ok', after);
    // ⑥ the same tick path resolves the breach only now that the flow recovered
    await tickOnce();
    const recovered = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const closed = mem.readState();
    ctx.recorder.event('organ-target.recovered', { breach: recovered.breach, closed: { kpiOk: closed.kpiOk, breachSince: closed.breachSince } });
    if (recovered.breach !== 'recovered' || closed.kpiOk !== true || closed.breachSince !== null || recovered.kpiOk !== true) return fail('lands 31/30: the breach resolves («recovered») on the flow recovery', { breach: recovered.breach, kpiOk: recovered.kpiOk, closed });
    return { ok: true };
  },
}];
