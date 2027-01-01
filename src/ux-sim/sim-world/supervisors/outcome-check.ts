// SIM-WORLD supervisors · OUTCOME-CHECK-ONE «결과 계약» (대표 11-30 05:4x «밤사이 관측·인지·힐링 구멍이 너무 많다» ·
// seat-state/OP/evidence/20261130/OCH-HOLES-1130.md) — six of the night's fourteen holes as scenes, on the SHIPPED pieces:
// kit/outcome-check contracts.yaml · kit/incident policy.yaml · the four graphs/triggers/outcome-*.yaml · the supervisor
// auditor's graph body · the silence-watch graph body card through the loop-agent runtime. Only the outside is faked: the
// clock, the receipts a seat leaves, the release facts, the hand-pool snapshot, OP's unread count, and the mail sink.
//   OUTCOME-CUT-ABSENT       ② cutAt + 10 min passed and the release never left rehearsal → ONE P0 incident to RELEASE-ROCKET at +10 ·
//                            a cut that starts inside the 10 min → none
//   OUTCOME-UNMEASURED       ④ three door wakes: seen → met · never seen → retry at 5 → incident at 10 owned by the sender ·
//                            an unreadable receipt source → its own «미측정» incident (unmeasured:<id>), never «fine»
//   OUTCOME-WAKE-SEEN        ⑤ the silence-watch doorbell (redeliver, no body readback) gets the wake-seen contract from the
//                            runtime: seen → met · unseen → incident to SILENCE-WATCH at 10 · an act with no contract is counted
//   OUTCOME-KPI-UNACTED      ⑥ ready/idle 19 and no hand-pool act for 15 min → ONE incident to OP · a pool that acts and
//                            recovers → none
//   OUTCOME-MAIL-UNSEEN      ⑦ OP leaves no seen receipt for 15 min while it has unread mail → incident assigned to OP (OPC remapped) · OP sees again
//                            and stops → the new silence is a second incident · OP reading every 10 min → none
//   OUTCOME-WAKE-REPEAT      ⑭ three unconfirmed wakes to one seat: 1st → the waker · 2nd/3rd → its coordinator OP («2회 = 상위»)
//                            ⊕ the wake path itself (≥ 3 failed · 30 min no wake met) → ONE incident assigned to OP (OPC remapped)
// Engines: legacy = the kit called directly (expectOutcome · checkDoorOutcomes · checkAgentOutcomes · evaluatePredicate on the
// shipped predicate + the shipped node) · graph = the shipped units: the real trigger registry (edge dedupe · cooldown · goal
// check) running the shipped outcome-incident node, the supervisor-auditor graph body tick (its report walks the door
// contracts), the silence-watch graph body card through tickAgent (the runtime registers the contract). Literal
// expectations (OPS-RULES 11) · LLM 0 · no mail outside the universe.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { setSchedule } from '../../../release-loop/release-schedule.js';
import { absentCutScheduleFacts, type Facts } from '../../../loops/trigger-facts.js';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadIncidentPolicy, raise, readIncidents, readReadbacks, tick, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { checkAgentOutcomes, checkDoorOutcomes, expectOutcome, loadOutcomeContracts, outcomeStats, type OutcomeContracts, type OutcomePorts } from '../../../kit/outcome-check/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type ActionResult, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { evaluatePredicate, type ConditionProbes, type Predicate } from '../../../loops/trigger-conditions.js';
import { outcomeIncident, outcomeIncidentIo } from '../../../loops/trigger-nodes.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerRunInput, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-11-29T19:00:00Z'); // 04:00 KST — the 0.3.40 cut minute
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const at = (m: number): Date => new Date(T0 + m * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Sent { readonly m: number; readonly kind: string; readonly to: string; readonly key: string }

/** One universe: the shipped incident policy and contracts on a temp state root · a mail/card recorder · a fake outside. */
function universe(ctx: SimWorldScenarioContext, part: string) {
  const stateRoot = join(ctx.universeRoot, `${part}-${ctx.engine}-${ctx.seed}`); const seatState = join(stateRoot, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const { policy, error } = loadIncidentPolicy(); if (!policy) throw new Error(error ?? 'incident policy');
  const { contracts, error: cErr } = loadOutcomeContracts(); if (!contracts) throw new Error(cErr ?? 'outcome contracts');
  let clock = T0;
  const sent: Sent[] = [];
  const io: IncidentIo = { stateRoot, policy, notify: (n: IncidentNotice) => { sent.push({ m: (clock - T0) / MIN, kind: n.kind, to: n.to, key: n.key }); } };
  const receipts = new Map<number, string[]>();   // message id → receipt states (a seat «seeing» it)
  const unreadable = new Set<number>();           // message ids whose receipt source cannot be read (no seat-state)
  const json = new Map<string, unknown>();
  const outside = { unread: 0, lastSeen: null as number | null, facts: {} as Facts };
  const conditions: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null,
    mtimeMs: p => (existsSync(p) ? statSync(p).mtimeMs : null),
    readJson: p => (json.has(p) ? json.get(p) : (() => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return undefined; } })()),
    readLines: p => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []),
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => outside.unread,
    publishedVersions: async () => [], installedVersion: async () => null,
    lastMailAt: async () => null, lastSeenAt: async () => outside.lastSeen,
    facts: () => outside.facts,
  };
  const ports: OutcomePorts = { conditions, stateRoot, seatState, receiptStates: id => (unreadable.has(id) ? null : receipts.get(id) ?? ['posted']) };
  const see = (id: number) => receipts.set(id, ['posted', 'delivered', 'seen']);
  return { stateRoot, seatState, policy, contracts, io, sent, ports, conditions, receipts, unreadable, json, outside, see,
    set: (m: number) => { clock = T0 + m * MIN; }, now: () => new Date(clock) };
}
type U = ReturnType<typeof universe>;
const incidentRows = (u: U) => readIncidents(u.io).map(i => `${i.key}:${i.owner}:${i.meta.severity}`).sort();

/** The shipped trigger: its predicate ⊕ its one node input (graphs/triggers/<id>.yaml). */
function shipped(id: string) {
  const file = join('graphs', 'triggers', `${id}.yaml`);
  const decl = readTriggerDecl(file, REPO);
  const doc = parseYaml(readFileSync(join(REPO, file), 'utf8')) as { nodes: Array<{ id: string; recipe?: string; with?: Record<string, unknown> }> };
  const node = doc.nodes.find(n => n.recipe === 'cmd:trigger-outcome-incident');
  if (!node?.with || !decl.condition) throw new Error(`${id}: no outcome-incident node / condition`);
  return { decl, predicate: decl.condition.predicate as Predicate, nodeInput: node.with, cooldownMin: decl.condition.cooldownMin };
}

/** Run a shipped absence trigger over [0, end] every 2 min (the registry tick). legacy = evaluatePredicate + the node
 *  directly (fire once per new key outside the cooldown) · graph = the real registry dispatching the node. Returns fire minutes. */
async function runTrigger(ctx: SimWorldScenarioContext, u: U, id: string, end: number, step: (m: number) => void | Promise<void>): Promise<number[]> {
  const t = shipped(id);
  const fires: number[] = [];
  const vars = { stateRoot: u.stateRoot, seatState: u.seatState };
  const node = (input: Partial<TriggerRunInput>, runId: string) => outcomeIncident({ graphId: id, runId, input, nodeInput: t.nodeInput },
    { raise: (key, owner, by, severity, detail) => { const r = raise(outcomeIncidentIo(u.io, t.nodeInput.notify_also), { key, owner, by, ...(severity ? { severity } : {}), detail }, u.now()); return { outcome: r.outcome, ...(r.error ? { error: r.error } : {}) }; } });
  if (ctx.engine === 'legacy') {
    const memo: Record<string, unknown> = {}; const keys = new Set<string>(); let last = -Infinity;
    const expand = (s: string) => s.replaceAll('{stateRoot}', u.stateRoot).replaceAll('{seatState}', u.seatState);
    for (let m = 0; m <= end; m += 2) {
      u.set(m); await step(m);
      const r = await evaluatePredicate(t.predicate, u.conditions, { expand, sinceIso: at(0).toISOString(), memo });
      if (!r.met || keys.has(r.key) || m - last < t.cooldownMin) continue;
      keys.add(r.key); last = m; fires.push(m);
      node({ graphId: id, window: `legacy-${m}`, stage: 'live', attempt: 1, vars, reason: `condition: ${r.evidence}` }, `legacy-${m}`);
    }
    return fires;
  }
  const db = openTriggerRegistry(u.stateRoot);
  try {
    registerTrigger(db, t.decl, { now: at(0) });
    const deps: TriggerTickDeps = {
      now: () => u.now(), vars, probes: u.conditions,
      runGraph: async (_decl, input, runId) => { fires.push((u.now().getTime() - T0) / MIN); const r = node(input, runId); return { status: r.outcome === 'ok' ? 'done' : 'failed', runId }; },
      postCard: async () => 'card-none', scheduleAction: async () => {},
    };
    for (let m = 0; m <= end; m += 2) { u.set(m); await step(m); await tickTriggers(db, deps); }
  } finally { db.close(); }
  return fires;
}

/** The supervisor auditor's graph body (graphs/triggers/supervisor-auditor-agent.yaml) — its report walks the door contracts. */
function auditor(u: U) {
  const card = readGraphBody('supervisor-auditor-agent').card;
  const body = createFleetAuditBody({ stateRoot: u.stateRoot, card }, {
    members: () => [], reading: () => null, refire: () => ({ ok: false, line: 'sim' }), post: () => null, bus: () => 'posted', notify: () => true,
    outcomes: async (now) => { const c = await checkDoorOutcomes(u.io, u.contracts, now, u.ports); return `met ${c.met.length} · failed ${c.failed.length}`; },
  });
  const memory = fileAgentMemory(u.stateRoot, 'supervisor-auditor', card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {} };
  return async (m: number) => { await tickAgent(card, body, ports, at(m), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) }); };
}

/** Register one door wake (msg post «not confirmed» → kit/outcome-check expectDoorWake) at the current minute. */
const doorWake = (u: U, from: string, to: string, id: number) => {
  const r = expectOutcome(u.io, u.contracts, { action: 'wake', target: to, by: from, ref: `msg:${id}`, checker: u.contracts.doorChecker }, u.now());
  if (!('registered' in r)) throw new Error(`wake not registered: ${r.uncontracted}`);
};
/** Walk the doors once at the current minute: legacy = the kit · graph = the auditor's tick. */
const doorWalker = (ctx: SimWorldScenarioContext, u: U) => {
  const a = ctx.engine === 'graph' ? auditor(u) : null;
  return async (m: number) => { if (a) await a(m); else await checkDoorOutcomes(u.io, u.contracts, u.now(), u.ports); };
};

function contractDrift(c: OutcomeContracts): string | null {
  const w = c.contracts.find(x => x.actions.includes('wake'));
  // literal (rule 11): wake → seen within 5 · the auditor walks doors · redeliver shares the wake contract
  if (!w || w.withinMin !== 5 || !w.actions.includes('redeliver') || c.doorChecker !== 'auditor') return JSON.stringify({ wake: w, door: c.doorChecker });
  return null;
}

// ── ② OUTCOME-CUT-ABSENT ───────────────────────────────────────────────────────────────────────────────────────────
async function cutAbsent(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'cut');
  const stuck = ctx.seed % 2 === 1;                                     // odd seeds: 0.3.40 never leaves rehearsal (11-30 04:00)
  const startAt = 2 + 2 * Math.floor(ctx.random() * 4);                 // even seeds: the cut starts at +2..+8 (inside the 10 min)
  const base = { 'release.version': '0.3.40', 'release.cutAt': at(0).toISOString(), 'release.publishAt': at(120).toISOString() };
  // Exercise the actual no-state-file path, not merely a fabricated rehearsal state.
  if (stuck) setSchedule('0.3.40', { cutAt: at(0).toISOString() }, 'OP', u.stateRoot);
  const fires = await runTrigger(ctx, u, 'outcome-cut-run-absent', 40, m => {
    u.outside.facts = stuck ? absentCutScheduleFacts(u.stateRoot, u.now()) :
      { ...base, 'release.graph.state': m >= startAt ? 'cut' : 'rehearsal-passed' };
  });
  ctx.recorder.event('outcome:cut', { fires, sent: u.sent });
  if (!stuck) return fires.length || readIncidents(u.io).length ? fail('cut-started-no-incident', { fires, inc: incidentRows(u) }) : { ok: true };
  if (!same(fires, [10])) return fail('cut-fire-minute', fires);
  const inc = readIncidents(u.io);
  if (inc.length !== 1 || !inc[0]!.key.startsWith('absent:outcome-cut-run-absent@') || inc[0]!.owner !== 'RELEASE-ROCKET' || !inc[0]!.meta.detail?.includes('release.graph.version') || inc[0]!.meta.severity !== 'P0') return fail('cut-incident', incidentRows(u));
  if (!same(u.sent.map(s => `${s.m}:${s.kind}:${s.to}`), ['10:mail:RELEASE-ROCKET', '10:mail:OP'])) return fail('cut-mail', u.sent);
  return { ok: true };
}

// ── ④ OUTCOME-UNMEASURED ───────────────────────────────────────────────────────────────────────────────────────────
async function unmeasured(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'unmeasured');
  const drift = contractDrift(u.contracts); if (drift) return fail('contract-drift', drift);
  const id0 = 100 + Math.floor(ctx.random() * 900);
  const seenAt = 1 + Math.floor(ctx.random() * 4);                     // SEEN-SEAT opens the mail at 1–4
  u.unreadable.add(id0 + 2);                                            // GHOST-SEAT has no seat-state: its receipts are unreadable
  const walk = doorWalker(ctx, u);
  for (let m = 0; m <= 16; m++) {
    u.set(m);
    if (m === 0) { doorWake(u, 'OP', 'SEEN-SEAT', id0); doorWake(u, 'OP', 'SILENT-SEAT', id0 + 1); doorWake(u, 'OP', 'GHOST-SEAT', id0 + 2); }
    if (m === seenAt) u.see(id0);
    await walk(m);
  }
  const rbs = readReadbacks(u.stateRoot).map(r => `${r.target}:${r.state}:${r.attempt}${r.unmeasured ? ':unmeasured' : ''}`).sort();
  ctx.recorder.event('outcome:unmeasured', { rbs, sent: u.sent });
  if (!same(rbs, ['GHOST-SEAT:failed:1:unmeasured', 'SEEN-SEAT:met:0', 'SILENT-SEAT:failed:1'])) return fail('readbacks', rbs);
  const want = [`readback:wake:SILENT-SEAT:msg:${id0 + 1}:OP:P1`, `unmeasured:wake:GHOST-SEAT:msg:${id0 + 2}:OP:P1`].sort();
  if (!same(incidentRows(u), want)) return fail('incidents', incidentRows(u));
  const mailed = u.sent.map(s => `${s.m}:${s.kind}:${s.to}:${s.key}`).sort();
  const expectedMail = [
    `10:mail:OP:readback:wake:SILENT-SEAT:msg:${id0 + 1}`,
    `10:mail:OP:unmeasured:wake:GHOST-SEAT:msg:${id0 + 2}`,
  ].sort();
  if (!same(mailed, expectedMail)) return fail('incident-mail-minute', { expected: expectedMail, observed: mailed });
  const st = outcomeStats(u.stateRoot, u.contracts, u.now());
  if (st.met !== 1 || st.failed !== 1 || st.unmeasured !== 1 || st.pending !== 0) return fail('stats', st);
  return { ok: true };
}

// ── ⑤ OUTCOME-WAKE-SEEN ────────────────────────────────────────────────────────────────────────────────────────────
async function wakeSeen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'wake-seen');
  const drift = contractDrift(u.contracts); if (drift) return fail('contract-drift', drift);
  const ADDR = 'SILENCE-WATCH';                                         // literal: graphs/triggers/silence-watch-agent.yaml body.address
  const id0 = 10 + Math.floor(ctx.random() * 90);
  const seenAt = 1 + Math.floor(ctx.random() * 4);
  const plan = [{ m: 0, action: 'redeliver', target: 'HAND-A', id: id0 }, { m: 0, action: 'redeliver', target: 'HAND-B', id: id0 + 1 }, { m: 0, action: 'close-notice', target: 'NOTE-1', id: 0 }];
  if (ctx.engine === 'legacy') {
    for (let m = 0; m <= 16; m++) {
      u.set(m);
      for (const p of plan.filter(x => x.m === m)) expectOutcome(u.io, u.contracts, { action: p.action, target: p.target, by: ADDR, ...(p.id ? { ref: `msg:${p.id}` } : {}) }, u.now());
      if (m === seenAt) u.see(id0);
      await checkAgentOutcomes(u.io, ADDR, u.now(), u.ports, () => null);
      tick(u.io, u.now(), { only: i => i.meta.detectors.includes(ADDR) });
    }
  } else {
    const card = readGraphBody('silence-watch-agent').card;
    if (card.address !== ADDR) return fail('address-drift', card.address);
    const memory = fileAgentMemory(u.stateRoot, 'silence-watch', card.supervisor); memory.setLevel('live', card.supervisor, 'sim: live');
    let minute = 0;
    const run = (target: string): ActionResult => { const p = plan.find(x => x.target === target)!; return { ok: true, line: `sim ${p.action} ${target}`, ...(p.id ? { ref: `msg:${p.id}` } : {}) }; };
    const body: AgentBody = {   // production redeliver returns ref msg:<id> and NO readback — the runtime adds the contract
      observe: () => ({ kpi: 0, subjects: [], facts: [] }),
      plan: () => plan.filter(p => p.m === minute).map(p => ({ action: p.action, target: p.target, why: 'sim' })),
      actions: { redeliver: { describe: 'sim doorbell', run }, 'close-notice': { describe: 'sim close', run } },
    };
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, llm: null, incidents: u.io, outcomes: u.ports };
    for (let m = 0; m <= 16; m++) {
      minute = m; u.set(m);
      if (m === seenAt) u.see(id0);
      await tickAgent(card, body, ports, at(m), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
  }
  const rbs = readReadbacks(u.stateRoot).map(r => `${r.action}:${r.target}:${r.state}`).sort();
  ctx.recorder.event('outcome:wake-seen', { rbs, sent: u.sent });
  if (!same(rbs, ['redeliver:HAND-A:met', 'redeliver:HAND-B:failed'])) return fail('readbacks', rbs);
  if (!same(incidentRows(u), [`readback:redeliver:HAND-B:msg:${id0 + 1}:SILENCE-WATCH:P1`])) return fail('incidents', incidentRows(u));
  if (!same(u.sent.map(s => `${s.m}:${s.kind}:${s.to}`), ['10:mail:SILENCE-WATCH'])) return fail('incident-mail', u.sent);
  const st = outcomeStats(u.stateRoot, u.contracts, u.now());
  if (!same(st.uncontracted, [{ action: 'close-notice', n: 1 }])) return fail('uncontracted', st.uncontracted);
  return { ok: true };
}

// ── ⑥ OUTCOME-KPI-UNACTED ──────────────────────────────────────────────────────────────────────────────────────────
async function kpiUnacted(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'kpi');
  const silent = ctx.seed % 2 === 1;                                    // odd seeds: ready/idle 19, the pool never acts (11-30 ⑥)
  const breachAt = 2 + 2 * Math.floor(ctx.random() * 4);                // the breach starts at +2..+8
  const snap = join(u.stateRoot, 'loop-agents', 'guardian', 'hand-pool.json');
  const write = (ready: number, actedAt: number) => { u.json.set(snap, { at: at(0).toISOString(), kpi: { readyPerIdleHand: ready }, lastActedAt: at(actedAt).toISOString() }); };
  let acted = 0;
  const fires = await runTrigger(ctx, u, 'outcome-kpi-breach-unacted', 40, m => {
    if (!silent && m === 12) acted = 12;                                // the pool scales at +12 …
    const ready = m < breachAt ? 1 : !silent && m >= 20 ? 1 : 19;       // … and the KPI recovers at +20
    write(ready, acted);
  });
  ctx.recorder.event('outcome:kpi', { fires, sent: u.sent });
  if (!silent) return fires.length ? fail('acted-no-incident', fires) : { ok: true };
  if (!same(fires, [16])) return fail('kpi-fire-minute', fires);       // last act at 0 · window 15 → the first 2-min tick ≥ 15
  const inc = readIncidents(u.io);
  if (inc.length !== 1 || !inc[0]!.key.startsWith('absent:outcome-kpi-breach-unacted@') || inc[0]!.owner !== 'OP' || inc[0]!.meta.severity !== 'P1') return fail('kpi-incident', incidentRows(u));
  return { ok: true };
}

// ── ⑦ OUTCOME-MAIL-UNSEEN ──────────────────────────────────────────────────────────────────────────────────────────
async function mailUnseen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'mail');
  const starving = ctx.seed % 2 === 1;                                  // odd seeds: OP talks but never opens its queue (11-30 ⑦)
  const unreadFrom = 2 + 2 * Math.floor(ctx.random() * 3);              // P0 mail waits from +2..+6
  const fires = await runTrigger(ctx, u, 'outcome-mail-unseen-absent', 50, m => {
    u.outside.unread = m >= unreadFrom ? 13 : 0;
    if (m === 0 || (starving ? m === 20 : m % 10 === 0)) u.outside.lastSeen = at(m).getTime();
  });
  ctx.recorder.event('outcome:mail', { fires, sent: u.sent });
  if (!starving) return fires.length ? fail('reading-no-incident', fires) : { ok: true };
  if (!same(fires, [16, 36])) return fail('mail-fire-minutes', fires); // seen 0 → +15 → 16 · seen again 20 → +15 → 36
  const rows = readIncidents(u.io);
  if (rows.length !== 2 || rows.some(i => i.owner !== 'OP' || i.meta.severity !== 'P0')) return fail('mail-incidents', incidentRows(u));
  if (!same(u.sent.filter(s => s.kind === 'mail').slice(0, 2).map(s => `${s.m}:${s.to}`), ['16:OP', '36:OP'])) return fail('mail-owner', u.sent);
  return { ok: true };
}

// ── ⑭ OUTCOME-WAKE-REPEAT ──────────────────────────────────────────────────────────────────────────────────────────
async function wakeRepeat(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'repeat');
  const drift = contractDrift(u.contracts); if (drift) return fail('contract-drift', drift);
  if (u.policy.readback.repeatToCoordinator !== 2) return fail('policy-drift', u.policy.readback);
  const seat = ['TC-H-AX-1', 'UX-H-BX-2', 'MK-H-DX-3'][ctx.seed % 3]!;
  const id0 = 500 + Math.floor(ctx.random() * 400);
  const walk = doorWalker(ctx, u);
  // 00: one wake that IS seen (OTHER-SEAT at +1) · 00/10/20: three wakes to `seat` that are never seen (els «not confirmed»)
  const fires = await runTrigger(ctx, u, 'outcome-wake-unconfirmed', 40, async m => {
    for (const mm of [m - 1, m]) {                                      // the registry ticks every 2 min; the doors move every minute
      if (mm < 0 || (mm === m - 1 && m === 0)) continue;
      u.set(mm);
      if (mm === 0) doorWake(u, 'DSP', 'OTHER-SEAT', id0 + 9);
      if (mm === 1) u.see(id0 + 9);
      if (mm === 0 || mm === 10 || mm === 20) doorWake(u, 'DSP', seat, id0 + mm / 10);
      await walk(mm);
    }
    u.set(m);
  });
  ctx.recorder.event('outcome:repeat', { fires, sent: u.sent });
  const want = [
    `readback:wake:${seat}:msg:${id0}:DSP:P1`,                  // 1st failure → the waker
    `readback:wake:${seat}:msg:${id0 + 1}:OP:P1`,                        // 2nd → the waker's coordinator (OP) — «2회 = 상위»
    `readback:wake:${seat}:msg:${id0 + 2}:OP:P1`,
  ];
  const rows = incidentRows(u);
  const absent = rows.filter(r => r.startsWith('absent:outcome-wake-unconfirmed@'));
  if (!same(rows.filter(r => !r.startsWith('absent:')), want)) return fail('repeat-owners', rows);
  if (absent.length !== 1 || !absent[0]!.endsWith(':OP:P0')) return fail('path-incident', rows);
  // the wake path: ≥ 3 failed (the 3rd at +30) and no wake met in 30 min (the last met was issued at 00) → +30
  if (!same(fires, [30])) return fail('path-fire-minute', fires);
  if (!same(u.sent.filter(s => s.kind === 'mail').map(s => `${s.m}:${s.to}`), ['10:DSP', '20:OP', '30:OP', '30:OP'])) return fail('mail-order', u.sent);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'OUTCOME-CUT-ABSENT', title: '② cutAt + 10 min and the release never left rehearsal → one P0 incident to RELEASE-ROCKET at +10 · a cut that starts inside 10 min → none', run: cutAbsent },
  { id: 'OUTCOME-UNMEASURED', title: '④ door wakes: seen → met · unseen → incident at 10 to the sender · unreadable receipts → its own «미측정» incident, never fine', run: unmeasured },
  { id: 'OUTCOME-WAKE-SEEN', title: '⑤ the doorbell (no body readback) gets the wake-seen contract from the runtime · unseen → incident to SILENCE-WATCH at 10 · uncontracted act counted', run: wakeSeen },
  { id: 'OUTCOME-KPI-UNACTED', title: '⑥ ready/idle 19 and no hand-pool act for 15 min → one incident to OP · a pool that acts and recovers → none', run: kpiUnacted },
  { id: 'OUTCOME-MAIL-UNSEEN', title: '⑦ OP sees nothing for 15 min while 13 mails wait → incident assigned to OP at 16 · seen again then silent → a 2nd at 36 · reading OP → none', run: mailUnseen },
  { id: 'OUTCOME-WAKE-REPEAT', title: '⑭ three unconfirmed wakes to one seat: waker → coordinator OP → OP («2회 = 상위») ⊕ the wake path broken → one incident assigned to OP at 30', run: wakeRepeat },
];
