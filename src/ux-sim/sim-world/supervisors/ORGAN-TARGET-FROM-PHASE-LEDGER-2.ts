import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { addItem, setItem } from '../../../release-loop/checklist.js';
import { writeContractFile, type ElanContractFile } from '../../../kit/elan-resident/contract.js';
import { liveDeskPhase } from '../../../kit/gate-desk/live.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { readRx, run } from '../../../kit/elan-ledger/index.js';
import { openPrescription, prescriptionFile } from '../../../kit/mail-door/cos-prescriptions.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, phaseTickBegin, standingTargets } from '../../../kit/op-phase/live.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { KIND_RUNNERS, judgeButlerTickWith, liveJudgeButlerIo } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { listedRow } from '../../../loop-agent/v3/listed.js';
import { phaseCard } from '../../../loop-agent/v3/supervisor.js';
import { coordinatorTickRecord } from '../../../loop-agent/v3/tick-kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-TARGET-FROM-PHASE-LEDGER-2',
  title: 'The judge measures signed greens against the active phase and overdue COS prescriptions advance once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'phase-judge');
    const prevConfigDir = getElanousConfigDirOverride();
    setElanousConfigDir(root);
    try {
    // KPI-FLOW-NOT-STOCK-GREENS (#54454): greens_per_hour counts yellow→green transitions in checklist history.
    for (let i = 0; i < 12; i++) {
      const cellId = `cell-${i}`;
      addItem('0.4.23', { id: cellId, title: `Synthetic green ${i}`, owner: 'OP' });
      setItem('0.4.23', cellId, { status: 'yellow' }, 'JUD');
      setItem('0.4.23', cellId, { status: 'green' }, 'JUD');
    }
    const now = new Date(Date.now() + 1000);
    const fail = (reason: string, data: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(data) });
    const io = await liveJudgeButlerIo();
    const compiled = io.compiled();
    if (!compiled) return fail('Judge definition refused', null);
    const memory = fileMemory(root);
    for (let i = 0; i < 12; i++) memory.appendCase({ at: now.toISOString(), kind: 'sign', subject: `cell-${i}`,
      why: 'Synthetic green', decidedBy: compiled.address, supervisedBy: io.l0() });
    const tick = async () => {
      let contract: ElanContractFile | null = null;
      const listed = await runListedTick({
        agentId: compiled.id,
        stateRoot: root,
        home: butlerHome(root),
        compiled,
        level: 'live',
        wall: budget('none', {}),
        startedMs: now.getTime(),
        now: () => now,
        nowMs: now.getTime(),
        supervisor: io.l0(),
        runners: {
          ...KIND_RUNNERS,
          'judge-butler.tick': judgeButlerTickWith({
            ...io, nowMs: () => now.getTime(), processStartMs: () => now.getTime(),
            phaseBegin: (base, stateRoot) => phaseTickBegin(compiled.address, base, { stateRoot, now }),
            liveContext: () => ({
              view: { now, version: '0.4.23', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [], signDeadlineMs: null },
              ports: { memory, merged: new Set(), clockMs: () => now.getTime(), expireHolds: () => [], post: () => null },
              stateRoot: root, inbox: null, store: null, close() {},
            }) as never,
            voiceLlm: () => null, recovery: () => null, smart: async () => null,
            inboxPass: async () => null, beat() {}, liveWaitCells: async () => null, journalRollup: async () => {},
          }),
          'loop-scale-out.ready': async () => ({ summary: null, text: '', outcome: 'wait' }),
          'risk-report.respond': async () => ({ summary: null, text: '' }),
        },
        deps: async () => ({
          agentId: compiled.id,
          existence: compiled.soul.purpose,
          build: () => null,
          brain: () => null,
          contract: {
            write: f => { contract = f; writeContractFile(root, f); },
            missing: () => undefined,
          },
        }),
      });
      return {
        tick: JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')),
        elan: listed.elanPass as { kpi: number | null; facts: readonly string[] } | null,
        contract: contract as ElanContractFile | null,
      };
    };
    const base = await tick();
    if (!base.tick.kpiLine.startsWith(`greens_per_hour 12 /h (target ≥ ${standingTargets().greensPerHour})`)) return fail('Standing target missing', base.tick.kpiLine);
    if (base.elan?.kpi !== 12 || base.contract?.records.some(r => r.kpi === 'greens_per_hour'))
      return fail('Standing resident pass must see 12 greens meeting the standing target', base);
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', green: 15, budgets: {}, by: 'OP', why: 'Raise green throughput' },
      policy, standingTargets(), liveCaps(policy), now);
    if (!set.ok) return fail('Phase refused', set);
    appendRow(root, set.row);
    const card = loadCard('dsp');
    const dsp = phaseTickBegin(card.address, card.policies ?? {}, { stateRoot: root, now });
    const cap = phaseCard(card, dsp.policies, null).rights.maxPerTick;
    const slots = liveDeskPhase(root, now.getTime()).scaleSlotsMax;
    const judge = await tick();
    const reading = listedRow(compiled, root, 'OP', now.getTime()).kpis[0];
    const observed = { cap, slots, line: judge.tick.kpiLine, ok: judge.tick.kpiOk, reading, elan: judge.elan, contract: judge.contract?.records };
    ctx.recorder.event('phase.targets', observed);
    if (cap !== 10 || slots !== 27) return fail('ACCEL must reach DSP and GATE-DESK', observed);
    if (!judge.tick.kpiLine.startsWith('greens_per_hour 12 /h (target ≥ 15)') || judge.tick.kpiOk !== false || reading?.ok !== false)
      return fail('Twelve signed greens miss the active target of fifteen', observed);
    if (judge.elan?.kpi !== 12
      || !judge.elan.facts.some(f => f.includes('엘란 자기 점검') && f.includes('KPI 12'))
      || !judge.elan.facts.some(f => f.includes('위반 1(greens_per_hour'))
      || !judge.contract?.records.some(r => r.kpi === 'greens_per_hour'))
      return fail('Resident pass through runListedTick must flag greens_per_hour 12 against target 15', observed);

    // Keep the former ops scene's independent check of the liaison board projection.
    writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 50, greensPerH: 10 },
      landsLastHour: 8, greensLastHour: 12, land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null },
      situationDir(root), { resourceLedger: join(root, 'empty-resource.jsonl') });
    const control = { kpiOk: true, kpiLine: 'control' };
    const board = await coordinatorTickRecord(compiled.id, compiled.address, root, now, async () => control);
    if (board.kpiLine !== 'greens_per_hour 12 /h (target ≥ 15)' || board.kpiOk !== false)
      return fail('Coordinator and judge must agree on the shortfall', board);

    const file = prescriptionFile(root);
    const due = new Date(now.getTime() + 60_000);
    openPrescription(file, { id: 'green-shortfall', owner: compiled.address, deputy: 'TC', dueAt: due.toISOString(), verify: 'greens_per_hour >= 15' }, now);
    const sweep = (at: Date) => run({ universeRoot: root, family: 'op', now: at, triage: [],
      read: key => key === 'greens_per_hour' ? reading.value : null });
    const boundary = await sweep(due);
    if (boundary.steps.length || readRx(file)[0]?.step !== 0) return fail('Deadline has not passed', boundary);
    const late = new Date(due.getTime() + 1);
    const after = await sweep(late);
    const replay = await sweep(late);
    const [stored] = readRx(file);
    ctx.recorder.event('cos.handoff', { stored, steps: after.steps });
    if (after.steps.length !== 1 || replay.steps.length || stored?.actor !== 'TC' || stored.step !== 1 || stored.status !== 'handoff')
      return fail('Overdue prescription must advance exactly once', { after, replay, stored });
    // A separate future-due input proves that the sweep does not hand off an open prescription early.
    openPrescription(file, { id: 'future-shortfall', owner: compiled.address, deputy: 'TC', dueAt: new Date(late.getTime() + 60_000).toISOString(), verify: 'greens_per_hour >= 15' }, now);
    const initialFuture = readRx(file).find(rx => rx.id === 'future-shortfall');
    const beforeFutureDue = await sweep(late);
    const future = readRx(file).find(rx => rx.id === 'future-shortfall');
    if (!initialFuture || beforeFutureDue.steps.length !== 0 || future?.step !== 0 || future.actor !== initialFuture.actor || future.status !== 'open')
      return fail('Future open prescription must remain with its original actor at step 0', { initialFuture, beforeFutureDue, future });
    return { ok: true };
    } finally {
      if (prevConfigDir !== undefined) setElanousConfigDir(prevConfigDir);
      else resetElanousConfigDir();
    }
  },
}];
