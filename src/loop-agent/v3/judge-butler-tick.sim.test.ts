// JUDGE-BUTLER-PRESIGN-TIME (review #43868) — runner scene: the REAL judge-butler tick runner (judgeButlerTickWith · the same
// runner `eln loop agent judge-butler tick` runs) ⊕ the real body (wakeButler → runTick) ⊕ the real butler memory under a temp
// root. Only the clock and the outside I/O are swapped: the board/collect (liveContext), voice mail (inboxPass), heartbeat, the
// checklist KPI read and the journal rollup. One sign costs 120 s on the tick's clock (JUDGE-TICK-COMPLETE scene, live 12-06).
//   wall    — the pre-body eats 840 s (12-07 11:33Z): signs run from the body start to the wall, no voice turn is left → no voice
//             call, the report is saved, the rest carries over; budget.phases / tickSec come from the runner's own last-tick.json
//   post    — a slow journal rollup after the report is counted in tail and tickSec (measured to the rollup's end)
//   late    — a boot past the wall: 0 signs, signWindowSec 0 (never negative), the tick still reports
// Each world prints one `JUDGE-PRESIGN {json}` line.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { budget, TickBudgetExpired, withTickBudget } from '../../kit/tick-clock/index.js';
import { join } from 'node:path';
import type { PrCellBinding } from '../../land-graph/cell-link.js';
import type { ButlerPorts, ButlerView } from '../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../judge-butler/memory.js';
import { MsgStore } from '../../msg/msg-store.js';
import { cardsDir } from '../../judge-butler/cards.js';
import { lintAgentDir } from './agent-yaml.js';
import { readInboxCursor, writeInboxCursor } from '../own-inbox.js';
import { runOwnInboxPass } from '../own-inbox-pass.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from './kind-runners.js';

import { runLeaseTickFixture, runPackTickFixture } from '../../ux-sim/sim-world/supervisors/judge-butler-tick-over-wall-2.js';

const SEC = 1000; // ms per second
const T0 = Date.parse('2026-12-07T00:00:00.000Z'); // the tick process start (any fixed instant)
const SIGN_SEC = 120; // 출처: #43323 JUDGE-TICK-COMPLETE scene — one criterion judgment under HQ load (~2 min between signs)
// 출처: #43868 agent.yaml judge-butler policies (tick_wall_budget_sec 1440 · tick_tail_reserve_sec 300 · tick_sign_min_sec 600 · brain_timeout_sec 90 · collect 120/600 s · carry 60 min)
const POLICIES = { tick_wall_budget_sec: 1440, tick_tail_reserve_sec: 300, tick_sign_min_sec: 600, brain_timeout_sec: 90, collect_budget_sec: 120, collect_hard_budget_sec: 600, collect_carry_max_min: 60 };
const out = (event: string, data: Record<string, unknown>): void => console.log(`JUDGE-PRESIGN ${JSON.stringify({ event, ...data })}`);
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

function world(o: { cells: number; preBodySec: number; rollupSec: number; progress?: boolean; expireSimLink?: 'read' | 'line' }) {
  const root = mkdtempSync(join(tmpdir(), 'judge-presign-'));
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>();
  for (let i = 1; i <= o.cells; i++) {
    const id = `PS-${i}`; const pr = 43800 + i; const h = head(i); // 출처: #43868 synthetic PR numbers for the scene
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } }); // 출처: #43323 seeded green receipt
  }
  let now = T0;
  const calls = { inbox: 0, rollup: 0, collectHardSec: null as number | null };
  let expire = o.expireSimLink;
  const linked: string[] = [];
  const linkReads: string[] = [];
  const ports: ButlerPorts = {
    memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => now,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => {
      if (expire === 'read' && id === 'PS-2') {
        expire = undefined;
        throw new TickBudgetExpired();
      }
      return cells.get(id) ?? null;
    },
    ...(o.expireSimLink ? { simLinks: {
      cells: () => [...cells.keys()],
      line: (cell: CellIn) => {
        linkReads.push(cell.id);
        if (expire === 'line' && cell.id === 'PS-2') {
          expire = undefined;
          throw new TickBudgetExpired();
        }
        return linked.includes(cell.id) ? null : 'sim receipt';
      },
      append: (cell: CellIn) => { linked.push(cell.id); },
    } } : {}),
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { now += SIGN_SEC * SEC; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  } as ButlerPorts;
  const io: JudgeButlerTickIo = {
    nowMs: () => now,
    processStartMs: () => T0,
    early: () => ({ ...POLICIES, ...(o.progress ? { tick_progress_interval_sec: 5, tick_inbox_budget_sec: 180, tick_inbox_reply_max: 10 } : {}) }),
    compiled: () => null,
    lock: () => ({ held: false, release() {} }) as never,
    liveContext: (_d, opts) => {
      calls.collectHardSec = opts.collect?.hardBudgetSec ?? null;
      now += o.preBodySec * SEC; // collect ⊕ everything before the body
      const view: ButlerView = { now: new Date(now), version: '0.4.8', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
      return { view, ports, inbox: null, store: null, stateRoot: root, close() {} } as never;
    },
    cards: () => undefined as never,
    voiceLlm: () => null,
    phaseBegin: () => null,
    recovery: () => null,
    smart: async () => null,
    inboxPass: (async () => { calls.inbox++; return null; }) as never,
    beat: () => {},
    liveWaitCells: async () => null,
    journalRollup: async () => { calls.rollup++; now += o.rollupSec * SEC; },
    l0: () => 'OP',
  };
  const tick = async () => {
    await judgeButlerTickWith(io)({ stateRoot: root });
    return JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as { partial?: true; signed: string[]; budget: Record<string, unknown> & { phases: Record<string, number> } };
  };
  return { root, cells, calls, tick, linked, linkReads, now: () => now };
}

describe('JUDGE-BUTLER-PRESIGN-TIME runner scene — the real tick runner over a swapped clock and I/O', () => {
  test('wall: the body signs from its start to the wall · 0 voice turns left → no voice call · phases and tickSec in last-tick.json', async () => {
    const w = world({ cells: 8, preBodySec: 840, rollupSec: 0 }); // 출처: #43868 12-07 11:33Z ~14 min before the body · 8 cells (> the room)
    const r = await w.tick();
    out('wall', { signed: r.signed, budget: r.budget, inboxCalls: w.calls.inbox });
    // body start 840 s → deadline 840 + 600 = 1440 = the wall: signs start at 840 · 960 · 1080 · 1200 · 1320 (120 s each)
    expect(r.signed).toEqual(['PS-1', 'PS-2', 'PS-3', 'PS-4', 'PS-5']);
    expect(r.budget.deferredSigns).toBe(3); // 출처: #43868 8 cells − 5 signed
    expect(r.budget.signWindowSec).toBe(600); // 출처: #43868 tick_sign_min_sec 600 from the body start
    expect(w.calls.inbox).toBe(0); // the body ended at the wall: no voice LLM turn is started
    expect(r.budget.inboxSkipped).toBe('no-wall-room');
    expect(r.budget.phases.collect).toBe(840); // 출처: #43868 the pre-body time injected by the collect boundary
    expect(r.budget.phases.body).toBe(600); // 출처: #43868 5 signs × 120 s
    expect(r.budget.phases['port.judgeCriterion']).toBe(600); // 출처: #43868 the body's inner phase: 5 judgments × 120 s
    expect(r.budget.tickSec).toBe(1440); // 출처: #43323 agent.yaml tick_wall_budget_sec 1440 — the tick ends at the wall, not past it
    expect(r.budget.measuredTo).toBe('pre-report');
    expect(w.calls.rollup).toBe(0);
    expect(fileMemory(w.root).readState().signCarry).toEqual(['PS-6', 'PS-7', 'PS-8']); // carried to the next tick
  });

  test('post: a slow journal rollup after the report is counted in tail and tickSec', async () => {
    const w = world({ cells: 1, preBodySec: 60, rollupSec: 45 }); // 출처: #43868 one cell · 60 s pre-body · 45 s injected rollup delay
    const r = await w.tick();
    out('post', { budget: r.budget, rollups: w.calls.rollup });
    expect(w.calls.rollup).toBe(1);
    expect(r.budget.phases.tail).toBe(45); // 출처: #43868 the injected post-processing delay
    expect(r.budget.tickSec).toBe(60 + 120 + 45); // 출처: #43868 pre-body 60 · one sign 120 · rollup 45
    expect(r.budget.tickSec).toBe(Math.round((w.now() - T0) / SEC)); // measured to the real end point
  });

  test('late: a boot past the wall — 0 signs, signWindowSec 0 (never negative), the tick still reports', async () => {
    const w = world({ cells: 3, preBodySec: 1500, rollupSec: 0 }); // 출처: #43868 body start 1500 s > the 1440 s wall
    const r = await w.tick();
    out('late', { signed: r.signed, budget: r.budget });
    expect(r.signed).toEqual([]);
    expect(r.budget.deferredSigns).toBe(3); // 출처: #43868 all 3 cells carried
    expect(r.budget.signWindowSec).toBe(0);
    expect(w.calls.inbox).toBe(0);
    expect([...w.cells.values()].every(c => c.status === 'yellow')).toBe(true);
  });

  test('collect hard budget is shrunk by the runner so the body keeps its sign share', async () => {
    const w = world({ cells: 1, preBodySec: 0, rollupSec: 0 });
    await w.tick();
    expect(w.calls.collectHardSec).toBe(1440 - 300 - 600 - 90); // 출처: #43868 wall − tail − sign share − one brain turn (boot 0)
  });
});

test.each(['read', 'line'] as const)('sim-link %s expiry saves a partial tick and resumes from the interrupted cell', async expireSimLink => {
  const w = world({ cells: 3, preBodySec: 0, rollupSec: 0, expireSimLink });
  try {
    const mem = fileMemory(w.root);
    expect((await w.tick()).partial).toBe(true);
    expect(w.linked).toEqual(['PS-1']);
    expect(mem.readState().simLinkCursor).toBe('PS-2');
    expect(mem.cases(20).filter(c => c.kind === 'verify-failed')).toEqual([]);
    w.linkReads.length = 0;
    expect((await w.tick()).partial).toBeUndefined();
    expect(w.linkReads[0]).toBe('PS-2');
    expect(w.linked).toEqual(['PS-1', 'PS-2', 'PS-3']);
    expect(mem.readState().simLinkCursor).toBeUndefined();
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('a blocked synchronous collect leaves a watchdog report before the caller cuts the process', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-sync-busy-'));
  try {
    const child = spawnSync(process.execPath, ['-e', `
      import { judgeButlerTickWith } from './src/loop-agent/v3/kind-runners.ts';
      const start = Date.now();
      await judgeButlerTickWith({
        nowMs: Date.now, processStartMs: () => start,
        early: () => ({ tick_wall_budget_sec: 1, tick_progress_interval_sec: 0 }),
        lock: () => ({ held: false, release() {} }),
        liveContext: () => { for (;;) {} },
      })({ stateRoot: process.argv[1] });
    `, root], { cwd: join(import.meta.dir, '../../..'), timeout: 2500, killSignal: 'SIGKILL' });
    const path = join(butlerHome(root), 'last-tick.json');
    if (child.stderr.length) console.error(child.stderr.toString());

    expect(existsSync(path)).toBe(true);
    expect(child.signal).toBe('SIGKILL');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      partial: true, deferred: ['collect'], killedBy: 'wall-watchdog',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an on-time tick with a watchdog completes without a partial report or a stale progress file', async () => {
  const w = world({ cells: 1, preBodySec: 0, rollupSec: 0, progress: true });
  try {
    const r = await w.tick();
    expect(r.partial).toBeUndefined();
    expect(r.signed).toEqual(['PS-1']);
    expect(existsSync(join(butlerHome(w.root), 'tick-progress.json'))).toBe(false);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test.each(['persisted', 'missing'] as const)('mail answer and fold pages handle a %s answer cursor in a large mailbox', async cursor => {
  const root = mkdtempSync(join(tmpdir(), 'judge-mail-cursor-'));
  const store = new MsgStore(join(root, 'messages.db'), { addressBook: null, cosDoor: null, readers: null });
  const historyRows = 250_000; // fixture cardinality
  const answerCursor = join(root, 'answer.cursor');
  const foldCursor = join(root, 'fold.cursor');
  const seat = 'SIM-JUDGE';
  const now = new Date(T0);
  const answered: number[] = [];
  try {
    store.db.query(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n < ?)
      INSERT INTO msg_messages (sender,recipient,body,kind,created_at, intent)
      SELECT 'SIM-OLD', ?, 'historical row', 'info', ?, 'info' FROM ids`).run(historyRows, seat, '2026-12-06T00:00:00.000Z');
    const insert = store.db.query('INSERT INTO msg_messages (sender,recipient,body,kind,created_at,intent) VALUES (?,?,?,?,?,?)');
    const fresh = Number(insert.run('SIM-ASK', seat, 'new question', 'question', now.toISOString(), 'request').lastInsertRowid);
    const aged = Number(insert.run('SIM-INFO', seat, 'expired info', 'info', '2026-12-06T00:00:00.000Z', 'info').lastInsertRowid);
    if (cursor === 'persisted') writeInboxCursor(answerCursor, historyRows);
    writeInboxCursor(foldCursor, historyRows);
    const [{ detail }] = store.db.query(`EXPLAIN QUERY PLAN SELECT id FROM msg_messages INDEXED BY idx_msg_messages_recipient_id
      WHERE recipient = ? AND id > ? ORDER BY id ASC LIMIT ?`).all(seat, historyRows, 2) as Array<{ detail: string }>;
    expect(detail).toContain('idx_msg_messages_recipient_id (recipient=? AND id>?)');
    const limitSec = lintAgentDir(cardsDir()).compiled?.policies.tick_inbox_budget_sec;
    if (typeof limitSec !== 'number') throw new Error('Missing inbox budget policy');
    const started = performance.now();
    const pass = () => withTickBudget(budget('inbox', { inbox: limitSec }), () => runOwnInboxPass({
      stateRoot: root, address: seat, l0: seat, store, now,
      answerAfterId: true, answerCursorFile: answerCursor, foldCursorFile: foldCursor, disposeMode: 'off',
      voice: async m => { answered.push(Number(m.id)); return { reply: 'Answered', refs: [], folded: false }; },
    }));
    const inbox = await pass();
    const elapsedMs = performance.now() - started;
    out('cursor', { historyRows, elapsedMs, limitSec });
    expect(answered).toEqual([fresh]);
    expect(readInboxCursor(answerCursor)).toBe(aged);
    expect(inbox.fold.scanned).toBe(1); // acked questions are already excluded
    expect(inbox.fold.seen).toBe(1); // only the aged info is folded
    expect(elapsedMs).toBeLessThan(limitSec * SEC);
    // An eligible row below the cursor must stay out of the next answer pass.
    store.db.query("UPDATE msg_messages SET created_at = ?, kind = 'question' WHERE id = ?").run(now.toISOString(), historyRows);
    const next = Number(insert.run('SIM-NEXT', seat, 'next question', 'question', now.toISOString(), 'request').lastInsertRowid);
    await pass();
    expect(answered).toEqual([fresh, next]);
    expect(readInboxCursor(answerCursor)).toBe(next);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('live judge tick folds the writer lease ledger once and refreshes only after a change', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-lease-read-'));
  try {
    const result = runLeaseTickFixture(root);
    expect(result?.collectReads).toBe(1);
    expect(result).toMatchObject({
      cells: 4_000, leaseRows: 40_000, seats: ['SIM-LATEST', 'OP', null, 'SIM-RENEWED'],
      unchanged: 'SIM-LATEST', unchangedReads: 1,
      changed: 'SIM-CHANGED', changedReads: 2,
      missing: 'OP', removedSeat: null, partial: true, // #59934: post-sign facts.submit carries → the tick reports partial
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15_000); // 40k-row scale test: 5s default flakes under loaded gates

test('4,000 evidence commands in a judge tick share one pack read per world', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-pack-read-'));
  try {
    const result = runPackTickFixture(root);
    expect(result).toMatchObject({
      cells: 4_000, classified: 4_000, noCommand: 0, packReads: [1, 1], registryReads: 1, partial: false,
    });
    expect(result.bodySec).toBeLessThan(result.bodyBudgetSec);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
