// HAND-IDLE-REFLEX-ASSIGN · the hand-pool graph's reflex clock. Observe demand before acting.
// Keep DSP's actual eligibility, planning and assignment, without running its brain or advancing its tick.
import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { fedStatePath } from '../../fed-state/ledger.js';
import { triggerRegistryPath } from '../../loops/trigger-ledger-read.js';
import { holdOverTarget, readHolds } from '../../hold-ledger/hold-ledger.js';
import { runAction } from '../../loop-agent/runtime.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { ASKING_TAIL_BYTES, createBody, liveDeps, parseTarget, type DspDeps } from '../../loop-agent/bodies/hand-steward.js';
import { liveCellLeases } from '../cell-busy/leases-live.js';
import { raise, readback, resolve, type IncidentIo } from '../incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../incident/live.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { livePullPolicy, missingRequires } from '../work-pull/index.js';

const minute = 60_000;
function policy() {
  const p = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/idle-hand-reflex.yaml'), 'utf8'));
  const clamp = (value: number, max: number) => {
    if (!Number.isFinite(value)) throw new Error('Missing idle-hand policy value');
    return Math.max(1, Math.min(Math.floor(value), max));
  };
  return { window: clamp(p.window_min, 1440), max: clamp(p.max_assignments, 100), silence: clamp(p.dsp_silence_min, 1440) };
}

function cause(root: string, home: string, since: string, at: string) {
  try {
    const db = new Database(triggerRegistryPath(root), { readonly: true });
    try {
      const row = db.query<{ error: string }, [string, string]>(`SELECT error FROM graph_trigger_fires
        WHERE graph_id='dsp-agent' AND updated_at BETWEEN ? AND ? AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 1`).get(since, at);
      if (row && /run_concurrency|tick_spawn|cap reached/i.test(row.error)) return 'cap';
      if (row && /budget/i.test(row.error)) return 'budget';
      if (row && /brain/i.test(row.error)) return 'brain';
    } finally { db.close(); }
  } catch { /* no trigger evidence */ }
  try {
    const brain = readTailRows(join(home, 'elan-brain.jsonl'), ASKING_TAIL_BYTES).at(-1);
    if (brain?.blocked && String(brain.at) >= since && String(brain.at) <= at) return 'brain';
  } catch { /* no brain report */ }
  try {
    const threads = JSON.parse(readFileSync(join(home, 'threads.json'), 'utf8'));
    if (threads.budget?.deferred > 0 && threads.at <= at && threads.at >= since) return 'budget';
  } catch { /* no budget report */ }
  return 'unknown';
}

export interface ReflexWorld {
  root: string; now: Date; deps: DspDeps; incidents: IncidentIo | null;
  leases?: () => ReadonlyMap<string, { seat: string }>;
}
function liveWorld(): ReflexWorld {
  const root = elanousStateRoot();
  return { root, now: new Date(), deps: liveDeps(root), incidents: liveIncidentIo(root, msgStoreMail('DSP')) };
}

export async function idleHandReflex({ root, now, deps, incidents, leases = () => liveCellLeases(root) }: ReflexWorld = liveWorld()) {
  const p = policy(), at = now.toISOString(), cutoff = +now - p.window * minute;
  const card = loadCard('dsp'), memory = fileAgentMemory(root, card.id, card.supervisor);
  const home = memory.root, file = join(home, 'idle-hands.json');
  mkdirSync(home, { recursive: true });
  const read = (path: string) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
  const previous = read(file);
  const lastTick = read(join(home, 'last-tick.json'))?.at;
  // Persist the first observation even if no work ledger or census exists yet.
  if (!previous && !lastTick) writeFileSync(file, JSON.stringify({ since: at }));
  const temp = file + '.' + process.pid + '.tmp';
  const since = Number.isFinite(Date.parse(lastTick)) ? lastTick : previous?.since ?? at;
  const dsp = { lastTick: lastTick ?? null, since, cause: cause(root, home, since, at) };
  const report = (key: string, owner: string, breach: boolean, detail: string) => {
    if (!incidents) return;
    const by = 'hand-pool';
    if (breach) raise(incidents, { key, owner, coordinator: owner === 'DSP' ? 'TC' : 'OP', by, severity: 'P0', detail }, now);
    else if (previous?.[key]) resolve(incidents, key, { by, why: 'Recovered on hand-pool tick' }, now);
  };
  const silent = +now - Date.parse(since) >= p.silence * minute;
  report('dsp-silent', 'TC', silent, `No completed DSP tick since ${since}. Cause: ${dsp.cause}. Reflex assignment remains active.`);
  const snapshot = (idle: number) => {
    report('idle_hands', 'DSP', idle > 0, `${idle} hands waiting at least ${p.window} minutes with ready work.`);
    const reading = { at, ...dsp, 'dsp-silent': silent, idle_hands: idle };
    writeFileSync(temp, JSON.stringify(reading));
    renameSync(temp, file);
    return reading;
  };
  const state = memory.readState();
  // Repeated empty pulls keep the original wait. A claim, release or answer ends it.
  const asked = new Map<string, number>();
  const rows = readTailRows(fedStatePath(root), ASKING_TAIL_BYTES)
    .filter(r => r.type === 'work' && typeof r.seat === 'string' && Date.parse(String(r.ts)) <= +now)
    .sort((a, b) => Date.parse(String(a.ts)) - Date.parse(String(b.ts)));
  const answered = new Map<string, number>();
  // Only a successful action answers a request. state.acted includes failures too.
  const cases = join(home, 'cases.jsonl');
  for (const event of existsSync(cases) ? readTailRows(cases, ASKING_TAIL_BYTES) : []) {
    const hand = event.kind === 'act' && /^(?:assign|claim-for):.*@(.+)$/u.exec(String(event.subject))?.[1];
    if (hand) answered.set(hand, Math.max(answered.get(hand) ?? 0, Date.parse(String(event.at))));
  }
  for (const r of rows) {
    const seat = String(r.seat).toUpperCase(), time = Date.parse(String(r.ts));
    if (r.state !== 'empty' || time <= (answered.get(seat) ?? 0)) asked.delete(seat);
    else if (!asked.has(seat)) asked.set(seat, time);
  }
  if (![...asked.values()].some(t => t <= cutoff)) return { ...snapshot(0), assignments: [] };
  const hands = await deps.readHands(now), board = deps.readCells(), hints = deps.readHints(now);
  if (!hands || !board || !hints) throw new Error('Hand, board or hint facts unavailable');
  const busy = leases(), held = new Set([...busy.values()].map(l => l.seat.toUpperCase()));
  const candidates = hands.filter(h => h.state !== 'idle' || h.cell || (
    !h.unobserved && !held.has(h.seat.toUpperCase()) && (h.since ?? Infinity) <= cutoff &&
    (asked.get(h.seat.toUpperCase()) ?? Infinity) <= cutoff));
  const cells = board.cells.filter(c => c.status !== 'yellow' || !busy.has(c.id))
    .sort((a, b) => Number(!!b.isMust) - Number(!!a.isMust) ||
      (a.pullRank ?? a.rank ?? Infinity) - (b.pullRank ?? b.rank ?? Infinity) || a.id.localeCompare(b.id))
    .map((c, rank) => ({ ...c, rank }));
  const pull = livePullPolicy();
  if (pull.error) throw new Error(pull.error);
  const body = createBody({ stateRoot: root, card }, {
    ...deps, decide: undefined, readAskingSeats: undefined, readCensus: undefined, readStuck: undefined,
    readStalledHands: undefined, recordDemand: undefined, readHandHealth: undefined,
    readHands: () => candidates, readCells: () => ({ version: board.version, cells }), readHints: () => hints,
    seatFit(seat, cell) {
      const h = candidates.find(x => x.seat === seat);
      const tags = [h?.runtime, h?.model, h?.brainFamily].filter((x): x is string => !!x);
      const missing = missingRequires(cell, tags, pull.policy.ownership);
      if (missing.length) return { ok: false, reason: missing.join(', ') };
      return deps.seatFit?.(seat, cell) ?? { ok: true, rule: 'general', area: false };
    },
    hint(cell, seat, by, time) {
      const fresh = deps.readHints(time), current = leases();
      if (!fresh || fresh[cell] || Object.values(fresh).some(h => h.seat.toUpperCase() === seat)
        || current.has(cell) || [...current.values()].some(l => l.seat.toUpperCase() === seat)) throw new Error('Already assigned');
      deps.hint(cell, seat, by, time);
    },
  });
  return withPolicies(card.policies, async () => {
    const ctx = { now, card, state, recall: null, level: 'L1' as const };
    const obs = await body.observe(ctx);
    const plan = body.plan(obs, ctx).filter(a => a.action === 'assign');
    const idle = plan.length ? obs.subjects.filter(s => s.kind === 'idle-hand').length : 0;
    const reading = snapshot(idle);
    const assignments = [];
    const ports = { memory, post: deps.post, beat() {}, llm: null,
      holdOn: (target: string, time: Date) => holdOverTarget(readHolds(root, time), target, time)?.id ?? null };
    for (const action of plan.slice(0, p.max)) {
      const pair = parseTarget(action.target)!;
      const result = await runAction(card, body, ports, ctx, obs, action, 'reflex-fallback');
      const ok = result.status === 'acted';
      appendFileSync(join(home, 'idle-hands.jsonl'), JSON.stringify({ at, reason: 'reflex-fallback', dsp, version: board.version, ...pair, ok, line: result.line }) + '\n');
      if (ok) assignments.push(pair);
      if (result.readback && incidents) readback(incidents, { ...result.readback, by: card.address,
        target: result.readback.target ?? action.target, act: action.action, actTarget: action.target }, now);
    }
    return { ...reading, assignments };
  });
}
