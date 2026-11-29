// SIM-WORLD memory · SEAT-RETRO live (CEO 11-29 21:0x «no shadow mode — pass the sim world, then straight live»).
// The REAL nightly-condense `seat-retro` node body (runSeatRetroStage) with NO mode input over a run root and a seat-state that
// both live inside the universe (deps.seatStateRoot — the prod seat-state is never resolved); only the outside is faked: the
// collect/record outputs the earlier nodes would hand over, the retro-daily day file, and (in one scene) the write lock.
//   SEAT-RETRO-LIVE-DEFAULT   two placeholder seats with ROLE.md and a day of facts → day file mode live + briefing · each RETRO.md
//                             gets exactly one marked section · MEMORY.md one candidate block · ROLE.proposal-<day>.md exists ·
//                             ROLE.md byte-identical · the same day again = unchanged, byte-identical, still one block per seat
//   SEAT-RETRO-LOCK-OR-EMPTY  the write lock is unavailable → no seat file changes, ok with skipped lock-unavailable · a seat-state
//                             with no ROLE.md seats → ok with skipped no-seats-with-role, nothing written under it
// Literal expectations (OPS-RULES 11) · LLM 0 · no network · no mail · ctx.random only (never Math.random).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoordEvent } from '../../../context-bus/coord-events.js';
import type { MemoryItem } from '../../../context-bus/long-term-memory.js';
import { runSeatRetroStage, SEAT_RETRO_GRAPH_ID, SEAT_RETRO_NODE_ID, seatRetroMorningCard } from '../../../context-bus/seat-retro.js';
import { debug } from '../../../debug/log.js';
import { retroDayFile } from '../../../retro/daily.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const count = (text: string, needle: string) => text.split(needle).length - 1;

// ── the world: one KST local day, two placeholder seats, one folder that is not a retro seat ──
const DAY = '2026-11-28';
const DAY_START = '2026-11-27T15:00:00.000Z'; const NEXT_DAY_START = '2026-11-28T15:00:00.000Z'; // the KST day 11-28 as UTC instants
const WINDOW = { since: DAY_START, until: NEXT_DAY_START, timeZone: 'Asia/Seoul' };
const NOW = new Date('2026-11-29T03:30:00.000Z');
const SEATS = ['SEAT-A', 'SEAT-B'] as const;
const roleText = (seat: string) => `# ${seat} role card\n## 1. Mission\nhand-written mission\n`;
const retroHead = (seat: string) => `# ${seat} self retro (newest first)\n\n## 11-28 21:xx (hand retro)\n- done: a hand-written line\n`;
const MEMORY_HEAD = '- a hand-written memory line · with its reason\n';

interface World { readonly root: string; readonly seatRoot: string; readonly facts: Record<string, number> }

/** Each seat: ROLE.md · RETRO.md · MEMORY.md. `NOROLE` has no ROLE.md and is not a seat. Facts per seat: 1–3 events (ctx.random). */
function seatWorld(ctx: SimWorldScenarioContext, root: string, seatRoot: string): World {
  const facts: Record<string, number> = {};
  for (const seat of SEATS) {
    mkdirSync(join(seatRoot, seat), { recursive: true });
    writeFileSync(join(seatRoot, seat, 'ROLE.md'), roleText(seat));
    writeFileSync(join(seatRoot, seat, 'RETRO.md'), retroHead(seat));
    writeFileSync(join(seatRoot, seat, 'MEMORY.md'), MEMORY_HEAD);
    facts[seat] = 1 + Math.floor(ctx.random() * 3); // not-policy: fixture fact count 1–3
  }
  mkdirSync(join(seatRoot, 'NOROLE'), { recursive: true });
  // retro-daily (22:40) action drafts the earlier graph leaves: one per seat → one ROLE.proposal per seat
  mkdirSync(join(root, 'retro', 'daily'), { recursive: true });
  writeFileSync(retroDayFile(root, DAY), JSON.stringify({ day: DAY, actions: SEATS.map(seat => ({
    id: `RETRO-SIM-${seat}`, theme: 'silent-failure', owner: seat, title: `${seat} repair one level up`,
    verdictLine: 'zero silent failures', falsifier: 'a silent failure', evidence: [`F-${seat}`], status: 'draft' })) }));
  return { root, seatRoot, facts };
}

const event = (seat: string, n: number): CoordEvent => ({
  id: `ev-${seat}-${n}`, at: `${DAY}T0${n}:00:00.000Z`, text: 'raw', summary: `${seat} fact ${n}`, kind: 'report',
  refs: { seat, recipients: [], all: false, kind: 'report', slot: null, deadline: null, url: `https://example.test/${seat}/${n}` },
});
const memoryItem = (seat: string): MemoryItem => ({
  project: 'alpha', seat, topic: 'release', summary: `${seat} release ready`, source: `https://example.test/mem/${seat}`,
  updatedAt: `${DAY}T05:00:00.000Z`, status: 'active',
});

/** The graph context the runner hands the node: collect + record outputs · input carries NO mode. */
function nodeCtx(w: World) {
  const events = SEATS.flatMap(seat => Array.from({ length: w.facts[seat]! }, (_, i) => event(seat, i + 1))); // not-policy: events are numbered from 1
  return { graphId: SEAT_RETRO_GRAPH_ID, nodeId: SEAT_RETRO_NODE_ID, input: {}, // the node checks its own graph/node id
    outputs: { collect: { day: DAY, window: WINDOW, events, decisions: [] }, record: { memoryItems: SEATS.map(memoryItem) } } };
}

/** Every file under `dir` with its bytes (relative path · sorted) — the before/after picture of a tree. */
function tree(dir: string, prefix = ''): Array<[string, string]> {
  if (!existsSync(dir)) return [];
  const out: Array<[string, string]> = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...tree(join(dir, d.name), rel)); else out.push([rel, readFileSync(join(dir, d.name), 'utf8')]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

type SkipLine = { event: string; reason?: unknown; level?: string };
/** Capture the node's context.seat-retro lines (kept inside the scene — not forwarded to the host log store); other lines pass on. */
async function traced<T>(fn: () => Promise<T>): Promise<{ value: T; lines: SkipLine[] }> {
  const lines: SkipLine[] = [];
  const original = debug.log.bind(debug);
  (debug as { log: typeof debug.log }).log = ((category: string, name: string, data?: Record<string, unknown>, ...rest: unknown[]) => {
    if (category === 'context.seat-retro') { lines.push({ event: name, reason: data?.reason, level: (rest[0] as { level?: string } | undefined)?.level }); return; } // not-policy: debug.log's 4th argument (opts)
    return (original as (...a: unknown[]) => unknown)(category, name, data, ...rest);
  }) as typeof debug.log;
  try { return { value: await fn(), lines }; } finally { (debug as { log: typeof debug.log }).log = original; }
}

/** Stamp the universe as the state root for the run (restored on every path). */
async function inUniverse(ctx: SimWorldScenarioContext, run: () => Promise<SimWorldScenarioOutcome>): Promise<SimWorldScenarioOutcome> {
  const saved = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
  try { return await run(); } finally {
    if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved;
  }
}

type SeatRow = { seat: string; retro: string; memory: string; proposal: string; error?: string };
const statuses = (out: Record<string, unknown>) => (out.seats as SeatRow[]).map(s => `${s.seat}:${s.retro}/${s.memory}/${s.proposal}`);

async function liveDefault(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return inUniverse(ctx, async () => {
    const w = seatWorld(ctx, join(ctx.universeRoot, 'state'), join(ctx.universeRoot, 'seat-state'));
    const first = await traced(() => runSeatRetroStage(nodeCtx(w), w.root, false, { seatStateRoot: w.seatRoot, now: NOW }));
    const out = first.value;
    ctx.recorder.event('seat-retro:live-default', { facts: w.facts, mode: out.mode, skipped: out.skipped ?? null, seats: statuses(out) });
    if (out.outcome !== 'ok' || out.mode !== 'live' || out.skipped !== undefined) return fail('not-live', { outcome: out.outcome, mode: out.mode, skipped: out.skipped });
    if (!eq(out.failedSeats, [])) return fail('failed-seats', out.failedSeats);
    if (!eq(statuses(out), ['SEAT-A:written/written/written', 'SEAT-B:written/written/written'])) return fail('seat-status', statuses(out));
    const dayFile = join(w.root, 'context-memory', 'seat-retro-2026-11-28.json');
    if (!existsSync(dayFile)) return fail('day-file-missing', dayFile);
    const day = JSON.parse(readFileSync(dayFile, 'utf8')) as Record<string, unknown>;
    if (day.mode !== 'live' || day.briefing !== true) return fail('day-file', { mode: day.mode, briefing: day.briefing });
    for (const seat of SEATS) {
      const dir = join(w.seatRoot, seat);
      const retro = readFileSync(join(dir, 'RETRO.md'), 'utf8');
      const want = [
        '<!-- seat-retro:2026-11-28 -->',
        '## 2026-11-28 밤 정리 (nightly-condense seat-retro · 자동)',
        `- 사실: 이벤트 ${w.facts[seat]} · 결정 0 · 기억 1 · 회고 조치 1 (창 2026-11-27T15:00:00.000Z ~ 2026-11-28T15:00:00.000Z)`,
      ].join('\n');
      if (!retro.startsWith(`# ${seat} self retro (newest first)\n\n${want}\n`)) return fail('retro-section', { seat, retro });
      if (!retro.includes('- 역할 제안: ROLE.proposal-2026-11-28.md (사람 승인 전 ROLE.md 미반영)\n<!-- /seat-retro:2026-11-28 -->\n')) return fail('retro-tail', { seat, retro });
      if (count(retro, '<!-- seat-retro:2026-11-28 -->') !== 1 || count(retro, '<!-- /seat-retro:2026-11-28 -->') !== 1) return fail('retro-markers', { seat, retro }); // not-policy: exactly one block
      if (!retro.includes('- done: a hand-written line\n')) return fail('hand-line-lost', { seat, retro });
      const memory = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
      if (!memory.startsWith(MEMORY_HEAD) || count(memory, '<!-- seat-retro-candidates:2026-11-28 -->') !== 1) return fail('memory-block', { seat, memory }); // not-policy: exactly one block
      if (!memory.includes(`- [후보] alpha/release: ${seat} release ready · 근거 https://example.test/mem/${seat}`)) return fail('memory-candidate', { seat, memory });
      const proposalFile = join(dir, 'ROLE.proposal-2026-11-28.md');
      if (!existsSync(proposalFile)) return fail('proposal-missing', { seat });
      if (!readFileSync(proposalFile, 'utf8').startsWith(`# ROLE.md 제안 — ${seat} · 2026-11-28\n`)) return fail('proposal-head', { seat });
      if (readFileSync(join(dir, 'ROLE.md'), 'utf8') !== roleText(seat)) return fail('role-edited', { seat });
    }
    if (existsSync(join(w.seatRoot, '.seat-retro.lock'))) return fail('lock-left', 'the write lock file stayed behind');
    if (tree(join(w.seatRoot, 'NOROLE')).length !== 0) return fail('norole-written', tree(join(w.seatRoot, 'NOROLE')));
    const card = seatRetroMorningCard(w.root, DAY);
    if (!card || card.title !== '어젯밤 이은 것' || card.lines.length !== 2) return fail('morning-card', card); // not-policy: both seats carry facts
    for (const line of card.lines) if (line.evidence[0] !== `file://${join(w.seatRoot, line.seat, 'RETRO.md')}`) return fail('card-evidence', line);
    // the same night again (graph retry): unchanged, byte-identical, still one block per seat
    const after = tree(w.seatRoot);
    const again = (await traced(() => runSeatRetroStage(nodeCtx(w), w.root, false, { seatStateRoot: w.seatRoot, now: NOW }))).value;
    if (!eq(statuses(again), ['SEAT-A:unchanged/unchanged/unchanged', 'SEAT-B:unchanged/unchanged/unchanged'])) return fail('rerun-status', statuses(again));
    if (!eq(tree(w.seatRoot), after)) return fail('rerun-not-idempotent', { before: after.map(f => f[0]), after: tree(w.seatRoot).map(f => f[0]) });
    return { ok: true };
  });
}

async function lockOrEmpty(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return inUniverse(ctx, async () => {
    // ① the lock is held elsewhere: no seat file changes · ok · skipped lock-unavailable · every seat reports the error
    const w = seatWorld(ctx, join(ctx.universeRoot, 'state'), join(ctx.universeRoot, 'seat-state'));
    const before = tree(w.seatRoot);
    const locked = await traced(() => runSeatRetroStage(nodeCtx(w), w.root, false, {
      seatStateRoot: w.seatRoot, now: NOW, acquireLock: async () => { throw new Error('lock held by another nightly run (sim)'); } }));
    const out = locked.value;
    ctx.recorder.event('seat-retro:lock', { skipped: out.skipped ?? null, failed: out.failedSeats, lines: locked.lines });
    if (out.outcome !== 'ok' || out.skipped !== 'lock-unavailable') return fail('lock-skip', { outcome: out.outcome, skipped: out.skipped });
    if (out.lockError !== 'lock held by another nightly run (sim)') return fail('lock-error', out.lockError);
    if (!eq(out.failedSeats, ['SEAT-A', 'SEAT-B'])) return fail('lock-failed-seats', out.failedSeats);
    const errors = (out.seats as SeatRow[]).map(s => `${s.seat}:${s.retro}:${s.error}`);
    if (!eq(errors, ['SEAT-A:error:seat-retro write lock unavailable: lock held by another nightly run (sim)',
      'SEAT-B:error:seat-retro write lock unavailable: lock held by another nightly run (sim)'])) return fail('lock-seat-errors', errors);
    if (!eq(tree(w.seatRoot), before)) return fail('lock-wrote-seat-files', { before: before.map(f => f[0]), after: tree(w.seatRoot).map(f => f[0]) });
    if (!locked.lines.some(l => eq(l, { event: 'skip', reason: 'lock-unavailable', level: 'error' }))) return fail('lock-not-loud', locked.lines);
    if (!eq(seatRetroMorningCard(w.root, DAY)?.lines ?? null, [])) return fail('lock-card', seatRetroMorningCard(w.root, DAY));

    // ② a seat-state with no ROLE.md seat (a folder without ROLE.md · a lower-case folder with one): ok · skipped · nothing written
    const emptyRoot = join(ctx.universeRoot, 'state-empty');
    const emptySeats = join(ctx.universeRoot, 'seat-state-empty');
    mkdirSync(join(emptySeats, 'NOROLE'), { recursive: true });
    mkdirSync(join(emptySeats, 'lowercase'), { recursive: true });
    writeFileSync(join(emptySeats, 'lowercase', 'ROLE.md'), roleText('lowercase'));
    const emptyBefore = tree(emptySeats);
    const none = await traced(() => runSeatRetroStage(nodeCtx(w), emptyRoot, false, { seatStateRoot: emptySeats, now: NOW }));
    ctx.recorder.event('seat-retro:empty', { skipped: none.value.skipped ?? null, lines: none.lines });
    if (none.value.outcome !== 'ok' || none.value.skipped !== 'no-seats-with-role' || !eq(none.value.seats, [])) return fail('empty-skip', none.value);
    if (!eq(tree(emptySeats), emptyBefore)) return fail('empty-wrote-seat-files', tree(emptySeats).map(f => f[0]));
    if (!none.lines.some(l => eq(l, { event: 'skip', reason: 'no-seats-with-role', level: 'error' }))) return fail('empty-not-loud', none.lines);
    if (existsSync(join(emptySeats, '.seat-retro.lock'))) return fail('empty-took-lock', 'no seat → no lock');
    return { ok: true };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SEAT-RETRO-LIVE-DEFAULT', title: 'nightly seat-retro with no mode input writes live: one marked RETRO section per seat · memory candidates · ROLE.proposal · ROLE.md untouched · same-day rerun idempotent', run: liveDefault },
  { id: 'SEAT-RETRO-LOCK-OR-EMPTY', title: 'write lock unavailable → no seat file changes, ok with skipped lock-unavailable · no ROLE.md seats → ok with skipped no-seats-with-role, nothing written', run: lockOrEmpty },
];
