import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGraphEventBus } from '../../../graph-runner/graph-events.js';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { createMacrophageRuntime } from '../../../release-loop/macrophage-heal-node.js';
import { planMacrophageRepairLadder } from '../../../release-loop/macrophage-repair-ladder.js';
import { classifyGateShadow } from '../../../../scripts/release-loop/gate-triage-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { cutChecklistGate, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { seedAgent } from './fleet-audit.js';
import { createFleetAuditBody, liveFleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { readGraphBody, GRAPH_BODY_TICK } from '../../../loop-agent/v3/graph-body.js';
import { fileAgentMemory, agentHome } from '../../../loop-agent/memory.js';
import { appendJournal } from '../../../loop-agent/journal.js';
import { tickAgent } from '../../../loop-agent/runtime.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612292317-REST-E1',
  title: 'An unresolved failure cannot pass the release gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, `${ctx.engine}-${ctx.seed}`);
    const runId = `kpi-${ctx.engine}-${ctx.seed}`;
    const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
    const bus = createGraphEventBus();
    const macrophage = createMacrophageRuntime({ root, runId, eventBus: bus, mode: 'simulation', inventory: () => [] });
    const failedGate = { outcome: 'regression' as const, commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', introduced: ['auditor-organ KPI'], preexisting: 0, fixed: null, knownEnv: 0, knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 1 };
    let gates = 0, repairs = 0;
    const runBash: NonNullable<GraphRunOptions['deps']>['runBash'] = async (command, opts) => {
      if (command.includes('gate-node.ts --json')) { gates++; return { exitCode: 1, stdout: JSON.stringify(failedGate), stderr: '' }; }
      if (command.includes('gate-triage-node.ts')) {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { input: Record<string, unknown> };
        return { exitCode: 0, stdout: JSON.stringify({ ...classifyGateShadow(failedGate), gateExecutionId: context.input.adaptiveGateExecutionId }), stderr: '' };
      }
      if (command.includes('gate-repair-node.ts')) { repairs++; return { exitCode: 1, stdout: '{"outcome":"fail"}', stderr: 'repair did not resolve KPI' }; }
      if (command.includes('gate-cutover-switch-node.ts')) return { exitCode: 0, stdout: '{"outcome":"legacy"}', stderr: '' };
      return { exitCode: 0, stdout: '{"outcome":"ok"}', stderr: '' };
    };
    try {
      const options = { input: { version: '0.3.9', previousVersion: '0.3.8', gateExecutor: 'pod' }, eventBus: bus, deps: { root, runBash, releaseGraphEventAdapters: true }, quiet: true };
      const first = await runGraph(graph, { ...options, runId });
      const ladder = planMacrophageRepairLadder({ runId, signature: 'auditor-organ KPI', evidence: 'introduced', failureIds: ['auditor-organ KPI'], previousStep: 'R1-single-file', previousStepOutcome: 'passed', repairChildrenUsed: 1, elapsedMs: 0, minutesToCut: 180, estimatedStepMs: 1 });
      const observed = { status: first.status, pending: first.pending?.nodeId, path: first.path, gates, repairs, ladder: ladder.action };
      ctx.recorder.event('unresolved-kpi', observed);
      if (first.status !== 'awaiting-approval' || !['gate-heal-decision'].includes(first.pending?.nodeId ?? '') || first.path.includes('traffic-gate-passed') || gates !== 1 || repairs !== 1)
        return simWorldFailure('unresolved KPI did not stop release', JSON.stringify(observed));
      if (ladder.action !== 'raise-decision') return simWorldFailure('prior repair accepted despite active failure', JSON.stringify(observed));
      decideGraphApproval('release-loop', runId, 'approved', 'sim-test', root);
      const second = await runGraph(graph, { ...options, resumeRunId: runId });
      const after = { status: second.status, pending: second.pending?.nodeId, path: second.path, gates, repairs };
      ctx.recorder.event('remeasure-still-fails', after);
      if (after.gates !== 2 || second.path.includes('traffic-gate-passed') || second.path.includes('publish') || second.status === 'done')
        return simWorldFailure('unresolved KPI passed after remeasurement', JSON.stringify(after));
      // The earlier parent goal promises the line resumes when the repair really works.
      const recoveredRunId = `${runId}-recovered`;
      const recoveredBus = createGraphEventBus();
      const recoveredMacrophage = createMacrophageRuntime({ root, runId: recoveredRunId, eventBus: recoveredBus, mode: 'simulation', inventory: () => [] });
      let recoveredGates = 0, recoveredRepairs = 0;
      const recoveredBash: NonNullable<GraphRunOptions['deps']>['runBash'] = async (command, opts) => {
        if (command.includes('gate-node.ts --json')) {
          recoveredGates++;
          return recoveredGates === 1
            ? { exitCode: 1, stdout: JSON.stringify(failedGate), stderr: '' }
            : { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', commit: failedGate.commit, introduced: [] }), stderr: '' };
        }
        if (command.includes('gate-triage-node.ts')) {
          const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { input: Record<string, unknown> };
          return { exitCode: 0, stdout: JSON.stringify({ ...classifyGateShadow(failedGate), gateExecutionId: context.input.adaptiveGateExecutionId }), stderr: '' };
        }
        if (command.includes('gate-repair-node.ts')) { recoveredRepairs++; return { exitCode: 0, stdout: '{"outcome":"ok"}', stderr: '' }; }
        if (command.includes('gate-cutover-switch-node.ts')) return { exitCode: 0, stdout: '{"outcome":"legacy"}', stderr: '' };
        return { exitCode: 0, stdout: '{"outcome":"ok"}', stderr: '' };
      };
      let recoveryContinued = false;
      try {
        const recovered = await runGraph(graph, { ...options, runId: recoveredRunId, eventBus: recoveredBus, deps: { root, runBash: recoveredBash, releaseGraphEventAdapters: true } });
        const recovery = { status: recovered.status, pending: recovered.pending?.nodeId, path: recovered.path, gates: recoveredGates, repairs: recoveredRepairs };
        ctx.recorder.event('effective-repair-continues', recovery);
        recoveryContinued = recoveredGates === 2 && recoveredRepairs === 1 && recovered.path.includes('traffic-gate-passed') && !['gate-heal-decision'].includes(recovered.pending?.nodeId ?? '');
        if (!recoveryContinued) return simWorldFailure('effective repair did not return the line to the passing gate', JSON.stringify(recovery));
      } finally { recoveredMacrophage.dispose(); }
      // The real auditor repair door writes the isolated board that the release cutoff reads.
      const boardRoot = join(root, 'board');
      setElanousConfigDir(boardRoot);
      try {
        const start = Date.parse('2026-12-24T00:00:00Z'), id = 'macrophage';
        seedAgent(boardRoot, { id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, start);
        const card = readGraphBody('supervisor-auditor-agent').card;
        setBoard({ to: '0.4.33', by: 'sim', cause: 'synthetic release', ledgerRoot: boardRoot });
        const live = liveFleetAuditDeps({ stateRoot: boardRoot, card });
        const body = createFleetAuditBody({ stateRoot: boardRoot, card }, {
          members: () => [{ id, l0: 'OP', trigger: null, cadenceMin: 15 }],
          reading: (m, now, window) => readFleetReading(boardRoot, m, now, window), acctPolicy: () => readAcctPolicy(),
          refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
          effectReading: () => ({ value: 10, direction: 'lower' }),
          repairGoal: live.repairGoal,
        });
        const ports = { memory: fileAgentMemory(boardRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
        for (let round = 0; round <= 3; round++) {
          const now = new Date(start + round * 900_000);
          if (round) appendJournal(agentHome(boardRoot, id), [{ v: 1, at: new Date(+now - 1000).toISOString(), agent: id, status: 'acted', action: 'retry', target: `item-${round}`, what: 'ineffective retry', why: 'breach', before: null, after: null, evidence: [], undo: null, source: 'tick', by: id }]);
          await tickAgent(card, body, ports, now, { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
        }
        const audit = JSON.parse(readFileSync(join(agentHome(boardRoot, card.id), 'audit', 'latest.json'), 'utf8')) as { organs: { id: string; consecutiveBreaches: number; ineffective: number; rounds: { before: number | null; after: number | null; change: number | null; actions: { action: string }[] | null }[] }[] };
        const organ = audit.organs.find(item => item.id === 'macrophage');
        if (organ?.consecutiveBreaches !== 4 || organ.ineffective !== 3 || organ.rounds.length !== 3 || organ.rounds.some(round => round.before !== 10 || round.after !== 10 || round.change !== 0 || round.actions?.[0]?.action !== 'retry'))
          return simWorldFailure('synthetic auditor KPI failure was not measured through the real tick', JSON.stringify(organ));
        const opened = listChecklist('0.4.33').items.map(item => item.id).join(',');
        const cutoff = cutChecklistGate('0.4.33', '2026-12-24T00:00:00Z', new Date('2026-12-24T01:00:00Z'));
        ctx.recorder.event('auditor-cutoff', { opened, cutoff });
        if (opened !== 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240045' || cutoff.ok !== false || JSON.stringify(cutoff.blocked) !== JSON.stringify(['HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240045']))
          return simWorldFailure('auditor repair cell did not block cutoff', JSON.stringify({ opened, cutoff }));
        setItem('0.4.33', opened, { disposition: 'move' }, 'OP');
        const repeated = [live.repairGoal!('macrophage', 'still ineffective', new Date(start + 3_600_000)), live.repairGoal!('macrophage', 'still ineffective', new Date(start + 3_660_000))];
        const afterRepeat = cutChecklistGate('0.4.33', '2026-12-24T00:00:00Z', new Date('2026-12-24T01:00:00Z'));
        if (JSON.stringify(repeated) !== JSON.stringify(['already-open', 'already-open']) || listChecklist('0.4.33').items.length !== 1 || afterRepeat.ok !== false || JSON.stringify(afterRepeat.blocked) !== JSON.stringify([opened]))
          return simWorldFailure('repeated auditor repair did not restore blocking', JSON.stringify({ repeated, afterRepeat }));
        // A separate auditor sees repairs that actually improve the same KPI and must not block the line.
        const improvingRoot = join(root, 'improving-board');
        setElanousConfigDir(improvingRoot);
        seedAgent(improvingRoot, { id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, start);
        setBoard({ to: '0.4.33', by: 'sim', cause: 'effective repair', ledgerRoot: improvingRoot });
        const improvingLive = liveFleetAuditDeps({ stateRoot: improvingRoot, card });
        const improvingBody = createFleetAuditBody({ stateRoot: improvingRoot, card }, {
          members: () => [{ id, l0: 'OP', trigger: null, cadenceMin: 15 }],
          reading: (m, now, window) => readFleetReading(improvingRoot, m, now, window), acctPolicy: () => readAcctPolicy(),
          refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
          effectReading: (_m, now) => ({ value: 10 - (+now - start) / 900_000, direction: 'lower' }), repairGoal: improvingLive.repairGoal,
        });
        const improvingPorts = { memory: fileAgentMemory(improvingRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
        for (let round = 0; round <= 3; round++) {
          const now = new Date(start + round * 900_000);
          if (round) appendJournal(agentHome(improvingRoot, id), [{ v: 1, at: new Date(+now - 1000).toISOString(), agent: id, status: 'acted', action: 'retry', target: `improved-${round}`, what: 'effective retry', why: 'breach', before: null, after: null, evidence: [], undo: null, source: 'tick', by: id }]);
          await tickAgent(card, improvingBody, improvingPorts, now, { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
        }
        const improvingAudit = JSON.parse(readFileSync(join(agentHome(improvingRoot, card.id), 'audit', 'latest.json'), 'utf8')) as { organs: { id: string; ineffective: number; rounds: { change: number | null }[] }[] };
        const improvingOrgan = improvingAudit.organs.find(item => item.id === 'macrophage');
        const improvingCutoff = cutChecklistGate('0.4.33', '2026-12-24T00:00:00Z', new Date('2026-12-24T01:00:00Z'));
        if (!recoveryContinued || improvingOrgan?.ineffective !== 0 || JSON.stringify(improvingOrgan.rounds.map(round => round.change)) !== JSON.stringify([-1, -1, -1]) || listChecklist('0.4.33').items.length !== 0 || improvingCutoff.ok !== true || improvingCutoff.blocked.length !== 0 || improvingCutoff.autoMoved.length !== 0)
          return simWorldFailure('effective auditor repair did not keep the line moving', JSON.stringify({ recoveryContinued, improvingOrgan, improvingCutoff }));
        // Two independent processes contend on a fresh isolated board, then retry after a dead holder.
        const raceRoot = join(root, 'race-board');
        setElanousConfigDir(raceRoot);
        setBoard({ to: '0.4.33', by: 'sim', cause: 'concurrent repair' });
        const config = join(import.meta.dir, '../../../elanous-config-dir.ts');
        const surgery = join(import.meta.dir, '../../../kit/director-catch/surgery-live.ts');
        const code = `require(${JSON.stringify(config)}).setElanousConfigDir(process.argv[1]); console.log(require(${JSON.stringify(surgery)}).liveRepairGoal(process.argv[1], 'AUDITOR')('auditor organ macrophage ineffective KPI', 'still failing', new Date('2026-12-24T00:00:00Z')));`;
        const spawn = () => Bun.spawn(['bun', '-e', code, raceRoot], { stdout: 'pipe', stderr: 'pipe' });
        const children = [spawn(), spawn()];
        const results = await Promise.all(children.map(async child => ({ status: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
        const expectedId = 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000';
        if (results.some(r => r.status !== 0 || r.out !== expectedId)) return simWorldFailure('concurrent auditor repairs did not converge', JSON.stringify(results));
        mkdirSync(join(raceRoot, 'locks'), { recursive: true });
        writeFileSync(join(raceRoot, 'locks', 'director-catch-repair.lock'), '2147483647\n');
        const retry = spawn();
        const retryStatus = await retry.exited, retryOut = (await new Response(retry.stdout).text()).trim();
        if (retryStatus !== 0 || retryOut !== expectedId || listChecklist('0.4.33').items.length !== 1 || cutChecklistGate('0.4.33', '2026-12-24T00:00:00Z', new Date('2026-12-24T01:00:00Z')).ok !== false)
          return simWorldFailure('auditor repair did not recover after interruption', JSON.stringify({ retryStatus, retryOut }));
      } finally { resetElanousConfigDir(); }
      return { ok: true };
    } finally { macrophage.dispose(); }
  },
}];