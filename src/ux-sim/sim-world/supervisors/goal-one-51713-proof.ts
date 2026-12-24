// GOAL-ONE-51713-PROOF — DSP preserves remaining overdue cells in folded COS alert until all are unclaimed
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { readPrescriptionMailPolicy, unansweredRows } from '../../../kit/mail-door/prescription-mail.js';
import { createBody as createHandStewardBody, type DspDeps as HandStewardDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-23T07:00:00.000Z');
const atMin = (m: number): Date => new Date(T0 + m * 60_000);
const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data).slice(0, 2000) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `one-51713-${ctx.seed}`);
  mkdirSync(join(stateRoot, 'msg'), { recursive: true });
  const storePath = join(stateRoot, 'msg', 'messages.sqlite');
  const policy = readPrescriptionMailPolicy();
  if (!policy) return fail('policy-missing', 'graphs/policies/prescription-mail.yaml unreadable');

  const base = { from: 'OP', to: 'HAND-1', deadlineAt: atMin(0).toISOString(), createdAt: atMin(0).toISOString() };
  const classified = unansweredRows([
    { ...base, id: 101, kind: 'assign', body: 'ordinary assignment' },
    { ...base, id: 102, kind: 'request', body: '[SEAT-ASSIGN] ordinary request' },
    { ...base, id: 103, from: 'DSP', kind: 'assign', body: '[SEAT-ASSIGN] real assignment' },
  ], policy, 'COS', atMin(35));
  const actual = classified.map(row => ({ to: row.to, refs: row.refs }));
  const expected = [
    { to: 'DSP', refs: ['cos:unanswered', 'cos:unanswered:assign', 'msg:103', 'owner:HAND-1'] },
    { to: 'OP', refs: ['cos:unanswered', 'msg:101', 'owner:HAND-1'] },
    { to: 'OP', refs: ['cos:unanswered', 'msg:102', 'owner:HAND-1'] },
  ];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) return fail('seat-assign-classification', actual);
  ctx.recorder.event('classification', { actual });

  let clock = atMin(0);
  const now = () => clock;
  const openStore = (readOnly = false) => new MsgStore(storePath, { now, ...(readOnly ? { readOnly: true } : {}) });

  const ts0 = atMin(0).toISOString();
  const cells: ChecklistItem[] = [
    { id: 'CELL-A', title: 'Cell A', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-B', title: 'Cell B', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-C', title: 'Cell C', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
  ];
  const allHands = ['HAND-1', 'HAND-2', 'HAND-3', 'HAND-4', 'HAND-5', 'HAND-6'];
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'DSP', 'COS', ...allHands] }] });
  const makeAssignDeps = (): SeatAssignDeps => ({
    coordinators: () => ({ hq: 'OP', spaces: [] }),
    federationSeats: () => new Set(['OP', 'DSP', 'COS', ...allHands]),
    now,
    findCell: (cellId) => {
      const item = cells.find(c => c.id === cellId);
      return item ? { version: '0.4.23', item } : undefined;
    },
    writers: () => [],
    assign: (_version, cellId, seat) => {
      const item = cells.find(c => c.id === cellId) as { owner?: string } | undefined;
      const from = item?.owner ?? null;
      if (item) item.owner = seat;
      return { from, outcome: from === seat ? 'same' : 'assigned' };
    },
    post: (mail) => {
      const s = openStore();
      try { return { id: s.post({ ...mail, door: 'seat-assign' }).id }; } finally { s.close(); }
    },
    wake: async () => ({ result: 'skipped' }),
    pool: () => ({ hosts: [], scope: 'sim', source: 'sim' }),
  });

  // 1. DSP assigns 3 cells to HAND-1..3
  const a1 = await seatAssign({ seat: 'HAND-1', cellId: 'CELL-A', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const a2 = await seatAssign({ seat: 'HAND-2', cellId: 'CELL-B', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const a3 = await seatAssign({ seat: 'HAND-3', cellId: 'CELL-C', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  if (!a1.ok || !a2.ok || !a3.ok) return fail('assign-failed', { a1, a2, a3 });

  // 2. COS folds all 3 overdue assign mails into ONE folded alert to DSP
  const cosCard = loadCard('steward-mail');
  const cosLive = liveMailQueueDeps({ stateRoot, card: cosCard }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const cosDeps: MailQueueDeps = { ...cosLive, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] };
  const cosBody = createMailQueueBody({ stateRoot, card: cosCard }, cosDeps);
  const cosPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', cosCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(35);
  await supervisorTick(cosCard, cosBody, cosPorts, clock);

  const unreadAlertsForDsp = (): Array<{ id: number; refs: string[] }> => {
    const s = openStore(true);
    try {
      return s.list('DSP', 0, 50, { includeAcked: false })
        .filter(m => m.from.toUpperCase() === 'COS' && (m.refs ?? []).includes('cos:unanswered:assign'))
        .map(m => ({ id: m.id, refs: [...(m.refs ?? [])] }));
    } finally { s.close(); }
  };

  const alertsInitial = unreadAlertsForDsp();
  if (alertsInitial.length !== 1) return fail('expected-1-folded-alert', { count: alertsInitial.length, alertsInitial });
  const foldedAlertId = alertsInitial[0]!.id;

  // 3. Wire DSP with real MsgStore readOverdueAssigns & ackOverdueAssign
  const dspCard = loadCard('dsp');
  const hints: Record<string, { seat: string; until: string }> = {};
  const dspUnclaimed: Array<{ cell: string; seat: string }> = [];
  let allowUnclaimAll = false;

  const readOverdueAssigns = (): Array<{ cell: string; seat: string; msgId?: number; alertId?: number }> => {
    const s = openStore(true);
    try {
      const alerts = s.list('DSP', 0, 50, { includeAcked: false })
        .filter(m => m.from.toUpperCase() === 'COS' && (m.refs ?? []).includes('cos:unanswered:assign'));
      const out: Array<{ cell: string; seat: string; msgId?: number; alertId?: number }> = [];
      for (const a of alerts) {
        for (const ref of a.refs ?? []) {
          if (!ref.startsWith('msg:')) continue;
          const msgId = Number(ref.slice(4));
          if (!Number.isFinite(msgId)) continue;
          const orig = s.db.query('SELECT recipient, refs_json FROM msg_messages WHERE id = ?').get(msgId) as { recipient: string; refs_json: string | null } | null;
          if (!orig) continue;
          let refs: string[] = [];
          try { const parsed = JSON.parse(orig.refs_json ?? '[]'); if (Array.isArray(parsed)) refs = parsed.filter((x): x is string => typeof x === 'string'); } catch { refs = []; }
          const cell = refs.find(r => r.startsWith('cell:'))?.slice(5);
          if (cell) out.push({ cell, seat: orig.recipient.toUpperCase(), msgId, alertId: a.id });
        }
      }
      return out;
    } finally { s.close(); }
  };

  const ackOverdueAssign = (alertId: number): void => {
    const s = openStore(false);
    try { s.ackMessage('DSP', alertId); } finally { s.close(); }
  };

  const dspDeps: HandStewardDeps = {
    readHands: () => [
      { seat: 'HAND-4', state: 'idle', idleMin: 30, since: atMin(10).getTime() },
      { seat: 'HAND-5', state: 'idle', idleMin: 25, since: atMin(15).getTime() },
      { seat: 'HAND-6', state: 'idle', idleMin: 20, since: atMin(20).getTime() },
    ],
    readCells: () => ({ version: '0.4.23', cells: cells.map(c => ({ id: c.id, title: c.title, status: c.status, paths: [], ...(c.owner ? { owner: c.owner } : {}), ...(c.priority ? { priority: c.priority } : {}) })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat, _by, at) => { hints[cell] = { seat, until: new Date(at.getTime() + 45 * 60_000).toISOString() }; },
    unhint: (cell) => { const had = !!hints[cell]; delete hints[cell]; return had; },
    modelFor: (seat) => ({ line: `model: sim (${seat})`, tier: 'mid' }),
    post: (_key, to, body) => {
      const s = openStore();
      try { return s.post({ from: 'DSP', to, body, kind: 'coord', intent: 'request' }).id; } finally { s.close(); }
    },
    wake: async () => 'woken',
    unclaim: (cell, seat) => {
      // Tick 1: only CELL-A succeeds; CELL-B & CELL-C fail (simulating partial failure / budget deferral).
      if (!allowUnclaimAll && cell !== 'CELL-A') return false;
      const item = cells.find(c => c.id === cell) as { owner?: string } | undefined;
      if (!item || item.owner?.toUpperCase() !== seat.toUpperCase()) return false;
      delete item.owner;
      dspUnclaimed.push({ cell, seat });
      return true;
    },
    readOverdueAssigns,
    ackOverdueAssign,
    clock: () => clock.getTime(),
  };

  const dspBody = createHandStewardBody({ stateRoot, card: dspCard }, dspDeps);
  const dspPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };

  // Tick 1: partial success (CELL-A unclaimed, CELL-B & CELL-C fail)
  clock = atMin(40);
  await tickAgent(dspCard, dspBody, dspPorts, clock);
  const tick1Unclaimed = [...dspUnclaimed];
  ctx.recorder.event('tick1', { unclaimed: tick1Unclaimed, alertsAfterTick1: unreadAlertsForDsp().length });

  if (tick1Unclaimed.length !== 1 || tick1Unclaimed[0]!.cell !== 'CELL-A') {
    return fail('tick1-expected-only-cell-a', { dspUnclaimed: tick1Unclaimed });
  }
  const alertsAfterTick1 = unreadAlertsForDsp();
  if (alertsAfterTick1.length !== 1 || alertsAfterTick1[0]!.id !== foldedAlertId) {
    return fail('folded-alert-acked-prematurely', { foldedAlertId, alertsAfterTick1 });
  }

  // Tick 2: remaining cells (CELL-B, CELL-C) are now allowed to unclaim and must be recovered from the preserved alert
  allowUnclaimAll = true;
  clock = atMin(120);
  await tickAgent(dspCard, dspBody, dspPorts, clock);
  const tick2Unclaimed = [...dspUnclaimed];
  ctx.recorder.event('tick2', { unclaimed: tick2Unclaimed, alertsAfterTick2: unreadAlertsForDsp().length });

  if (tick2Unclaimed.length !== 3) {
    return fail('tick2-missed-remaining-cells', { dspUnclaimed: tick2Unclaimed });
  }
  const alertsAfterTick2 = unreadAlertsForDsp();
  if (alertsAfterTick2.length !== 0) {
    return fail('folded-alert-not-acked-after-all-done', { alertsAfterTick2 });
  }

  ctx.recorder.event('simkit.metric', { tasks: 3, completed: dspUnclaimed.length, calls: 2, hints: 0 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-51713-PROOF',
  title: 'DSP preserves remaining overdue cells in folded COS alert until all are unclaimed',
  run,
}];
