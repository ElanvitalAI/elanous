import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { UNANSWERED_REF, readPrescriptionMailPolicy } from '../../../kit/mail-door/prescription-mail.js';
import { createBody as createHandStewardBody, type DspDeps as HandStewardDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-15T07:00:00.000Z');
const atMin = (m: number): Date => new Date(T0 + m * 60_000);
const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data).slice(0, 2000) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `seat-assign-alerts-${ctx.seed}`);
  mkdirSync(join(stateRoot, 'msg'), { recursive: true });
  const storePath = join(stateRoot, 'msg', 'messages.sqlite');
  const policy = readPrescriptionMailPolicy();
  if (!policy) return fail('policy-missing', 'graphs/policies/prescription-mail.yaml unreadable');

  let clock = atMin(0);
  const now = () => clock;
  const openStore = () => new MsgStore(storePath, { now });

  const ts0 = atMin(0).toISOString();
  const cells: ChecklistItem[] = [
    { id: 'CELL-C1', title: 'C1 cell', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-E1A', title: 'E1A cell', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'OP' },
    { id: 'CELL-E1B', title: 'E1B cell', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'OP' },
    { id: 'CELL-U1', title: 'U1 cell 1', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-U2', title: 'U1 cell 2', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-U3', title: 'U1 cell 3', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
  ];
  const allHands = ['HAND-11', 'HAND-17', 'HAND-1', 'HAND-2', 'HAND-3', 'HAND-4', 'HAND-5', 'HAND-6'];
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'DSP', 'COS', ...allHands] }] });
  const makeAssignDeps = (): SeatAssignDeps => ({
    coordinators: () => ({ hq: 'OP', spaces: [] }),
    federationSeats: () => new Set(['OP', 'DSP', 'COS', ...allHands]),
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
    now,
  });

  // ── C1: DSP assigns CELL-C1 to HAND-11 ──────────────────────────────────────────────────────────
  const c1Assign = await seatAssign({ seat: 'HAND-11', cellId: 'CELL-C1', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  if (!c1Assign.ok) return fail('C1-dsp-seatAssign-refused', c1Assign);

  // Verify the SEAT-ASSIGN mail carries DSP as sender and actor
  {
    const s = openStore();
    try {
      const mail = s.list('HAND-11', 0, 20, { includeAcked: true }).find(m => m.id === c1Assign.mailId);
      if (!mail || mail.from !== 'DSP' || !mail.body.includes('by DSP')) {
        return fail('C1-mail-sender-actor', { mail });
      }
    } finally { s.close(); }
  }

  // COS tick wiring
  const cosCard = loadCard('steward-mail');
  const cosLive = liveMailQueueDeps({ stateRoot, card: cosCard }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const cosDeps: MailQueueDeps = { ...cosLive, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] };
  const cosBody = createMailQueueBody({ stateRoot, card: cosCard }, cosDeps);
  const cosPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', cosCard.supervisor), post: () => 1, beat: () => {} };
  const cosTick = async (at: Date) => { clock = at; return (await supervisorTick(cosCard, cosBody, cosPorts, at)).report; };

  const alertsFor = (recipient: string) => {
    const s = openStore();
    try {
      return s.list(recipient, 0, 200, { includeAcked: true })
        .filter(m => m.from === 'COS' && (m.refs ?? []).includes(UNANSWERED_REF))
        .map(m => ({ id: m.id, to: m.to, refs: m.refs ?? [], body: m.body }));
    } finally { s.close(); }
  };

  // Advance past due (+35m): COS alerts DSP, never OP
  await cosTick(atMin(35));
  const dspAlertsC1 = alertsFor('DSP');
  const opAlertsC1 = alertsFor('OP');
  if (dspAlertsC1.length !== 1 || opAlertsC1.length !== 0) {
    return fail('C1-cos-alert-routing', { dspAlertsC1, opAlertsC1 });
  }

  // ── E1: OP manually assigns HAND-17 twice within 30m -> OP alerted, folded to 1 row per 30m ────
  clock = atMin(40);
  const e1a = await seatAssign({ seat: 'HAND-17', cellId: 'CELL-E1A', actor: 'OP', caller: 'cli:manual' }, makeAssignDeps());
  if (!e1a.ok) return fail('E1-op-assign-a', e1a);
  clock = atMin(50);
  const e1b = await seatAssign({ seat: 'HAND-17', cellId: 'CELL-E1B', actor: 'OP', caller: 'cli:manual' }, makeAssignDeps());
  if (!e1b.ok) return fail('E1-op-assign-b', e1b);

  // At +72m, e1a (due 70m) is overdue -> OP gets 1 alert
  await cosTick(atMin(72));
  const opAlertsE1a = alertsFor('OP');
  if (opAlertsE1a.length !== 1 || !opAlertsE1a[0]!.body.includes('HAND-17')) {
    return fail('E1-op-first-alert', { opAlertsE1a });
  }

  // At +82m, e1b (due 80m) is overdue (10m after first alert, same hand HAND-17, same assigner OP) -> folded into 1 row!
  await cosTick(atMin(82));
  const opAlertsE1b = alertsFor('OP');
  if (opAlertsE1b.length !== 1) {
    return fail('E1-op-repeat-not-folded-30m', { count: opAlertsE1b.length, opAlertsE1b });
  }

  // ── U1: DSP assigns 3 cells to 3 hands -> 1 folded row to DSP, 0 new to OP -> DSP reassigns ────
  clock = atMin(120);
  const u1 = await seatAssign({ seat: 'HAND-1', cellId: 'CELL-U1', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const u2 = await seatAssign({ seat: 'HAND-2', cellId: 'CELL-U2', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const u3 = await seatAssign({ seat: 'HAND-3', cellId: 'CELL-U3', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  if (!u1.ok || !u2.ok || !u3.ok) return fail('U1-dsp-assigns', { u1, u2, u3 });

  const dspBeforeU1 = alertsFor('DSP').length;
  const opBeforeU1 = alertsFor('OP').length;
  await cosTick(atMin(155));
  const dspAfterU1 = alertsFor('DSP');
  const opAfterU1 = alertsFor('OP');
  if (dspAfterU1.length - dspBeforeU1 !== 1 || opAfterU1.length !== opBeforeU1) {
    return fail('U1-cos-folded-alert', { dspBeforeU1, dspAfter: dspAfterU1.length, opBeforeU1, opAfter: opAfterU1.length, dspAfterU1 });
  }

  // DSP's next tick: reads overdue assigns, unclaims from HAND-1..3, and reassigns to HAND-4..6
  const dspCard = loadCard('dsp');
  const hints: Record<string, { seat: string; until: string }> = {};
  const dspPosted: Array<{ key: string; to: string; body: string }> = [];
  const dspUnclaimed: Array<{ cell: string; seat: string }> = [];
  const dspWoken: Array<{ seat: string; cell: string }> = [];

  const readOverdueFromStore = (): Array<{ cell: string; seat: string; msgId?: number; alertId?: number }> => {
    const s = openStore();
    try {
      const alerts = s.list('DSP', 0, 100, { includeAcked: false })
        .filter(m => m.from === 'COS' && (m.refs ?? []).includes('cos:unanswered:assign'));
      const out: Array<{ cell: string; seat: string; msgId?: number; alertId?: number }> = [];
      for (const a of alerts) {
        const msgIds = (a.refs ?? []).filter(r => r.startsWith('msg:')).map(r => Number(r.slice(4))).filter(Number.isFinite);
        for (const id of msgIds) {
          const orig = s.db.query('SELECT recipient, refs_json FROM msg_messages WHERE id = ?').get(id) as { recipient: string; refs_json: string | null } | null;
          if (!orig) continue;
          let refs: string[] = [];
          try { const parsed = JSON.parse(orig.refs_json ?? '[]'); if (Array.isArray(parsed)) refs = parsed.filter((x): x is string => typeof x === 'string'); } catch { refs = []; }
          const cellRef = refs.find(r => r.startsWith('cell:'))?.slice(5);
          if (!cellRef) continue;
          const boardItem = cells.find(c => c.id === cellRef);
          if (boardItem && boardItem.status === 'yellow' && boardItem.owner?.toUpperCase() === orig.recipient.toUpperCase()) {
            out.push({ cell: cellRef, seat: orig.recipient.toUpperCase(), msgId: id, alertId: a.id });
          }
        }
      }
      return out;
    } finally { s.close(); }
  };

  const dspDeps: HandStewardDeps = {
    readHands: () => [
      { seat: 'HAND-4', state: 'idle', idleMin: 30, since: atMin(125).getTime() },
      { seat: 'HAND-5', state: 'idle', idleMin: 25, since: atMin(130).getTime() },
      { seat: 'HAND-6', state: 'idle', idleMin: 20, since: atMin(135).getTime() },
      { seat: 'HAND-7', state: 'idle', idleMin: 15, since: atMin(140).getTime() },
    ],
    readCells: () => ({ version: '0.4.23', cells: cells.map(c => ({ id: c.id, title: c.title, status: c.status, paths: [], ...(c.owner ? { owner: c.owner } : {}), ...(c.priority ? { priority: c.priority } : {}) })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat, _by, at) => { hints[cell] = { seat, until: new Date(at.getTime() + 45 * 60_000).toISOString() }; },
    unhint: (cell) => { const had = !!hints[cell]; delete hints[cell]; return had; },
    modelFor: (seat) => ({ line: `model: sim (${seat})`, tier: 'mid' }),
    post: (key, to, body) => {
      dspPosted.push({ key, to, body });
      const s = openStore();
      try { return s.post({ from: 'DSP', to, body, kind: 'coord', intent: 'request' }).id; } finally { s.close(); }
    },
    wake: async (seat, cell) => { dspWoken.push({ seat, cell }); return 'woken'; },
    unclaim: (cell, seat) => {
      const item = cells.find(c => c.id === cell) as { owner?: string } | undefined;
      if (!item || item.owner?.toUpperCase() !== seat.toUpperCase()) return false;
      delete item.owner;
      dspUnclaimed.push({ cell, seat });
      return true;
    },
    readOverdueAssigns: readOverdueFromStore,
    clock: () => clock.getTime(),
  };

  const dspBody = createHandStewardBody({ stateRoot, card: dspCard }, dspDeps);
  const dspPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(160);
  const dspTickRes = await tickAgent(dspCard, dspBody, dspPorts, clock);

  const reassignedCells = ['CELL-U1', 'CELL-U2', 'CELL-U3'].filter(id => {
    const item = cells.find(c => c.id === id);
    return !item?.owner && hints[id] && ['HAND-4', 'HAND-5', 'HAND-6', 'HAND-7'].includes(hints[id]!.seat);
  });
  if (reassignedCells.length !== 3 || dspUnclaimed.length < 3) {
    return fail('U1-dsp-did-not-reassign', { reassignedCells, dspUnclaimed, hints, dspTickRes, overdue: readOverdueFromStore() });
  }

  ctx.recorder.event('proof:ok', { c1: c1Assign.mailId, e1a: e1a.mailId, e1b: e1b.mailId, dspUnclaimed, hints });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-SEAT-ASSIGN-ALERTS-TO-ASSIGNER-PROOF',
  title: 'SEAT-ASSIGN carries real assigner, COS folds unreplied alerts to assigner (not OP), and DSP reassigns overdue cells on next tick',
  run,
}];
