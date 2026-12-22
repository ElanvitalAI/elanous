import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCases } from '../../../kit/case-ledger/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import { createBody as createDspBody, type Cell, type DspDeps, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { createBody as createRunDoctorBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { appendOnce } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const SEC = 1_000;
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEFS_ROOT = join(REPO, 'graphs', 'loop-agents');

interface ThreadsTelemetry {
  readonly kpi: { readonly tickBudgetSec: number | null; readonly tickUsedSec: number; readonly threadLagMin: Record<string, number | null> };
  readonly budget: { readonly limitSec: number | null; readonly usedSec: number; readonly deferred: number };
  readonly threads: ReadonlyArray<{ readonly id: string; readonly usedSec: number | null; readonly budgetSec: number; readonly lagMin: number | null; readonly done: number; readonly deferred: number; readonly over: number }>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-V4-WAVE2-DSP',
  title: 'DSP main tick obeys decision budget, dispatches bounded threads with visible KPIs, preserves claim idempotency, and opens RUN-DOCTOR incident on stop',
  async run(ctx) {
    const root = join(ctx.universeRoot, `dsp-loop-v4-s${ctx.seed}`);
    const stateRoot = join(root, 'state');
    const msgDir = join(root, 'msg');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(msgDir, { recursive: true });

    const T0 = Date.parse('2026-12-08T00:00:00.000Z') + ctx.seed * MIN;
    let simNow = T0;
    let simClockMs = T0;
    const store = new MsgStore(join(msgDir, 'messages.db'), { now: () => new Date(simNow) });
    const mailIo = liveIncidentIo(stateRoot, (key, to, body, meta) => {
      const r = postIncidentMail(store, { from: 'INCIDENT', key, to, body, ...(meta ? { meta } : {}) });
      return r.fresh ? wId(r.id) : null;
    });
    function wId(id: number | null): number | null { return id; }

    try {
      const dspCard = loadCard('dsp', DEFS_ROOT);
      const rdCard = loadCard('run-doctor', DEFS_ROOT);
      const hints: Record<string, Hint> = {};
      const claims = new Map<string, string>();
      let hands: Hand[] = [];
      let cells: Cell[] = [];
      let workStepMs = 14 * SEC;

      const makePorts = (card: typeof dspCard): AgentPorts => ({
        memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
        post: (key, to, body, kind = 'request') => {
          const w = appendOnce(store, key, () => ({ from: card.address, to, body, kind, intent: kind === 'info' ? 'info' : 'request', refs: [key.slice(0, 200)] }));
          return w.fresh ? w.mail.id : null;
        },
        beat: () => {},
        ...(mailIo ? { incidents: mailIo } : {}),
      });

      const dspDeps: DspDeps = {
        clock: () => simClockMs,
        readHands: () => hands,
        readCells: () => ({ version: '0.4.9', cells }),
        readHints: () => ({ ...hints }),
        hint: (cell, seat, _by, now) => {
          hints[cell] = { seat, until: new Date(now.getTime() + 45 * MIN).toISOString() };
        },
        unhint: (cell) => {
          if (!hints[cell]) return false;
          delete hints[cell];
          return true;
        },
        modelFor: (_seat, _cell) => ({ line: 'model: easy (sim)', tier: 'easy' }),
        post: (key, to, body) => {
          const w = appendOnce(store, key, () => ({ from: dspCard.address, to, body, kind: 'coord', intent: 'request', refs: [key.slice(0, 200)] }));
          return w.fresh ? w.mail.id : null;
        },
        wake: () => {
          simClockMs += workStepMs;
          return 'woke';
        },
        claimFor: (seat, _now) => {
          simClockMs += workStepMs;
          const hintedEntry = Object.entries(hints).find(([, h]) => h.seat.toUpperCase() === seat.toUpperCase());
          const targetCell = hintedEntry?.[0] ?? cells.find(c => !c.owner && !claims.has(c.id))?.id;
          if (!targetCell || claims.has(targetCell)) return { ok: false, line: 'no claimable cell' };
          claims.set(targetCell, seat.toUpperCase());
          const row = cells.find(c => c.id === targetCell);
          if (row) cells = cells.map(c => c.id === targetCell ? { ...c, owner: seat.toUpperCase() } : c);
          return { ok: true, cell: targetCell, line: `claimed ${targetCell}` };
        },
        unclaim: (cell, seat) => {
          const holder = claims.get(cell);
          if (holder !== seat.toUpperCase()) return false;
          claims.delete(cell);
          cells = cells.map(c => c.id === cell ? { ...c, owner: undefined } : c);
          return true;
        },
      };

      const dspBody = createDspBody({ stateRoot, card: dspCard }, dspDeps);
      const dspPorts = makePorts(dspCard);

      const rdDeps: RunDoctorDeps = {
        redGates: () => [],
        greens: () => new Map(),
        failedRuns: () => [],
        hosts: () => [],
        inflight: () => false,
        diagnoses: () => [],
        writeDiagnosis: () => {},
        recordRunVisit: () => {},
        retries: () => [],
        retry: () => ({ ok: false, line: 'sim' }),
        recordRetry: () => {},
        loopStalls: (now) => stalledLoopAgents(stateRoot, DEFS_ROOT, now.getTime()),
      };
      const rdBody = createRunDoctorBody({ stateRoot, card: rdCard }, rdDeps);
      const rdPorts = makePorts(rdCard);

      const tickDsp = async (min: number) => {
        simNow = T0 + min * MIN;
        simClockMs = simNow;
        return supervisorTick(dspCard, dspBody, dspPorts, new Date(simNow), DEFS_ROOT);
      };
      const tickRd = async (min: number) => {
        simNow = T0 + min * MIN;
        simClockMs = simNow;
        return supervisorTick(rdCard, rdBody, rdPorts, new Date(simNow), DEFS_ROOT);
      };

      // Phase 1: Bounded decision budget + two threads (assign & claim) + claim/ownership idempotency + visible KPIs.
      ctx.recorder.step('budget-and-threads');
      hands = [
        { seat: 'HAND-S', state: 'idle', since: T0 - 20 * MIN },
        { seat: 'HAND-1', state: 'idle', since: T0 - 10 * MIN },
        { seat: 'HAND-2', state: 'idle', since: T0 - 9 * MIN },
        { seat: 'HAND-3', state: 'idle', since: T0 - 8 * MIN },
        { seat: 'HAND-4', state: 'idle', since: T0 - 7 * MIN },
      ];
      cells = [
        { id: 'CELL-STALE', title: 'Stale hinted cell', status: 'yellow', priority: 'P0', paths: ['src/a.ts'] },
        { id: 'CELL-1', title: 'Ready cell 1', status: 'yellow', priority: 'P0', paths: ['src/1.ts'] },
        { id: 'CELL-2', title: 'Ready cell 2', status: 'yellow', priority: 'P0', paths: ['src/2.ts'] },
        { id: 'CELL-3', title: 'Ready cell 3', status: 'yellow', priority: 'P1', paths: ['src/3.ts'] },
        { id: 'CELL-4', title: 'Ready cell 4', status: 'yellow', priority: 'P1', paths: ['src/4.ts'] },
      ];
      const dspMem = fileAgentMemory(stateRoot, dspCard.id, dspCard.supervisor);
      const stSeed = dspMem.readState();
      stSeed.acted['assign:CELL-STALE@HAND-S'] = new Date(T0 - 12 * MIN).toISOString();
      dspMem.writeState(stSeed);
      hints['CELL-STALE'] = { seat: 'HAND-S', until: new Date(T0 + 30 * MIN).toISOString() };

      const tick1 = await tickDsp(0);
      const threadsPath = join(agentHome(stateRoot, 'dsp'), 'threads.json');
      if (!existsSync(threadsPath)) {
        return { ok: false, reason: 'threads.json telemetry file was not written', diff: threadsPath };
      }
      const telemetry = JSON.parse(readFileSync(threadsPath, 'utf8')) as ThreadsTelemetry;
      const assignThread = telemetry.threads.find(t => t.id === 'assign');
      const claimThread = telemetry.threads.find(t => t.id === 'claim');

      ctx.recorder.event('dsp.v4-tick1', {
        seed: ctx.seed,
        acted: tick1.report.acted.length,
        deferred: tick1.report.deferred?.length ?? 0,
        failed: tick1.report.failed.length,
        budget: telemetry.budget,
        assignThread,
        claimThread,
        claimedOwner: claims.get('CELL-STALE') ?? null,
      });

      if (
        telemetry.budget.limitSec !== 45 ||
        telemetry.budget.deferred === 0 ||
        tick1.report.failed.length !== 0 ||
        !assignThread || assignThread.done < 1 || assignThread.deferred < 1 ||
        !claimThread || claimThread.done !== 1 ||
        claims.get('CELL-STALE') !== 'HAND-S'
      ) {
        return {
          ok: false,
          reason: 'DSP tick did not enforce budget/threads or did not execute idempotent claim/assign',
          diff: JSON.stringify({ tick1: tick1.report, telemetry, claims: [...claims.entries()] }),
        };
      }

      // Check ownership/claim idempotency: mismatch unclaim returns false; repeat unclaim returns false; already claimed cell not reassigned.
      const wrongUnclaim = dspDeps.unclaim?.('CELL-STALE', 'HAND-1');
      const validUnclaim = dspDeps.unclaim?.('CELL-STALE', 'HAND-S');
      const doubleUnclaim = dspDeps.unclaim?.('CELL-STALE', 'HAND-S');
      if (wrongUnclaim !== false || validUnclaim !== true || doubleUnclaim !== false) {
        return {
          ok: false,
          reason: 'Ownership and claim idempotency invariant failed',
          diff: JSON.stringify({ wrongUnclaim, validUnclaim, doubleUnclaim }),
        };
      }

      // Phase 2: Sustained thread backlog past lag_target_min for thread_backlog_ticks opens ONE RUN-DOCTOR backlog incident.
      ctx.recorder.step('thread-backlog');
      workStepMs = 100;
      hands = [];
      cells = Array.from({ length: 4 }, (_, i) => ({
        id: `CELL-AGED-${i}`, title: 'Aged unhinted ready cell', status: 'yellow', priority: 'P0', paths: [`src/aged-${i}.ts`],
      }));
      await tickDsp(1);
      // #44680 measures pairing lag. Keep the aged cell waiting alongside an idle hand
      // even as the progress floor assigns one of the other ready cells each tick.
      hands = [{ seat: 'HAND-AGED', state: 'idle', since: T0 + MIN }];
      await tickDsp(17);
      await tickDsp(18);
      await tickDsp(19);
      const backlogIncidents = readCases(stateRoot, 'incident')
        .filter(c => c.id === 'loop-thread-backlog:dsp:assign')
        .map(c => c.owner);
      ctx.recorder.event('dsp.thread-backlog', { seed: ctx.seed, backlogIncidents });
      if (JSON.stringify(backlogIncidents) !== '["RUN-DOCTOR"]') {
        return {
          ok: false,
          reason: 'Sustained assign thread lag did not open one RUN-DOCTOR backlog incident',
          diff: JSON.stringify(backlogIncidents),
        };
      }

      // Phase 3: Main tick stops (lastTickAt = T0 + 19m) -> RUN-DOCTOR stays quiet at +14m and opens ONE incident at >= +15m.
      ctx.recorder.step('main-tick-stop');
      const stalledOwners = () => readCases(stateRoot, 'incident')
        .filter(c => c.id === 'loop-stalled:dsp')
        .map(c => c.owner);
      await tickRd(19 + 14);
      const beforeStall = stalledOwners();
      await tickRd(19 + 15);
      const atStall = stalledOwners();
      await tickRd(19 + 20);
      const repeatedStall = stalledOwners();
      const stallTimeline = [beforeStall, atStall, repeatedStall];
      ctx.recorder.event('dsp.stall-watch', { seed: ctx.seed, stallTimeline });
      if (JSON.stringify(stallTimeline) !== '[[],["RUN-DOCTOR"],["RUN-DOCTOR"]]') {
        return {
          ok: false,
          reason: 'Stopped DSP main tick did not open exactly one RUN-DOCTOR incident at stall threshold',
          diff: JSON.stringify(stallTimeline),
        };
      }

      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
