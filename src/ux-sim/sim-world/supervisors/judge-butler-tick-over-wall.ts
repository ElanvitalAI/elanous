import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { butlerHome, BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import { tickTimeoutMs } from '../../../kit/tick-clock/index.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const SEC = 1000;
const POLICIES = {
  tick_wall_budget_sec: 8,
  tick_finish_reserve_sec: 2,
  tick_inbox_budget_sec: 5,
  tick_inbox_fold_max: 8,
  tick_inbox_reply_max: 2,
  brain_timeout_sec: 1,
}; // Sim clock fixture, with room reserved for the report

type Mode = 'fold' | 'small' | 'cap' | 'slow-voice';
export async function runMailTick(mode: Mode, seed = 1) {
  const root = mkdtempSync(join(tmpdir(), 'judge-inbox-wall-'));
  const start = Date.parse('2026-12-14T10:00:00Z');
  let now = start;
  let tickStart = start;
  const old = mode === 'fold' || mode === 'cap';
  const count = mode === 'small' ? 2 : mode === 'cap' ? 12 : 500; // mission fixtures
  const backlogBody = old ? '\n' + 'Archived status detail. '.repeat(700) : ''; // large in-ledger bodies for the fold fixture
  const store = new MsgStore(join(root, 'msg', 'messages.db'), {
    now: () => new Date(old ? start - 7 * 3600 * SEC : start),
  });
  try {
    const ids = Array.from({ length: count }, (_, i) => store.post({
      from: `SIM-${seed}-${i}`, to: BUTLER_SEAT, kind: old ? 'info' : 'question', body: `Fixture mail ${i}${backlogBody}`, ...(mode === 'slow-voice' ? { refs: ['crown'] } : {}),
    }).id);
    const memory = fileMemory(root);
    memory.setLevel('live', 'OP', 'Isolated tick', new Date(start));
    if (mode === 'fold') {
      const getMessage = store.getMessage.bind(store);
      const recordReceipt = store.recordReceipt.bind(store);
      let writingReceipt = false;
      store.getMessage = id => {
        if (!writingReceipt) now += SEC;
        return getMessage(id);
      };
      store.recordReceipt = input => {
        writingReceipt = true;
        try { return recordReceipt(input); }
        finally { writingReceipt = false; }
      };
      const query = store.db.query.bind(store.db);
      store.db.query = ((sql: string) => {
        if (sql.startsWith('SELECT COUNT(*) AS n FROM') && sql.includes('m.sender NOT IN')) {
          // The large-ledger fixture charges a scan versus a bounded candidate lookup.
          now += sql.includes('json_each(?) AS candidate') ? 100 : POLICIES.tick_wall_budget_sec * SEC;
        }
        return query(sql);
      }) as typeof store.db.query;
    }
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    if (mode === 'fold') {
      for (const pr of [43801, 43802, 43803]) {
        const id = `SIM-CELL-${pr}`;
        const head = pr.toString(16).padStart(40, '0');
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`,
          doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(start).toISOString(), updatedBy: 'SIM' });
        facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/sim.ts', 'src/sim.test.ts'], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      }
    }
    const ports: ButlerPorts = {
      memory, clockMs: () => now, post: () => null, expireHolds: () => [],
      answerHand: () => null, escalateHand: () => null,
      sign(id, evidence, expected) {
        const cell = cells.get(id);
        if (!cell || cell.status !== expected.status || cell.evidence !== expected.evidence) throw new Error('snapshot moved');
        cells.set(id, { ...cell, status: 'green', evidence });
      },
      merged: new Set(facts.keys()),
      readCell: id => cells.get(id) ?? null,
      freshFacts: cell => new Map([...facts].filter(([pr]) => cell.evidence?.includes(`#${pr} `))),
      decomposeCriterion: async (_id, criterion) => ({ trusted: true, requirements: [{ id: 'R1', text: criterion, classification: 'must' }] }),
      async judgeCriterion(input) {
        now += SEC;
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(r => ({
          id: r.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'fixture receipt',
        })) };
      },
    };
    const timeouts: number[] = [];
    const io: JudgeButlerTickIo = {
      nowMs: () => now,
      processStartMs: () => tickStart,
      early: () => mode === 'fold' ? { ...POLICIES, tick_tail_reserve_sec: 7 } : POLICIES,
      lock: () => ({ held: false, release() {} }),
      liveContext: at => {
        const view: ButlerView = { now: at, version: 'sim', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
        return { view, ports, inbox: { pending: () => [], reply: () => null }, store, stateRoot: root, close() {} };
      },
      compiled: () => null,
      cards: () => undefined as never,
      voiceLlm: () => ({
        async complete() {
          timeouts.push(tickTimeoutMs(Infinity));
          if (mode === 'slow-voice') {
            // Charge time to the virtual clock and wait for the production timeout.
            if (timeouts.length === 1) now += POLICIES.tick_inbox_budget_sec * SEC - 5;
            await new Promise<never>(() => {});
          }
          return { text: '{"reply":"Fixture reply","actions":[]}', model: 'fixture' };
        },
      }),
      phaseBegin: () => null,
      recovery: () => null,
      smart: async () => null,
      inboxPass: (id, opts) => liveOwnInboxPass(id, { ...opts, openStore: () => ({ store, close() {} }) }),
      beat: () => {
        if (now - tickStart >= POLICIES.tick_wall_budget_sec * SEC) throw new Error(`fixture trigger deadline before last-tick (${now - tickStart} ms)`);
      },
      liveWaitCells: async () => null,
      journalRollup: async () => {},
      l0: () => 'OP',
    };
    if (mode === 'slow-voice') io.early = () => ({ ...POLICIES, brain_timeout_sec: 0.01 });
    const tick = async () => {
      tickStart = now;
      await judgeButlerTickWith(io)({ stateRoot: root });
      const saved = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as {
        partial?: boolean; mailed?: number; inbox?: { fold: { seen: number }; disposition?: { deferred?: boolean; cursor?: number; entry?: { disposed: { infoAuto: number } } } }; budget: { tickSec: number; phases: Record<string, number> };
      };
      return {
        signCarry: memory.readState().signCarry?.length ?? 0,
        greenCells: [...cells.values()].filter(c => c.status === 'green').length,
        partial: saved.partial === true, replied: saved.mailed ?? 0, folded: saved.inbox?.fold.seen ?? 0,
        cursorSaved: (saved.inbox?.disposition?.cursor ?? 0) > 0,
        disposed: saved.inbox?.disposition?.entry?.disposed.infoAuto ?? 0,
        inBudget: saved.budget.tickSec < POLICIES.tick_wall_budget_sec,
        phases: Object.keys(saved.budget.phases),
      };
    };
    const first = await tick();
    const firstPending = ids.filter(id => store.explicitAck(BUTLER_SEAT, id) === null).length;
    const second = mode === 'fold' ? await tick() : null;
    const secondPending = ids.filter(id => store.explicitAck(BUTLER_SEAT, id) === null).length;
    return { first, firstPending, second, secondPending, timeouts };
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-BUTLER-TICK-OVER-WALL',
    title: 'Automatic disposition of 500 mails resumes on the next judge tick',
    async run(ctx) {
      const result = await runMailTick('fold', ctx.seed);
      ctx.recorder.event('mail-disposition-resume', result);
      return result.first.inBudget && result.first.cursorSaved && result.first.partial && result.first.disposed > 0 && result.firstPending < 500 && result.firstPending > 0
        && result.first.greenCells === 1 && result.first.signCarry === 2
        && result.second?.inBudget && result.second.disposed > 0 && result.second.greenCells === 2 && result.second.signCarry === 1 && result.secondPending < result.firstPending
        ? { ok: true } : { ok: false, reason: 'disposition-resume', diff: JSON.stringify(result) };
    },
  },
  {
    id: 'JUDGE-BUTLER-TICK-OVER-WALL-EDGES',
    title: 'Small inboxes reply normally and maintenance respects the configured fold cap',
    async run(ctx) {
      const small = await runMailTick('small', ctx.seed);
      const cap = await runMailTick('cap', ctx.seed);
      ctx.recorder.event('mail-budget-edges', { small, cap });
      return small.first.inBudget && !small.first.partial && small.first.replied === 2 && small.firstPending === 0
        && cap.first.inBudget && cap.first.partial && cap.first.folded === 8 && cap.firstPending === 4
        ? { ok: true } : { ok: false, reason: 'small-or-cap', diff: JSON.stringify({ small, cap }) };
    },
  },
  {
    id: 'JUDGE-BUTLER-TICK-OVER-WALL-EVENT',
    title: 'A slow voice leaves 500 pending mails and still writes last-tick',
    async run(ctx) {
      const result = await runMailTick('slow-voice', ctx.seed);
      ctx.recorder.event('slow-voice-finish', result);
      return result.first.inBudget && result.first.partial && result.first.replied === 0 && result.firstPending === 500
        && result.first.phases.includes('inbox.voice') && result.first.phases.includes('port.voice-llm')
        && JSON.stringify(result.timeouts) === '[10,5]'
        ? { ok: true } : { ok: false, reason: 'voice-timeout', diff: JSON.stringify(result) };
    },
  },
];
