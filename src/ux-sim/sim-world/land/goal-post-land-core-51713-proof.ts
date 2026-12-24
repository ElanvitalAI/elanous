// GOAL-POST-LAND-CORE-51713-PROOF — DSP preserves remaining overdue cells in folded COS alert until all are unclaimed
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { readPrescriptionMailPolicy, unansweredRows } from '../../../kit/mail-door/prescription-mail.js';
import { createBody as createHandStewardBody, liveDeps, type DspDeps as HandStewardDeps } from '../../../loop-agent/bodies/hand-steward.js';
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

  // Review repairs: key and merge 8bbfa28e337; folded ack a0b6e9f076e;
  // reply/board recheck 8bbfa28e337; classification ed08f5dff1b0;
  // real isolated DSP read/ack evidence 6723ddc4a11a and 4c9d2d74df7d.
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

  // 1. DSP assigns three cells, including two distinct cells to HAND-1.
  const a1 = await seatAssign({ seat: 'HAND-1', cellId: 'CELL-A', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const a2 = await seatAssign({ seat: 'HAND-2', cellId: 'CELL-B', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const a3 = await seatAssign({ seat: 'HAND-1', cellId: 'CELL-C', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  if (!a1.ok || !a2.ok || !a3.ok) return fail('assign-failed', { a1, a2, a3 });

  // The third assignment becomes overdue on the next COS tick, within the fold window.
  const delay = openStore();
  try { delay.db.query('UPDATE msg_messages SET deadline_at = ? WHERE id = ?').run(atMin(36).toISOString(), a3.mailId); } finally { delay.close(); }

  // 2. Consecutive COS ticks fold all 3 overdue assign mails into one alert to DSP
  const cosCard = loadCard('steward-mail');
  const cosLive = liveMailQueueDeps({ stateRoot, card: cosCard }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const cosDeps: MailQueueDeps = { ...cosLive, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] };
  const cosBody = createMailQueueBody({ stateRoot, card: cosCard }, cosDeps);
  const cosPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', cosCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(35);
  await supervisorTick(cosCard, cosBody, cosPorts, clock);
  const afterFirst = openStore(true);
  try {
    const refs = afterFirst.list('DSP', 0, 50, { includeAcked: false }).flatMap(m => m.refs ?? []);
    if (!refs.includes(`msg:${a1.mailId}`) || !refs.includes(`msg:${a2.mailId}`) || refs.includes(`msg:${a3.mailId}`)) return fail('first-cos-tick', refs);
  } finally { afterFirst.close(); }
  clock = atMin(37);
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
  const initialRefs = alertsInitial[0]!.refs;
  if (![a1.mailId, a2.mailId, a3.mailId].every(id => initialRefs.includes(`msg:${id}`))) return fail('second-cos-tick-lost-target', initialRefs);
  ctx.recorder.event('cos-consecutive-ticks', { refs: initialRefs });

  // 3. Wire DSP with real MsgStore readOverdueAssigns & ackOverdueAssign
  const dspCard = loadCard('dsp');
  const hints: Record<string, { seat: string; until: string }> = {};
  const dspUnclaimed: Array<{ cell: string; seat: string }> = [];
  let stage: 'budget' | 'failure' | 'recover' = 'budget';
  let elapsedMs = 0;
  const attempts: string[] = [];

  const dspLive = liveDeps(stateRoot, dspCard, { msgStorePath: storePath });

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
      attempts.push(`${stage}:${cell}`);
      if (stage === 'budget' && cell === 'CELL-A') elapsedMs += 120_000;
      if (stage === 'failure' && cell !== 'CELL-A') return false;
      const item = cells.find(c => c.id === cell) as { owner?: string } | undefined;
      if (!item || item.owner?.toUpperCase() !== seat.toUpperCase()) return false;
      delete item.owner;
      dspUnclaimed.push({ cell, seat });
      return true;
    },
    readOverdueAssigns: dspLive.readOverdueAssigns,
    ackOverdueAssign: dspLive.ackOverdueAssign,
    clock: () => clock.getTime() + elapsedMs,
  };

  const dspBody = createHandStewardBody({ stateRoot, card: dspCard }, dspDeps);
  const dspPorts: AgentPorts = { memory: fileAgentMemory(stateRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };

  // Tick 1: a slow successful unclaim consumes the claim budget; subsequent actions must defer.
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

  const budgetStats = JSON.parse(readFileSync(join(dspPorts.memory.root, 'threads.json'), 'utf8')) as { threads: Array<{ id: string; deferred: number }> };
  if (!budgetStats.threads.some(t => t.id === 'claim' && t.deferred > 0) || attempts.some(a => a === 'budget:CELL-B' || a === 'budget:CELL-C')) return fail('budget-did-not-defer', { budgetStats, attempts });
  ctx.recorder.event('budget-deferral', { budgetStats, attempts });

  // Tick 2: outside failures must leave the notification retryable.
  stage = 'failure'; elapsedMs = 0;
  clock = atMin(120);
  await tickAgent(dspCard, dspBody, dspPorts, clock);
  if (!attempts.includes('failure:CELL-B') || !attempts.includes('failure:CELL-C') || unreadAlertsForDsp().length !== 1 || dspUnclaimed.length !== 1) return fail('failed-targets-not-retained', { attempts, dspUnclaimed, alerts: unreadAlertsForDsp() });
  ctx.recorder.event('failure-retry', { attempts, alerts: unreadAlertsForDsp() });

  // Tick 3: recover both targets from the preserved alert.
  stage = 'recover';
  clock = atMin(200);
  await tickAgent(dspCard, dspBody, dspPorts, clock);
  const tick2Unclaimed = [...dspUnclaimed];
  ctx.recorder.event('tick3', { unclaimed: tick2Unclaimed, alertsAfterTick2: unreadAlertsForDsp().length });

  if (tick2Unclaimed.length !== 3) {
    return fail('tick3-missed-remaining-cells', { dspUnclaimed: tick2Unclaimed });
  }
  const alertsAfterTick2 = unreadAlertsForDsp();
  if (alertsAfterTick2.length !== 0) {
    return fail('folded-alert-not-acked-after-all-done', { alertsAfterTick2 });
  }

  const ledger = openStore(true);
  try {
    const ack = ledger.explicitAck('DSP', foldedAlertId);
    if (ack !== 'acked') return fail('missing-ack-ledger-row', { ack });
    ctx.recorder.event('notification-ack', { alertId: foldedAlertId, ack });
    ctx.recorder.event('target-outcomes', { outcomes: dspUnclaimed });
  } finally { ledger.close(); }

  // A new hand, unlike another cell on the same hand, must get a new alert in the same bucket.
  cells.push(
    { id: 'CELL-D', title: 'New hand one', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
    { id: 'CELL-E', title: 'New hand two', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP' },
  );
  clock = atMin(210);
  const firstHand = await seatAssign({ seat: 'HAND-2', cellId: 'CELL-D', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  const secondHand = await seatAssign({ seat: 'HAND-3', cellId: 'CELL-E', actor: 'DSP', caller: 'resource-steward' }, makeAssignDeps());
  if (!firstHand.ok || !secondHand.ok) return fail('new-hand-assign-failed', { firstHand, secondHand });
  const handStore = openStore();
  try {
    handStore.db.query('UPDATE msg_messages SET deadline_at = ? WHERE id = ?').run(atMin(211).toISOString(), firstHand.mailId);
    handStore.db.query('UPDATE msg_messages SET deadline_at = ? WHERE id = ?').run(atMin(215).toISOString(), secondHand.mailId);
  } finally { handStore.close(); }
  clock = atMin(214);
  await supervisorTick(cosCard, cosBody, cosPorts, clock);
  const firstRefs = unreadAlertsForDsp().flatMap(alert => alert.refs);
  if (!firstRefs.includes(`msg:${firstHand.mailId}`) || firstRefs.includes(`msg:${secondHand.mailId}`)) return fail('first-new-hand-tick', firstRefs);
  clock = atMin(216);
  await supervisorTick(cosCard, cosBody, cosPorts, clock);
  const secondRefs = unreadAlertsForDsp().flatMap(alert => alert.refs);
  if (!secondRefs.includes(`msg:${firstHand.mailId}`) || !secondRefs.includes(`msg:${secondHand.mailId}`)) return fail('second-new-hand-tick', secondRefs);
  ctx.recorder.event('consecutive-new-hands', { firstRefs, secondRefs });
  const newHandRoot = join(stateRoot, 'new-hands');
  const newHandPorts: AgentPorts = { memory: fileAgentMemory(newHandRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(220);
  await tickAgent(dspCard, createHandStewardBody({ stateRoot: newHandRoot, card: dspCard }, dspDeps), newHandPorts, clock);
  if (unreadAlertsForDsp().length !== 0 || !dspUnclaimed.some(x => x.cell === 'CELL-D') || !dspUnclaimed.some(x => x.cell === 'CELL-E')) return fail('new-hands-not-processed', { dspUnclaimed, alerts: unreadAlertsForDsp() });

  // A board change between observation and the action must defeat stale unclaim.
  const raceRoot = join(stateRoot, 'race');
  mkdirSync(raceRoot, { recursive: true });
  const raceCells: ChecklistItem[] = [
    { id: 'CELL-R', title: 'Race target', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP', owner: 'HAND-1' },
    { id: 'CELL-S', title: 'Stable target', status: 'yellow', priority: 'P1', updatedAt: ts0, updatedBy: 'DSP', owner: 'HAND-2' },
  ];
  const raceStore = openStore();
  let raceAlert: number;
  try {
    const r = raceStore.post({ from: 'DSP', to: 'HAND-1', kind: 'assign', body: '[SEAT-ASSIGN] race', refs: ['cell:CELL-R'], needsAck: true }, { dedupe: false });
    const stable = raceStore.post({ from: 'DSP', to: 'HAND-2', kind: 'assign', body: '[SEAT-ASSIGN] stable', refs: ['cell:CELL-S'], needsAck: true }, { dedupe: false });
    raceAlert = raceStore.post({ from: 'COS', to: 'DSP', kind: 'coord', body: 'overdue race', refs: ['cos:unanswered:assign', `msg:${r.id}`, `msg:${stable.id}`] }, { dedupe: false }).id;
  } finally { raceStore.close(); }
  let reads = 0;
  const raceAttempts: string[] = [];
  const raceDeps: HandStewardDeps = {
    ...dspDeps,
    readCells: () => {
      reads++;
      if (reads === 2) (raceCells[0] as { owner?: string }).owner = 'HAND-3';
      return { version: '0.4.23', cells: raceCells.map(c => ({ id: c.id, title: c.title, status: c.status, paths: [], ...(c.owner ? { owner: c.owner } : {}) })) };
    },
    unclaim: (cell, seat) => {
      raceAttempts.push(`${cell}@${seat}`);
      const c = raceCells.find(x => x.id === cell) as { owner?: string } | undefined;
      if (!c || c.owner !== seat) return false;
      delete c.owner;
      return true;
    },
  };
  const racePorts: AgentPorts = { memory: fileAgentMemory(raceRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(240);
  await tickAgent(dspCard, createHandStewardBody({ stateRoot: raceRoot, card: dspCard }, raceDeps), racePorts, clock);
  if (reads < 2 || raceCells[0]!.owner !== 'HAND-3' || raceAttempts.includes('CELL-R@HAND-1') || !raceAttempts.includes('CELL-S@HAND-2')) return fail('assignment-not-revalidated', { reads, raceCells, raceAttempts });
  const raceLedger = openStore(true);
  try { if (raceLedger.explicitAck('DSP', raceAlert) !== null) return fail('race-alert-acked', { raceAlert }); } finally { raceLedger.close(); }
  ctx.recorder.event('assignment-revalidated', { reads, raceAttempts, owner: raceCells[0]!.owner, raceAlert });

  // A reply arriving after DSP observes but before the unclaim is equally decisive.
  const replyRoot = join(stateRoot, 'reply-race');
  const replyCells = [
    { id: 'CELL-T', title: 'Reply target', status: 'yellow' as const, owner: 'HAND-1' },
    { id: 'CELL-U', title: 'Unanswered target', status: 'yellow' as const, owner: 'HAND-2' },
  ];
  const replyStore = openStore();
  let replyId: number;
  let replyAlert: number;
  try {
    replyId = replyStore.post({ from: 'DSP', to: 'HAND-1', kind: 'assign', body: '[SEAT-ASSIGN] reply race', refs: ['cell:CELL-T'], needsAck: true }, { dedupe: false }).id;
    const u = replyStore.post({ from: 'DSP', to: 'HAND-2', kind: 'assign', body: '[SEAT-ASSIGN] unanswered', refs: ['cell:CELL-U'], needsAck: true }, { dedupe: false });
    replyAlert = replyStore.post({ from: 'COS', to: 'DSP', kind: 'coord', body: 'overdue reply race', refs: ['cos:unanswered:assign', `msg:${replyId}`, `msg:${u.id}`] }, { dedupe: false }).id;
  } finally { replyStore.close(); }
  let replyReads = 0;
  const replyAttempts: string[] = [];
  const replyDeps: HandStewardDeps = {
    ...dspDeps,
    readCells: () => {
      if (++replyReads === 2) {
        const s = openStore();
        try { s.post({ from: 'HAND-1', to: 'DSP', kind: 'reply', intent: 'info', replyTo: replyId, body: 'I accept' }, { dedupe: false }); } finally { s.close(); }
      }
      return { version: '0.4.23', cells: replyCells.map(c => ({ ...c, paths: [] })) };
    },
    unclaim: (cell, seat) => {
      replyAttempts.push(`${cell}@${seat}`);
      const item = replyCells.find(c => c.id === cell);
      if (!item || item.owner !== seat) return false;
      item.owner = '';
      return true;
    },
  };
  const replyPorts: AgentPorts = { memory: fileAgentMemory(replyRoot, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} };
  clock = atMin(280);
  await tickAgent(dspCard, createHandStewardBody({ stateRoot: replyRoot, card: dspCard }, replyDeps), replyPorts, clock);
  if (replyReads < 2 || replyAttempts.includes('CELL-T@HAND-1') || !replyAttempts.includes('CELL-U@HAND-2') || replyCells[0]!.owner !== 'HAND-1') return fail('reply-not-revalidated', { replyReads, replyAttempts, replyCells });
  const replyLedger = openStore(true);
  try { if (replyLedger.explicitAck('DSP', replyAlert) !== null) return fail('reply-race-alert-acked', { replyAlert }); } finally { replyLedger.close(); }
  ctx.recorder.event('reply-revalidated', { replyReads, replyAttempts, replyAlert });

  ctx.recorder.event('simkit.metric', { tasks: 8, completed: 8, calls: 6, hints: 0 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51713-PROOF',
  title: 'DSP preserves remaining overdue cells in folded COS alert until all are unclaimed',
  run,
}];
