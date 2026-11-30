// SIM-WORLD supervisors · SEAT-IDENTITY-WITHOUT-SEAT-STATE (대표 11-30 05:4x «seat-state 폴더 없이도 동작하게 구조를 바꿔라» ·
// 05:2x five hand tabs opened in seats/<SEAT> with no ~/elanous-hq/seat-state/<SEAT>: no manifest seat · no mail watch ·
// 31–53 mails unread · 12 h without a turn · update-all skipped them · the steward's wake mails counted «sent»).
// The REAL identity door (src/seat/seat-identity.ts) · the REAL boot mail snapshot / plan runtime / watcher read on a real
// msg ledger in the universe · the REAL update-all ⊕ seat-control doors · the REAL hand-steward body on the REAL kit/incident
// readback ledger with the SHIPPED policy. Only the outside is faked: the clock, the els pane list, the TUI's turn-boundary
// answer, the hand pool and the board.
//   SEAT-NO-FOLDER-BOOT          a hand tab in seats/<SEAT> with no seat-state folder → seat (cwd) · a tab outside any seat
//                                folder whose els pane the registry names → that seat (registry) · the boot snapshot and
//                                plan runtime bind · the watcher's read returns the first mail · its seen receipt lands
//                                inside 1 min of the post · no seat-state folder was created
//   UPDATE-ALL-SEATLESS-STAMP    update-all on a seatless TUI row (booted before this fix) on an older build → the seat is
//                                registered on its row through the identity door · the migrate request reaches it · the
//                                relaunch on the desired build → «updated»
//   UPDATE-ALL-UNIDENTIFIED      an eln tab on an older build that no fact names → one «unidentified tab» row and the summary
//                                line (listed · skipped, not a failed update — 12-01 01:49 rc) · a tab on the desired build with
//                                no seat → «not a seat tab»
//   MAIL-UNSEEN-INCIDENT         the steward's pull mail counts as sent only on the seen receipt: the hand that sees it inside
//                                the deadline closes the readback · the silent hand → one retry at 10 → incident at 20 owned by
//                                the steward (P1) · no incident for the hand that saw it
// Literal expectations (OPS-RULES 11) · test-universe seat names only · LLM 0 · no ssh · no mail outside the universe.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import { updateAllElsTabs, updateSummary, type UpdatePane, type UpdateSeatRow } from '../../../els/update-all.js';
import { checkReadbacks, loadIncidentPolicy, readIncidents, readReadbacks, readback, type IncidentIo } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { createBody as handStewardBody, type Cell, type Hand, type HandStewardDeps, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { receiptReaches } from '../../../msg/msg-receipts.js';
import { detectSeatTui } from '../../../seat/seat-boot-preamble.js';
import { seatStateRoot } from '../../../seat/seat-identity.js';
import { createSeatMailPlanRuntime, readSeatMailSnapshot } from '../../../tui/seat-mail-boot.js';
import { readSeatMailMessages } from '../../../tui/seat-message-receipts.js';
import { seatTaskQueueFromPromptQueue } from '../../../tui/seat-mail-plan.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-30T05:20:00Z');
const minute = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** An empty process env (judging by folder ⊕ registry only — the scene's own shell env never leaks in). */
const NO_ENV = {} as NodeJS.ProcessEnv;
const OLD = 'a'.repeat(40); const DESIRED = 'b'.repeat(40);

function universe(ctx: SimWorldScenarioContext, part: string) {
  const root = join(ctx.universeRoot, `${part}-${ctx.engine}-${ctx.seed}`);
  const home = join(root, 'home'); const msgPath = join(root, 'state', 'msg', 'messages.db');
  mkdirSync(seatStateRoot(home), { recursive: true }); mkdirSync(join(root, 'state', 'msg'), { recursive: true });
  return { root, home, msgPath, seatDir: (seat: string) => join(seatStateRoot(home), seat), seats: (seat: string) => join(dirname(seatStateRoot(home)), 'seats', seat) };
}

// ── SEAT-NO-FOLDER-BOOT ────────────────────────────────────────────────────────────────────────────────────────────
async function bootBinds(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'boot');
  const cwd = u.seats('SIM-HAND-1'); mkdirSync(cwd, { recursive: true });
  const elsewhere = join(u.root, 'work', 'checkout'); mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(seatStateRoot(u.home), 'seat-registry.json'), JSON.stringify({ version: 1, seats: [
    { address: 'SIM-HAND-2', host: 'local', target: 'els:wsim/tsim/psim2', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'eln' }] }));
  const ids = [detectSeatTui(cwd, { home: u.home, env: NO_ENV }), detectSeatTui(elsewhere, { home: u.home, env: { ...NO_ENV, ELANOUS_ELS_PANE: 'psim2' } }),
    detectSeatTui(elsewhere, { home: u.home, env: NO_ENV })];
  ctx.recorder.event('seat-no-folder:identity', { ids });
  if (!same(ids, [{ seat: 'SIM-HAND-1', source: 'cwd' }, { seat: 'SIM-HAND-2', source: 'registry' }, null])) return fail('identity', ids);
  const deps = { home: u.home, env: NO_ENV, msgPath: u.msgPath };
  const boot = createSeatMailPlanRuntime({ cwd, deps, queue: seatTaskQueueFromPromptQueue(createNextTuiQueue()), planDir: join(u.root, 'plans') });
  const header = boot.header(null, null);
  if (!same([readSeatMailSnapshot(cwd, deps), header], [{ seat: 'SIM-HAND-1', unread: 0 }, 'SIM-HAND-1 · mail 0 · 계획 0/0'])) return fail('boot', { header, runtime: boot.runtime !== null });
  // the watcher's poll (every 5–15 s, seeded) reads the first mail and the queue marks it seen
  const postAt = 1 + Math.floor(ctx.random() * 5); const poll = 5 + Math.floor(ctx.random() * 11);
  const store = new MsgStore(u.msgPath);
  let seenAtSec: number | null = null; let mailId = 0;
  try {
    for (let s = 0; s <= 120 && seenAtSec === null; s += poll) {
      if (mailId === 0 && s >= postAt) mailId = store.post({ from: 'SIM-STEWARD', to: 'SIM-HAND-1', kind: 'coord', body: 'pull SIM-CELL-1' }).id;
      const read = readSeatMailMessages(cwd, 0, deps);
      if (read === null) return fail('watch-unbound', s);
      for (const m of read.messages) { store.recordReceipt({ messageId: m.id, recipient: 'SIM-HAND-1', state: 'delivered', source: 'tui-queue' }); store.recordReceipt({ messageId: m.id, recipient: 'SIM-HAND-1', state: 'seen', source: 'tui-queue' }); seenAtSec = s; }
    }
    const seen = store.listReceipts({ messageId: mailId }).map(r => r.state);
    ctx.recorder.event('seat-no-folder:first-mail', { postAt, poll, seenAtSec, seen });
    if (seenAtSec === null || seenAtSec - postAt > 60 || !same(seen, ['posted', 'delivered', 'seen'])) return fail('first-mail-seen', { postAt, seenAtSec, seen });
  } finally { store.close(); }
  if (existsSync(u.seatDir('SIM-HAND-1')) || existsSync(u.seatDir('SIM-HAND-2'))) return fail('folder-created', u.seatDir('SIM-HAND-1'));
  return { ok: true };
}

// ── update-all on seatless rows ──────────────────────────────────────────────────────────────────────────────────────
function updateWorld(u: ReturnType<typeof universe>) {
  const cwdA = u.seats('SIM-HAND-3'); const cwdB = join(u.root, 'work', 'plain');
  const rows: Array<UpdateSeatRow & { seat?: string }> = [];
  const stamps: string[] = []; const sent: string[] = [];
  let clock = 0; let relaunchAt = Infinity;
  const stampSeat = (id: string, seat: string): boolean => {
    const i = rows.findIndex(r => r.id === id && !r.seat); if (i < 0) return false;
    rows[i] = { ...rows[i]!, seat }; stamps.push(`${id}:${seat}`); return true;
  };
  const deps = {
    sender: () => 'OP', target: () => ({ desired: DESIRED, installed: DESIRED }),
    seats: () => rows.map(r => ({ ...r })),
    migrate: (seat: string, expected: Parameters<typeof runSeatControl>[3]) => runSeatControl(seat, 'migrate', {
      sender: () => 'OP', rows: () => rows.map(r => ({ ...r })), stampSeat,
      // the TUI's own handler: it acts only when its manifest row names a seat (pty-control-ipc seat-stop rule)
      send: async (id) => { const row = rows.find(r => r.id === id); sent.push(`${id}:${row?.seat ?? '-'}`);
        if (!row?.seat) return { status: 'denied', reason: 'seat-control-not-authorized' };
        relaunchAt = clock + 3_000; return { status: 'success', reason: 'accepted' }; },
    }, expected),
    sleep: async (ms: number) => { clock += ms;
      if (clock >= relaunchAt) { relaunchAt = Infinity; const i = rows.findIndex(r => r.id === 'tui:301');
        rows[i] = { ...rows[i]!, id: 'tui:302', ownerPid: 302, startedAt: clock, build: { sha: DESIRED, source: 'installed' } }; } },
    now: () => clock, timeoutMs: 60_000, stampSeat, localOnly: true,
  };
  return { cwdA, cwdB, rows, stamps, sent, deps, tree: new Map([[302, 301]]) };
}

async function seatlessStamp(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'stamp'); const w = updateWorld(u);
  w.rows.push({ id: 'tui:301', ownerPid: 301, alive: true, kind: 'tui', sessionId: 'sess-sim-3', workdir: w.cwdA, startedAt: 10, build: { sha: OLD, source: 'installed' } });
  const pane: UpdatePane = { address: 'local:wsim/t3/p3', host: 'local', reach: 'local', seat: ctx.random() < 0.5 ? null : undefined, state: 'idle', cwd: w.cwdA, pid: 301, kind: 'eln', build: { sha: OLD, desired: DESIRED, age: 'older' } };
  const r = await updateAllElsTabs({ ...w.deps, list: async () => ({ hosts: [{ name: 'local', reach: 'local' }], panes: [pane] }), processTree: () => w.tree });
  const got = r.rows.map(x => `${x.tab}|${x.seat}|${x.result}|${x.detail}`);
  ctx.recorder.event('seat-no-folder:stamp', { got, stamps: w.stamps, sent: w.sent });
  if (!r.ok || !same(got, ['local:wsim/t3/p3|SIM-HAND-3|updated|bbbbbbbbbbbb'])) return fail('stamp-update', got);
  if (!same(w.stamps, ['tui:301:SIM-HAND-3']) || !same(w.sent, ['tui:301:SIM-HAND-3'])) return fail('stamp-once', { stamps: w.stamps, sent: w.sent });
  return { ok: true };
}

async function unidentified(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'unidentified'); const w = updateWorld(u);
  const pid = 400 + Math.floor(ctx.random() * 50);
  w.rows.push({ id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', sessionId: 'sess-sim-4', workdir: w.cwdB, startedAt: 10, build: { sha: OLD, source: 'installed' } });
  const panes: UpdatePane[] = [
    { address: 'local:wsim/t4/p4', host: 'local', reach: 'local', state: 'idle', cwd: w.cwdB, pid, kind: 'eln', build: { sha: OLD, desired: DESIRED, age: 'older' } },
    { address: 'local:wsim/t5/p5', host: 'local', reach: 'local', state: 'idle', cwd: w.cwdB, pid: pid + 100, kind: 'eln', build: { sha: DESIRED, desired: DESIRED, age: 'current' } },
  ];
  const r = await updateAllElsTabs({ ...w.deps, list: async () => ({ hosts: [{ name: 'local', reach: 'local' }], panes }) });
  const got = r.rows.map(x => `${x.tab}|${x.seat}|${x.result}|${x.detail}`);
  const summary = updateSummary(r.rows).split('\n').at(-1);
  ctx.recorder.event('seat-no-folder:unidentified', { got, summary });
  if (!same(got, ['local:wsim/t4/p4||skipped|unidentified tab — eln TUI with no seat identity on build aaaaaaaaaaaa (desired bbbbbbbbbbbb)', 'local:wsim/t5/p5||skipped|not a seat tab'])) return fail('rows', got);
  if (summary !== 'unidentified eln tabs: 1 (local:wsim/t4/p4) — no seat identity, not migrated') return fail('summary', summary);
  if (w.stamps.length || w.sent.length) return fail('no-migrate', { stamps: w.stamps, sent: w.sent });
  return { ok: true };
}

// ── MAIL-UNSEEN-INCIDENT ──────────────────────────────────────────────────────────────────────────────────────────────
async function mailUnseen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'unseen');
  const { policy, error } = loadIncidentPolicy();
  if (!policy) return fail('policy', error);
  const DL = 10; // literal (rule 11): a steward mail → seen within 10 min
  if (policy.readback.deadlineMin['mail-seen'] !== DL || policy.readback.retry !== 1 || policy.readback.severity !== 'P1') return fail('policy-drift', policy.readback);
  const sent: string[] = []; let clock = T0;
  const io: IncidentIo = { stateRoot: u.root, policy, notify: (n) => { sent.push(`${(clock - T0) / minute}:${n.to}:${n.key}`); } };
  const store = new MsgStore(u.msgPath);
  const seeAt = 1 + Math.floor(ctx.random() * (DL - 2)); // SIM-HAND-A sees its mail inside the deadline
  const hands: Hand[] = [{ seat: 'SIM-HAND-A', state: 'idle', since: T0 - 30 * minute }, { seat: 'SIM-HAND-B', state: 'idle', since: T0 - 30 * minute }];
  const cells: Cell[] = [{ id: 'SIM-CELL-A', title: 'sim a', status: 'yellow', priority: 'P1', paths: [] }, { id: 'SIM-CELL-B', title: 'sim b', status: 'yellow', priority: 'P1', paths: [] }];
  const hints: Record<string, Hint> = {}; const mailOf = new Map<string, number>();
  const deps: HandStewardDeps = {
    readHands: () => hands.slice(), readCells: () => ({ version: '0.4.1', cells: cells.slice() }), readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: new Date(clock + 45 * minute).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (key, to, body) => { if (mailOf.has(key)) return null; const id = store.post({ from: 'DSP', to, kind: 'coord', body }).id; mailOf.set(key, id); return id; },
    wake: () => 'wake typed',
    mailSeen: (id, seat) => store.listReceipts({ messageId: id }).some(r => r.recipient === seat && receiptReaches(r.state, 'seen')),
  };
  try {
    const card = loadCard('hand-steward');
    const body = handStewardBody({ stateRoot: u.root, card }, deps);
    const memory = fileAgentMemory(u.root, 'hand-steward', card.supervisor); memory.setLevel('live', card.supervisor, 'sim: live');
    const ports: AgentPorts = { memory, post: () => null, beat: () => undefined, llm: null, incidents: io };
    const seeA = () => { for (const [key, id] of mailOf) if (key.includes(':SIM-HAND-A:')) store.recordReceipt({ messageId: id, recipient: 'SIM-HAND-A', state: 'seen', source: 'tui-queue' }); };
    for (let m = 0; m <= 2 * DL + 2; m++) {
      clock = T0 + m * minute;
      if (m === seeAt) seeA();
      if (ctx.engine === 'graph') await supervisorTick(card, body, ports, new Date(clock));
      else {
        // legacy: the body's actions and its readback probe driven directly (no runtime shell)
        if (m === 0) for (const t of ['SIM-CELL-A@SIM-HAND-A', 'SIM-CELL-B@SIM-HAND-B']) {
          const obs = await body.observe({ now: new Date(clock), card, state: { acted: {} } as never, recall: null, level: 'live' });
          const res = await body.actions.assign!.run(t, { now: new Date(clock), card, state: { acted: {} } as never, recall: null, level: 'live', obs, by: 'DSP' });
          if (res.readback) readback(io, { ...res.readback, target: res.readback.target ?? t, by: 'DSP', act: 'assign', actTarget: t }, new Date(clock));
        }
        checkReadbacks(io, new Date(clock), rb => body.readback!(rb, {} as never), { by: 'DSP' });
      }
    }
  } finally { store.close(); }
  const rbs = readReadbacks(u.root).filter(r => r.action === 'mail-seen').map(r => `${r.target}:${r.state}:${r.attempt}`).sort();
  const inc = readIncidents(io).map(i => `${i.owner}:${i.meta.severity}:${i.key.replace(/:mail:\d+$/u, ':mail:N')}`);
  const mails = sent.filter(s => s.includes('readback:')).map(s => s.replace(/:mail:\d+$/u, ':mail:N'));
  ctx.recorder.event('seat-no-folder:mail-unseen', { seeAt, rbs, inc, mails });
  if (!same(rbs, ['SIM-HAND-A:met:0', 'SIM-HAND-B:failed:1'])) return fail('readbacks', rbs);
  if (!same(inc, ['DSP:P1:readback:mail-seen:SIM-HAND-B:mail:N'])) return fail('incident', inc);
  if (!same(mails, [`${2 * DL}:DSP:readback:mail-seen:SIM-HAND-B:mail:N`])) return fail('incident-mail', mails);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SEAT-NO-FOLDER-BOOT', title: 'hand tab in seats/<SEAT> with no seat-state folder → seat (cwd) · registry names an els pane outside any seat folder → that seat · boot snapshot + plan runtime bind · watcher reads the first mail · seen within 1 min · no folder created', run: bootBinds },
  { id: 'UPDATE-ALL-SEATLESS-STAMP', title: 'update-all: a seatless TUI row (booted before the fix) on an older build → seat registered through the identity door · migrate reaches it · relaunch on desired → updated', run: seatlessStamp },
  { id: 'UPDATE-ALL-UNIDENTIFIED', title: 'update-all: an eln tab on an older build no fact names → one «unidentified tab» row + summary line (listed, not a failure) · seatless tab on the desired build → skipped', run: unidentified },
  { id: 'MAIL-UNSEEN-INCIDENT', title: 'hand-steward pull mail counts as sent only on the seen receipt: seen inside 10 min → readback met · silent hand → one retry at 10 → P1 incident owned by DSP at 20', run: mailUnseen },
];
