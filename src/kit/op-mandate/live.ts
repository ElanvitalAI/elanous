// kit/op-mandate/live — one CEO tick on a state root: facts from the guardian's diagnosis files, the Elans' tick files, this host's
// load and `eln fed kpi` → ceoTick → the heal's door runs through the installed eln (rc recorded) → one row appended to
// <state>/elan/organs/op/ceo-ticks.jsonl → `{outcome, result}` (graph cmd node contract). Live by default (no shadow mode);
// `--plan` prints the tick without running the door (a person reading it, never the trigger).
// Facts this reader cannot observe yet (guardian brain windows · harmful acts · ledger split · turn/act counts) stay null and are
// listed in `unobserved` — never a guessed symptom.
import { originLine, readHqRelief } from '../host-load-relief/hq.js';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { ACK_IMPLYING_STATES } from '../../msg/msg-receipts.js';
import { copyAddressFor, readReaderRegistry, readsMail } from '../mail-door/readers.js';
import { readHqTickHealth } from '../../hq/tick-gate.js';
import { inferHqRoot } from '../../instance/work-root.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { latestTriggerErrors, waitingTriggers } from '../../loops/trigger-ledger-read.js';
import { opKnobs } from '../op-decide/knobs.js';
import { NOTHING_TO_SWEEP, postToDecideInbox, runOpDecide, type DecideResult, type OpDecidePorts } from '../op-decide/live.js';
import type { DecisionRow } from '../op-decide/index.js';
import type { ActPort } from '../elan-organ/act-doors.js';
import type { FlowFacts } from './flow-audit.js';
import { runFlowAudit } from './flow-audit-live.js';
import { mainGoalWords } from '../op-phase/goal-live.js';
import { busiest, ceoTick, starters, groupLoadCauses, loadMandate, type CeoFacts, type CeoTickRow, type UnsentOrder, type HqCauseSample, type HqTui, type Mandate } from './index.js';

import { sendOrder } from '../../msg/order-routes.js';
import { tickRunning, verifyRevivals, type RevivalProbe } from './revival.js';
import { startedHere } from '../../version/node-script.js';

const REPO = join(import.meta.dir, '../../..');
const TARGETS = join(REPO, 'graphs/policies/throughput-targets.yaml');
export const ticksPath = (root: string, m: Mandate): string => join(root, m.op_think ?? 'elan/organs/op/ceo-ticks.jsonl');
const ageMin = (p: string, nowMs: number): number | null => (existsSync(p) ? (nowMs - statSync(p).mtimeMs) / 60_000 : null); // not-policy: unit conversion

export function readTicks(root: string, m: Mandate): CeoTickRow[] {
  const p = ticksPath(root, m);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as CeoTickRow]; } catch { return []; } });
}

export type Door = (argv: readonly string[]) => { rc: number | null; out: string };
export interface LiveFactsPorts {
  /** reads that failed or came back as broken JSON in this tick — written on the row, so «nothing there» is never confused with «not read» */
  readonly unread?: () => readonly string[];
  readonly fedKpi: () => { landedPerHour?: number; aux?: { greens?: number } } | null;
  /** this host's load/cpu (default os.loadavg) and its load causes — read only when over hq_overload.load_per_cpu */
  readonly loadPerCpu?: () => number;
  readonly hqCauses?: (m: Mandate) => HqCauseSample[];
  readonly hqTop?: () => readonly string[];
  readonly hqUnobserved?: () => number | undefined;
  readonly hqUnread?: () => string | undefined;
  /** hand TUI sessions on this host (default none — the live main reads `side ls --json --local`) */
  readonly tuis?: () => HqTui[];
  /** of these cell ids, the ones still open (not green) — read only when a ranked cause names a cell */
  readonly openCells?: (ids: readonly string[]) => string[];
  /** threaded replies to the given posted orders — read back for declines (decline_match) and open KPI orders */
  readonly replies?: (msgId: number) => readonly { readonly body: string; readonly atMs: number; readonly from?: string }[];
}

/** pure: `side ls --json --local` panes → hand TUI sessions (title/seat · pid · stalled · WORKING · minutes since last output). */
export function tuisFromPanes(panes: readonly Record<string, unknown>[], nowMs: number): HqTui[] {
  return panes.flatMap(p => {
    const pid = typeof p.pid === 'number' ? p.pid : null;
    const seat = String(p.seat ?? p.title ?? '').trim();
    if (pid === null || !seat) return [];
    const st = p.status as { state?: string } | null | undefined;
    const last = typeof p.lastEventAtMs === 'number' ? p.lastEventAtMs : null;
    return [{ seat, pid, kind: String(p.kind ?? ''), stalled: p.stalled === true, working: st?.state === 'WORKING', idleMin: last === null ? null : (nowMs - last) / 60_000 }]; // not-policy: unit conversion
  });
}

/** `ps -Ao pid=,ppid=,pcpu=,command=` bounded by timeoutMs (null = failed) — the live ps probe of the tick */
export function readPs(timeoutMs: number): string | null {
  const ps = spawnSync('ps', ['-Ao', 'pid=,ppid=,pcpu=,command='], { encoding: 'utf8', timeout: timeoutMs });
  return ps.status === 0 ? String(ps.stdout ?? '') : null;
}

/** Read measured CPU share samples (costPerRun * runsPerHour) from the HQ measurement ledger if present.
 *  Per-line errors are isolated so valid candidates still rank; an unreadable ledger returns { samples: [], unread }. */
export function readMeasuredCpuShares(root: string): { present: boolean; samples: HqCauseSample[]; unread?: string } {
  const path = join(root, 'elan/organs/op/hq-cpu-shares.jsonl');
  if (!existsSync(path)) return { present: false, samples: [] };
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    return { present: true, samples: [], unread: `could not read ${path}: ${String(e).slice(0, 80)}` };
  }
  const samples: HqCauseSample[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as Partial<HqCauseSample>;
      if (typeof row.cause === 'string' && row.cause) {
        samples.push({
          cause: row.cause,
          value: typeof row.value === 'number' ? row.value : 0,
          ...(row.subject !== undefined ? { subject: row.subject } : {}),
          ...(row.count !== undefined ? { count: row.count } : {}),
          ...(row.costPerRun !== undefined ? { costPerRun: row.costPerRun } : {}),
          ...(row.runsPerHour !== undefined ? { runsPerHour: row.runsPerHour } : {}),
        });
      }
    } catch {
      continue;
    }
  }
  return { present: true, samples };
}

/** live cause reader: measured CPU share ledger ⊕ `ps -Ao pid=,ppid=,pcpu=,command=` ⊕ hand TUI sessions →
 *  groupLoadCauses. A read failure reports via onUnread. */
export function readHqCauses(m: Mandate, tuis: readonly HqTui[] = [], o: { stateRoot?: string; hqRoot?: string; ps?: () => string | null; onTop?: (top: string[]) => void; onUnobserved?: (count: number) => void; onUnread?: (why: string) => void } = {}): HqCauseSample[] {
  const p = m.hq_overload;
  const ledger = o.stateRoot ? readMeasuredCpuShares(o.stateRoot) : { present: false, samples: [] as HqCauseSample[] };
  if (ledger.unread) {
    o.onUnread?.(ledger.unread);
    return [];
  }
  let out: string | null = null;
  let psFailed = false;
  try {
    out = o.ps ? o.ps() : readPs(10_000); // not-policy: one probe bound
    if (out === null) psFailed = true;
  } catch {
    psFailed = true;
  }
  if (psFailed && ledger.samples.length === 0) {
    o.onUnread?.('could not read ps');
  }
  const procs = String(out ?? '').split('\n').flatMap(l => { const x = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/u.exec(l); return x ? [{ pid: Number(x[1]), ppid: Number(x[2]), pcpu: Number(x[3]), cmd: x[4]! }] : []; });
  if (!psFailed) o.onUnobserved?.(String(out).split('\n').filter(l => /^\s*\d+\s+\d+\s+/u.test(l) && !/^\s*\d+\s+\d+\s+[\d.]+\s+.+$/u.test(l)).length);
  o.onTop?.([...busiest(procs, p.top), ...starters(procs, p.top)]);
  const seats = join(o.hqRoot ?? (process.env.ELANOUS_HQ_ROOT?.trim() || inferHqRoot()), p.worktrees.seats); // the HQ root convention (instance/work-root)
  const worktrees = existsSync(seats) ? readdirSync(seats).flatMap(seat => {
    const d = join(seats, seat, p.worktrees.sub);
    try { return [{ seat, count: readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).length }]; } catch { return []; }
  }) : [];
  const measured = ledger.samples.filter(s => p.causes[s.cause]?.measure !== 'worktrees');
  const hasMeasured = measured.some(s => s.costPerRun !== undefined || s.runsPerHour !== undefined);
  return hasMeasured ? [...measured, ...groupLoadCauses(p, procs, worktrees, tuis)] : groupLoadCauses(p, procs, worktrees, tuis);
}

/** An organ in the middle of a long tick is alive: its report file is written only when the tick ends, its progress file on every step.
 *  (12-22 14:17: TRAIN-MANAGER, 9 minutes into a tick, was taken for dead and a whole CEO tick went to reviving it.) A tick that stops
 *  moving stops writing progress too, so it still turns stale. */
const youngest = (...ages: (number | null)[]): number | null => { const seen = ages.filter((a): a is number => a !== null); return seen.length ? Math.min(...seen) : null; };

/** The council's stage table while it is fresh · null = none, old or unreadable. */
function freshStages(root: string, nowMs: number, freshMin: number): { id: string; owner: string; why: string; red: boolean | null; value: number | null }[] | null {
  try {
    const t = JSON.parse(readFileSync(join(root, 'stage-capacity', 'latest.json'), 'utf8')) as { at: string; stages: { id: string; owner: string; why: string; red: boolean | null; value: number | null }[] };
    const age = (nowMs - Date.parse(t.at)) / 60_000; // not-policy: unit conversion
    return age >= 0 && age <= freshMin && Array.isArray(t.stages) ? t.stages : null;
  } catch { return null; }
}

export function liveFacts(root: string, m: Mandate, nowMs: number, ports: LiveFactsPorts, prevRows: readonly CeoTickRow[] = []): CeoFacts {
  const g = m.inputs.guardian_diagnosis!;
  const ages = (g.files ?? []).map(f => ageMin(join(root, f), nowMs)).filter((a): a is number => a !== null);
  const targets = (parseYaml(readFileSync(TARGETS, 'utf8')) as { targets: Record<string, number> }).targets;
  const kpi = ports.fedKpi();
  const reports = m.inputs.elan_reports;
  const table = freshStages(root, nowMs, m.inputs.kpi_tree?.fresh_min ?? 0), stageValue = (id: string) => table?.find(s => s.id === id)?.value ?? null;
  const elans = Object.entries(reports?.elans ?? {}).map(([address, f]) => ({
    address, tickAgeMin: youngest(ageMin(join(root, 'loop-agents', f), nowMs), ageMin(join(root, 'loop-agents', dirname(f), 'tick-progress.json'), nowMs)),
    freshMin: reports?.fresh_min_by_elan?.[address] ?? reports!.fresh_min,
  })).map(e => (e.tickAgeMin === null || e.tickAgeMin > e.freshMin) && tickRunning(root, m, e.address, nowMs) ? { ...e, running: true as const } : e);
  const staleTriggers = elans.flatMap(e => {
    const trigger = m.revival.triggers?.[e.address];
    return trigger && !('running' in e) && (e.tickAgeMin === null || e.tickAgeMin > e.freshMin) ? [trigger] : [];
  });
  const waits = staleTriggers.length ? waitingTriggers(root, staleTriggers) : undefined;
  const errors = m.rnr_down && staleTriggers.length
    ? latestTriggerErrors(root, staleTriggers, new Date(nowMs).toISOString()) : undefined;
  return {
    guardianDiagnosisAgeMin: ages.length ? Math.min(...ages) : null,
    opThinkAgeMin: ageMin(ticksPath(root, m), nowMs) ?? 0, // the first tick ever: OP is the one ticking now
    guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
    hq: (() => {
      const loadPerCpu = ports.loadPerCpu ? ports.loadPerCpu() : loadavg()[0]! / Math.max(1, cpus().length);
      const health = m.inputs.hq_health;
      const file = health?.files?.[0];
      const status = health && file ? readHqTickHealth(join(root, file), nowMs, health.fresh_min) : undefined;
      const observed = { loadPerCpu, rebooting: status === 'rebooting', unresponsive: status === 'unresponsive' };
      // Explicit failure takes precedence over load. Only overload needs the cause probes.
      if (observed.rebooting || observed.unresponsive || loadPerCpu < m.hq_overload.load_per_cpu) return observed;
      let top: readonly string[] = [];
      let loadUnread: string | undefined;
      let unobserved: number | undefined;
      let seen: readonly HqCauseSample[] = [];
      if (ports.hqCauses) {
        try { seen = ports.hqCauses(m); loadUnread = ports.hqUnread?.(); } catch (e) { loadUnread = `could not read hqCauses: ${String(e).slice(0, 80)}`; }
      } else {
        seen = readHqCauses(m, ports.tuis ? ports.tuis() : [], { stateRoot: root, onTop: t => { top = t; }, onUnobserved: n => { unobserved = n; }, onUnread: w => { loadUnread = w; } });
      }
      top = ports.hqTop?.() ?? top;
      unobserved = ports.hqUnobserved?.() ?? unobserved;
      // CEO-ORDER-CARRY: a sweep that looked at every folder and may remove none cannot lower the load. It gives its place to the next
      // cause for one cooldown, then looks again (12-22: 81 folders, 0 removable, first in the ranking on every tick).
      const rest = (m.hq_overload.reissue?.cooldown_min ?? 0) * 60_000; // not-policy: unit conversion
      const nothing = prevRows.some(r => nowMs - Date.parse(r.at) < rest
        && (r as { decide?: { rows?: { kind: string; reason: string }[] } }).decide?.rows?.some(d => d.kind === 'worktree-sweep' && d.reason.includes(NOTHING_TO_SWEEP)));
      const causes = nothing ? seen.filter(c => m.hq_overload.causes[c.cause]?.measure !== 'worktrees') : seen;
      // the reissue guard's facts: open cells of the observed causes · declined replies to the orders sent inside the hold window
      const cells = [...new Set(causes.flatMap(c => m.hq_overload.causes[c.cause]?.cell ?? []))];
      const openCells = cells.length && ports.openCells ? ports.openCells(cells) : [];
      const rg = m.hq_overload.reissue;
      const declines: { cause: string; atMs: number }[] = [];
      if (rg && ports.replies) {
        const re = new RegExp(rg.decline_match, 'u');
        // a decline holds from its own time: every order posted within two hold windows is read (a late reply to an older order still
        // counts) — no count cap: the cooldown already bounds posts to one per cause ⊕ owner per cooldown_min
        const sent = prevRows.filter(r => nowMs - Date.parse(r.at) <= 2 * rg.decline_hold_min * 60_000) // not-policy: unit conversion
          .flatMap(r => [...[r.heal, ...(r.also ?? [])].flatMap(h => h?.orders ?? []).filter(o => !o.held && !o.failed), ...(r.resent ?? []).filter(o => o.rc === 0)]);
        for (const o of sent) if (typeof o.msgId === 'number') for (const r of ports.replies(o.msgId)) if (re.test(r.body)) declines.push({ cause: o.cause, atMs: r.atMs });
      }
      const origins = readHqRelief(root, nowMs).origins.slice(0, m.hq_overload.top).map(originLine); // HQ-LOAD-WATCH-HEALS: measured by the guardian
      return { ...observed, causes, ...(origins.length ? { origins } : {}), ...(unobserved !== undefined ? { unobserved } : {}), ...(loadUnread ? { loadUnread } : {}), top, openCells, declines };
    })(),
    elans: elans.map(e => ({ ...e, waitingSince: waits?.get(m.revival.triggers?.[e.address] ?? ''), failure: errors?.get(m.revival.triggers?.[e.address] ?? '') })),
    kpis: [
      { name: 'lands_per_hour', stage: 'land', value: kpi?.landedPerHour ?? stageValue('land'), target: targets.lands_per_hour! },
      { name: 'greens_per_hour', stage: 'judge', value: kpi?.aux?.greens ?? stageValue('judge'), target: targets.greens_per_hour! },
    ],
    stages: table && table.filter(s => s.red === true),
    patterns: [],
    budgetOverrun: null,
    // ORGAN-GOAL-BRIEF: the release's main goal leads the numbers (a new goal row = the CEO organ's «top-goal-changed»)
    topGoals: [mainGoalWords(root, nowMs), ...Object.entries(targets).map(([k, v]) => `${k}=${v}`).sort()].join(' · '),
    ...(ports.replies ? (() => {
      const latest = new Map<string, number>();
      for (let i = prevRows.length - 1; i >= 0; i--) {
        for (const h of [prevRows[i]!.heal, ...(prevRows[i]!.also ?? [])]) {
          if (h?.symptom === 'kpi-below-target' && !h.held && !h.failed && typeof h.msgId === 'number') {
            const k = `${h.key}\0${h.owner}`;
            if (!latest.has(k)) latest.set(k, h.msgId);
          }
        }
      }
      const closed: number[] = [];
      const self = m.from.toUpperCase();
      for (const [key, id] of latest) {
        const owner = key.slice(key.lastIndexOf('\0') + 1).trim().toUpperCase();
        if (ports.replies!(id).some(r => r.from?.trim().toUpperCase() === owner && owner !== self)) closed.push(id);
      }
      return closed.length ? { closedKpiOrders: closed } : {};
    })() : {}),
  };
}

type ReviveReceipt = { rc: number | null; out: string; pid?: number; exitCode?: number | null };
export type DetachDoor = (argv: readonly string[], ctx: { readonly address: string; readonly tickFile: string | null }) => Promise<ReviveReceipt> | ReviveReceipt;

/** Revive map audit (wrong address → wrong Elan revived): each roll-call address must name a loop agent whose agent.yaml declares that
 *  address, a trigger whose file declares that graph id, and a tick file under that agent's own state dir. Returns one line per fault. */
export function reviveMapAudit(m: Mandate, repo: string = REPO): Record<string, string> {
  const faults: Record<string, string> = {};
  for (const address of m.revival.roll_call) {
    const agent = m.revival.agents[address];
    const why: string[] = [];
    const yamlPath = agent ? join(repo, 'graphs/loop-agents', agent, 'agent.yaml') : '';
    if (!agent || !existsSync(yamlPath)) why.push(`agent ${agent ?? '(none)'} has no agent.yaml`);
    else {
      const declared = String((parseYaml(readFileSync(yamlPath, 'utf8')) as { identity?: { address?: string; id?: string } } | null)?.identity?.address ?? agent.toUpperCase());
      if (declared !== address) why.push(`agent ${agent} answers to ${declared}`);
    }
    const trig = m.revival.triggers?.[address];
    if (trig) {
      const tp = join(repo, 'graphs/triggers', `${trig}.yaml`);
      const gid = existsSync(tp) ? (readGraphFile(tp) as { graph_id?: string } | null)?.graph_id : undefined;
      if (gid !== trig) why.push(`trigger ${trig} ${existsSync(tp) ? `declares ${gid ?? '(no graph_id)'}` : 'has no file'}`);
    }
    const tick = m.inputs.elan_reports?.elans?.[address];
    if (agent && tick && !tick.startsWith(`${agent}/`)) why.push(`tick file ${tick} is not under ${agent}/`);
    if (why.length) faults[address] = why.join(' · ');
  }
  return faults;
}

/** A started detached child, as the readback sees it (the live port wraps node spawn · tests inject a fake). */
export interface Started { readonly pid: number | undefined; readonly exited: Promise<number | null>; unref(): void; tail(): string }

/** Start one revive act detached and read it back for `readbackMs`: an early non-zero exit is the act's rc (log tail in `out`); a child
 *  still alive = rc 0 (its tick file advanced = «beat», else the next CEO tick verifies freshness · R4). Bounded by readbackMs — never
 *  a full agent tick inline (rc 143 · 12-09 14:46/15:08/15:32). */
export async function startWithReadback(argv: readonly string[], tickFile: string | null, o: { start(argv: readonly string[]): Started; readbackMs: number; mtimeMs(p: string): number | null }): Promise<ReviveReceipt> {
  const before = tickFile ? o.mtimeMs(tickFile) : null;
  let s: Started;
  try { s = o.start(argv); } catch (e) { return { rc: null, out: `spawn failed ${String(e).slice(0, 120)}` }; }
  if (!s.pid) return { rc: null, out: `spawn failed ${argv.slice(0, 3).join(' ')}` };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const code = await Promise.race([s.exited, new Promise<'alive'>(r => { timer = setTimeout(() => r('alive'), o.readbackMs); })]);
  clearTimeout(timer);
  const what = argv.slice(0, 4).join(' ');
  if (code !== 'alive') return code === 0 ? { rc: 0, pid: s.pid, exitCode: code, out: `${what} done pid ${s.pid}` } : { rc: code, pid: s.pid, exitCode: code, out: `${what} exited early rc ${code} · ${s.tail()}`.slice(0, 200) };
  s.unref();
  const after = tickFile ? o.mtimeMs(tickFile) : null;
  const beat = after !== null && (before === null || after > before);
  return { rc: 0, pid: s.pid, out: `${what} alive pid ${s.pid} · ${beat ? 'beat' : 'tick pending (next CEO tick verifies)'}` };
}

/** Legacy orders predate the reader registry. Keep the original unread until the successor actually reads its
 *  copy. The provenance key survives a crash between delivery and ack. Never drain unrelated proxy mail. */
type RecoveryCursor = { after: number; through: number };
type RecoveryTick = CeoTickRow & { orderRecovery?: { cursor?: RecoveryCursor; error?: string } };
async function recoverOrders(root: string, m: Mandate, now: Date, cursor?: RecoveryCursor) {
  const { openMsgStore } = await import('../../msg/msg-store.js');
  const { mailPolicy } = await import('../elan-organ/coordinator-observe.js');
  const registry = readReaderRegistry();
  const orphan = 'CLAUDE-OP';
  const to = copyAddressFor(orphan, m.from, registry);
  if (readsMail(registry, orphan) || !readsMail(registry, to) || to === m.from) return;
  const store = openMsgStore(defaultMsgStorePath(root));
  const result = { to, forwarded: 0, read: 0, pending: 0, resolved: 0 };
  try {
    const limit = mailPolicy().staleAckPerTick;
    const { loadIncidentPolicy, readIncidents, readReadbacks, resolve } = await import('../incident/index.js');
    const { policy, error } = loadIncidentPolicy();
    if (!policy) throw Error(error ?? 'Incident policy unavailable');
    const io = { stateRoot: root, policy };
    let open: Set<string> | undefined;
    let wakes: ReturnType<typeof readReadbacks> | undefined;
    // One page per tick, including pending and unrelated mail. Freeze the sweep end so
    // continuous arrivals cannot prevent a return to the oldest outstanding receipt.
    const through = cursor?.through ?? store.latestId();
    const after = Math.max(store.getCursor(orphan), cursor?.after ?? 0);
    const page = store.listByRecipient(orphan, after, limit).filter(msg => msg.id <= through);
    for (const msg of page) {
      if (msg.to !== orphan || msg.from !== m.from || msg.kind !== 'request' || !msg.body.startsWith('[OP · 오더 ·')) continue;
      const key = `op-order-recovery:${msg.id}`;
      const prior = store.findByProvenanceKey(key);
      let copy = prior;
      if (!copy) {
        const sent = store.appendWithProvenance({ from: m.from, to, kind: 'request', body: msg.body,
          refs: [`forwarded-from:${orphan}`, `msg:${msg.id}`] }, key, { outcome: true });
        if ('consumed' in sent || sent.to !== to) throw new Error(`Order #${msg.id} did not reach ${to}`);
        copy = sent;
        result.forwarded++;
      }
      // Rebuild missing wake checks after a crash between persisting the copy and registering it.
      wakes ??= readReadbacks(root).filter(r => r.action === 'wake' && r.by === m.from);
      if (copy.to === to && wakes.some(r => r.target === orphan && r.ref === `msg:${msg.id}` && r.state === 'failed')
        && !wakes.some(r => r.target === to && r.ref === `msg:${copy.id}`)) {
        const { expectOutcome, loadOutcomeContracts } = await import('../outcome-check/index.js');
        const { contracts, error } = loadOutcomeContracts();
        if (!contracts) throw Error(error ?? 'Wake contracts unavailable');
        const check = expectOutcome(io, contracts, { action: 'wake', target: to, by: m.from,
          ref: `msg:${copy.id}`, checker: contracts.doorChecker }, new Date(copy.createdAt));
        if ('uncontracted' in check) throw Error(check.uncontracted);
      }
      if (!prior) continue;
      if (copy.to === to && store.listReceipts({ messageId: copy.id }).some(r => r.recipient === to && ACK_IMPLYING_STATES.has(r.state))) {
        // Preserve the failed readback as history. Close only its own incident with the replacement receipt.
        open ??= new Set(readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key));
        const key = `readback:wake:${orphan}:msg:${msg.id}`;
        if (open.has(key)) {
          if (!resolve(io, key, { by: m.from, why: `${to} read replacement msg:${copy.id} for msg:${msg.id}` }, now)) {
            result.pending++;
            continue;
          }
          result.resolved++;
        }
        store.ackMessage(orphan, msg.id);
        result.read++;
      } else result.pending++;
    }
    const last = page.at(-1)?.id;
    const next = page.length === limit && last !== undefined && last < through ? { after: last, through } : undefined;
    return { ...result, scanned: page.length, cursor: next };
  } finally { store.close(); }
}

/** revive acts (R3 · `loop agent <id> tick`) can run for a full agent tick (minutes) — they are started detached in parallel, read back
 *  briefly (startWithReadback) and the NEXT CEO tick verifies them (R4 · the revived Elan's tick file fresh). A revive whose address map
 *  is wrong (reviveMapAudit) is refused (rc 2) instead of reviving the wrong Elan. */
export async function runCeoTick(o: { root: string; nowMs: number; version: string; door: Door | null; detach?: DetachDoor; ports: LiveFactsPorts; mandate?: Mandate; mapAudit?: Record<string, string>; revivalProbe?: RevivalProbe;
  /** OP-ELAN-DECIDES-FIRST: no-reader addresses (coordinator-organs.yaml) ⊕ the decision step's ports — absent = no decision step */
  noReader?: readonly string[]; decide?: OpDecidePorts;
  /** OP-ELAN-IDLE-HAND-AUDIT: the flow audit beside the one-heal pick (kit/op-mandate/flow-audit) — absent = not run */
  flow?: { facts: (landsPerHour: number | null) => FlowFacts; ports: Readonly<Record<string, ActPort>> };
  /** OP-CEO-TICK-DOOR-ORDER-RC2 proof only: skip the no-act-door conversion so verify still reports `door order rc 2`. Live never sets this. */
  rawOrderDoor?: boolean }) {
  const m = o.mandate ?? loadMandate(undefined, opKnobs(o.root));
  const prev = readTicks(o.root, m);
  // CEO-ORDER-CARRY: an order the last tick made but had no time to post goes out first, before any fact read can spend the deadline again.
  // It is saved in that tick's row and goes the same way as a new order. Past its time it is not sent: the world it was made for has
  // passed, and the Director hears once that nobody got it.
  let unsent: UnsentOrder[] = []; const resent: NonNullable<CeoTickRow['resent']> = []; const undelivered: NonNullable<CeoTickRow['undelivered']> = [];
  const pendingResent: NonNullable<CeoTickRow['pendingOrders']> = [];
  const day = 24 * 3_600_000; // not-policy: unit conversion
  const cardOut = (list: 'undelivered' | 'pendingOrders', cause: string) =>
    prev.some(r => o.nowMs - Date.parse(r.at) < day && r[list]?.some(y => y.carded && y.cause === cause));
  for (const x of prev.at(-1)?.undelivered ?? []) if (!x.carded && !cardOut('undelivered', x.cause)) undelivered.push({ ...x });
  const openCells = new Set(prev.filter(r => o.nowMs - Date.parse(r.at) < day).flatMap(r => r.routed ?? []).flatMap(r => r.cell ?? []));
  const routedNow: NonNullable<CeoTickRow['routed']>[number][] = [];
  const recordOrderInto = (target: NonNullable<CeoTickRow['pendingOrders']>, owner: string, argv: readonly string[], result: ReturnType<Door>, cause?: string) => {
    if (o.rawOrderDoor) return result;
    const body = argv.indexOf('--body');
    if (result.rc !== 2 || argv[0] !== 'msg' || argv[1] !== 'post' || body < 0 || !argv[body + 1]
        || !result.out.split(' · ').some(line => line.startsWith(`msg: no-act-door: ${owner} `))) return result;
    target.push({ owner, body: argv[body + 1]!, reason: 'no-act-door', rc: result.rc, ...(cause ? { cause } : {}) });
    return { rc: 0, out: `Order pending for ${owner} (no-act-door, rc 2)` };
  };
  const send = (argv: readonly string[], symptom: string) => {
    const { routed, ...r } = sendOrder(o.door!, argv, symptom, { version: o.version, openCells });
    if (routed) { routedNow.push(routed); if (routed.cell) openCells.add(routed.cell); }
    return r;
  };
  if (o.door) for (const x of prev.at(-1)?.unsent ?? []) {
    if (o.nowMs - Date.parse(x.at) > 2 * m.order_due_min * 60_000) {
      if (!undelivered.some(y => y.owner === x.owner && y.cause === x.cause)) undelivered.push({ owner: x.owner, cause: x.cause, rc: x.rc ?? null });
      continue;
    } // not-policy: unit conversion
    const r = send(x.argv, x.symptom ?? x.cause);
    const id = /#(\d+)/u.exec(r.out)?.[1];
    const recorded = recordOrderInto(pendingResent, x.owner, x.argv, r, x.cause);
    if (recorded.rc !== 0) unsent.push({ ...x, rc: recorded.rc });
    resent.push({ owner: x.owner, cause: x.cause, rc: recorded.rc, ...(id ? { msgId: Number(id) } : {}) });
  }
  const facts = liveFacts(o.root, m, o.nowMs, o.ports, prev);
  let row = ceoTick({ facts, mandate: m, prev, nowMs: o.nowMs, version: o.version, ...(o.noReader ? { noReader: o.noReader } : {}) }) as RecoveryTick & { rc?: number | null; out?: string; unobserved?: string[]; decide?: { rows: Pick<DecisionRow, 'key' | 'kind' | 'subject' | 'tier' | 'reason' | 'rc'>[]; digest: DecideResult['digest']; deferred: number; progress: boolean } };
  // not-landed = the reader exists only after that PR lands (the guardian world rows) — never a guessed symptom meanwhile
  row.unobserved = [...facts.kpis.filter(k => k.value === null).map(k => `kpis.${k.name} (not read)`), ...['guardian.brainExhausted', 'guardian.harmful', 'guardian.ledgerSplit', 'guardian.turns'].map(k => `${k} (not-landed: guardian world rows #44547)`)]
    .concat(['patterns (not-landed: org sensor OP-ELAN-ORG-SENSOR)', 'budgetOverrun (not-landed: quartermaster bill #44547)']);
  // the order is on its way already (its message id is on row.resent, where the next ticks look for a decline)
  for (const x of [row.heal, ...(row.also ?? [])].flatMap(h => h?.orders ?? [])) {
    const out = x.held ? undefined : resent.find(r => r.cause === x.cause && r.owner === x.owner);
    if (out) { x.held = 'resent'; if (out.msgId) x.msgId = out.msgId; }
  }
  let revivalHandled = false;
  if (o.door) {
    if (row.heal?.revive || prev.at(-1)?.reviveRows?.some(r => r.verify !== 'revived')) {
      const v = await verifyRevivals({ root: o.root, nowMs: o.nowMs, m, prev, row, door: o.door, detach: o.detach, probe: o.revivalProbe, audit: o.mapAudit ?? reviveMapAudit(m) });
      revivalHandled = row.heal?.symptom === 'elans-down';
      row = { ...row, reviveRows: v.reviveRows, flapCards: [...(row.flapCards ?? []), ...v.cards], rc: v.rc, out: v.out };
    } else if (prev.at(-1)?.reviveRows) row.reviveRows = prev.at(-1)!.reviveRows;
    for (const card of row.flapCards ?? []) card.sent = o.door(card.argv).rc === 0;
    if (pendingResent.length) (row.pendingOrders ??= []).push(...pendingResent);
    // A request without a matching act cannot be delivered. Preserve the original order for OP
    // without guessing an act or treating other CLI errors (also rc 2) as a successful handoff.
    const recordOrder = (owner: string, argv: readonly string[], result: ReturnType<Door>, cause?: string) =>
      recordOrderInto((row.pendingOrders ??= []), owner, argv, result, cause);
    // An order nobody received stays on the row, whatever the reason: cut by the deadline (rc null · 143) or refused by the door.
    const settle = (owner: string, cause: string, symptom: string, argv: readonly string[], raw: ReturnType<Door>) => {
      const r = recordOrder(owner, argv, raw, cause);
      const first = unsent.find(u => u.cause === cause && u.owner === owner);
      unsent = unsent.filter(u => u !== first);
      if (r.rc !== 0) unsent.push({ owner, cause, symptom, argv, at: first?.at ?? row.at, rc: r.rc });
      return r;
    };
    const sendHeal = (h: NonNullable<CeoTickRow['heal']>): { rc: number | null; out: string }[] => {
      if (h.held) return [{ rc: 0, out: `${h.key} held ${h.held}` }];
      if (h.orders) { // HQ overload: one order per ranked cause · a held one (open cell · cooldown · declined) is not sent
        const held = h.orders.filter(x => x.held).map(x => `${x.cause}→${x.owner} held ${x.held}`);
        const sent = h.orders.filter(x => !x.held && !x.decide).map(x => {
          const r = send(x.argv, h.search ?? x.cause);
          const id = /#(\d+)/u.exec(r.out)?.[1];
          if (r.rc !== 0) x.failed = `rc ${r.rc}`;
          else if (id) x.msgId = Number(id);
          return settle(x.owner, x.cause, x.cause, x.argv, r);
        });
        return held.length ? [...sent, { rc: 0, out: held.join(' · ') }] : sent;
      }
      if (h.door === 'decide') return [];
      const result = h.door === 'order' ? send(h.argv, h.search ?? h.symptom) : o.door!(h.argv);
      if (result.rc !== 0) h.failed = `rc ${result.rc}`;
      else if (h.door === 'order') {
        const id = /#(\d+)/u.exec(result.out)?.[1];
        if (id) h.msgId = Number(id);
      }
      return [h.door === 'order' ? settle(h.owner, h.key, h.search ?? h.symptom, h.argv, result) : result];
    };
    const alreadyOut = (h: NonNullable<CeoTickRow['heal']>) => !h.orders && resent.some(r => r.cause === h.key && r.owner === h.owner);
    if (row.heal && !revivalHandled) {
      const detach = o.detach;
      let rs: { rc: number | null; out: string }[];
      if (!row.heal.orders && resent.some(r => r.rc === 0 && r.cause === row.heal!.key && r.owner === row.heal!.owner)) {
        row.heal.held = 'resent';
        rs = [{ rc: 0, out: `${row.heal.key}→${row.heal.owner} held resent` }];
      } else if (row.heal.revive && detach) {
        const faults = o.mapAudit ?? reviveMapAudit(m);
        rs = await Promise.all(row.heal.revive.map(async ({ address, argv }) => {
          if (faults[address]) return { rc: 2, out: `revive-map ${address}: ${faults[address]}` };
          const f = m.inputs.elan_reports?.elans?.[address];
          return detach(argv, { address, tickFile: f ? join(o.root, 'loop-agents', f) : null });
        }));
      } else if (alreadyOut(row.heal)) { row.heal.held = 'resent'; rs = [{ rc: 0, out: `${row.heal.key}→${row.heal.owner} resent` }]; }
      else rs = sendHeal(row.heal);
      const failedHeal = rs.find(r => r.rc !== 0);
      row.rc = failedHeal ? failedHeal.rc : 0; row.out = rs.map(r => r.out).join(' · ').slice(0, 480);
    }
    // CEO-TICK-EVERY-DEVIATION: revived or ordered, the other deviations still reach their owners. A cut-short one is carried like the first.
    for (const h of row.also ?? []) {
      if (h.held) continue;
      if (alreadyOut(h)) { h.held = 'resent'; continue; }
      const bad = sendHeal(h).find(r => r.rc !== 0);
      if (bad && (row.rc === undefined || row.rc === 0)) { row.rc = bad.rc; row.out = `${row.out ?? ''} · ${h.key}→${h.owner} rc ${bad.rc}`.slice(0, 480); }
    }
  }
  if (routedNow.length) row.routed = routedNow;
  if (unsent.length) row.unsent = unsent;
  if (resent.length) {
    row.resent = resent;
    const failedResent = resent.find(r => r.rc !== 0);
    if (failedResent && (row.rc === undefined || row.rc === 0)) row.rc = failedResent.rc;
  }
  // An owner with no act door cannot receive the order, so the same order was refused every tick and nobody was told (12-21: file-watch
  // and tests-gates). The missing door is raised as one Director card a day until it exists.
  if (o.door && o.decide) for (const x of row.pendingOrders ?? []) {
    if (!x.cause || prev.some(r => o.nowMs - Date.parse(r.at) < 24 * 3_600_000 && r.pendingOrders?.some(y => y.carded && y.cause === x.cause))) continue; // not-policy: one card a day for each cause
    x.carded = true;
    const missingDoor = x.reason === 'no-act-door';
    postToDecideInbox(o.root, { at: row.at, from: 'OP', key: `${x.reason}:${x.owner}:${x.cause}`, body: missingDoor ? `${x.owner} has no door that can act on «${x.cause}», so OP's order is refused every tick. Decide who owns it and by when.` : `The order to ${x.owner} for «${x.cause}» failed with rc ${x.rc} and remains retryable. Decide how to deliver it.`, ask: { kind: x.reason, subject: x.owner } }, o.decide.policy);
  }
  if (undelivered.length) row.undelivered = undelivered;
  // One card a day for each cause. The row is asked once and counts as carded only when the card is out, so a card that failed is asked again.
  const asks: { x: { asked?: true; carded?: true; cardFailed?: true }; key: string }[] = [];
  const ask = (list: 'undelivered' | 'pendingOrders', x: { cause?: string; asked?: true; carded?: true; cardFailed?: true }, key: string, subject: string, body: string) => {
    if (!x.cause || cardOut(list, x.cause)) return;
    if (!prev.at(-1)?.[list]?.some(y => y.asked && y.cause === x.cause)) postToDecideInbox(o.root, { at: row.at, from: 'OP', key, body, ask: { kind: 'no-act-door', subject } }, o.decide!.policy);
    x.asked = true; delete x.cardFailed; asks.push({ x, key });
  };
  if (o.door && o.decide) for (const x of undelivered)
    ask('undelivered', x, `order-undelivered:${x.owner}:${x.cause}`, x.owner, `OP's order to ${x.owner} on «${x.cause}» was never delivered (last rc ${x.rc ?? 'none: cut by the deadline'}). Decide who takes it and by when.`);
  // An owner with no act door cannot receive the order, so the same order was refused every tick and nobody was told (12-21: file-watch
  // and tests-gates). The missing door is raised as a Director card until it exists.
  if (o.door && o.decide) for (const x of row.pendingOrders ?? [])
    ask('pendingOrders', x, `no-act-door:${x.owner}:${x.cause}`, x.owner, `${x.owner} has no door that can act on «${x.cause}», so OP's order is refused every tick. Decide who owns it and by when.`);
  // 선 수습 · 후 보고: OP decides the parts that climbed to it ⊕ its decide inbox, every tick (the digest is due on its own clock)
  if (o.decide) {
    // A revive and OP's own act never share one seat: on a revival tick OP still acts on the deviation it owns.
    const hasDecide = (h: CeoTickRow['heal'] | undefined | null): h is NonNullable<CeoTickRow['heal']> =>
      !!h && !h.held && (h.door === 'decide' || !!h.orders?.some(x => x.decide && !x.held));
    const decideHeals = [
      ...(!revivalHandled && hasDecide(row.heal) ? [row.heal] : []),
      ...(row.also ?? []).filter(hasDecide),
    ];
    const [mine, ...more] = decideHeals;
    const top = mine ? row.deviations.find(d => d.key === mine.key) : undefined;
    const extraHeals = more.map(h => ({ heal: h, dev: row.deviations.find(d => d.key === h.key) }));
    const d = runOpDecide({ root: o.root, nowMs: o.nowMs, heal: mine ?? null, ...(top ? { dev: top } : {}), ...(extraHeals.length ? { extraHeals } : {}), door: o.door, ports: o.decide });
    for (const { x, key } of asks) {
      const told = d.rows.find(r => r.key === key);
      if (told) { delete x.asked; if (told.rc === 0) x.carded = true; else x.cardFailed = true; }
  }
    // progress = one of OP's own acts for this heal ran a door with rc 0 (the next tick does not count it as a repeat)
    const progress = d.rows.some(r => r.source === 'tick' && row.heal !== null && r.key.startsWith(row.heal.symptom) && r.tier === 'act' && r.argv.length > 0 && r.rc === 0);
    row.decide = { rows: d.rows.map(r => ({ key: r.key, kind: r.kind, subject: r.subject, tier: r.tier, reason: r.reason, rc: r.rc ?? null })), digest: d.digest, deferred: d.deferred, progress };
    const failed = d.rows.find(r => r.source === 'tick' && r.rc !== undefined && r.rc !== null && r.rc !== 0);
    if (failed && row.heal) { row.rc = row.rc === undefined || row.rc === 0 ? failed.rc! : row.rc; row.out = `${row.out ?? ''} · decide ${failed.kind} ${failed.subject} rc ${failed.rc}`.slice(0, 480); }
    else if (row.heal && row.rc === undefined && o.door) row.rc = 0;
  }
  if (o.flow) {
    // OP-ELAN-IDLE-HAND-AUDIT: every tick, whatever heal won — its own ledger · a throw is a row field, never the tick's death
    try {
      const f = runFlowAudit({ root: o.root, nowMs: o.nowMs, version: o.version, door: o.door, ports: o.flow.ports,
        facts: o.flow.facts(facts.kpis.find(k => k.name === 'lands_per_hour')?.value ?? null) });
      (row as { flow?: unknown }).flow = { red: f.red, orders: f.orders.map(x => `${x.key}→${x.to} rc ${x.rc ?? '-'}`), acts: f.acts.map(a => `${a.door} ${a.acted ?? '-'}/${a.items.length}`) };
    } catch (e) { (row as { flow?: unknown }).flow = { error: String(e).slice(0, 200) }; }
  }
  const unread = o.ports.unread?.() ?? [];
  if (unread.length) row.unread = [...new Set(unread)];
  if (o.door) {
    if (o.noReader?.includes('CLAUDE-OP') && existsSync(defaultMsgStorePath(o.root))) {
      const cursor = (prev.at(-1) as RecoveryTick | undefined)?.orderRecovery?.cursor;
      try { row.orderRecovery = await recoverOrders(o.root, m, new Date(o.nowMs), cursor); }
      catch (error) { row.orderRecovery = { cursor, error: String(error) }; (row.unobserved ??= []).push('order recovery failed'); }
    }
    const p = ticksPath(o.root, m);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(row) + '\n');
  }
  return row;
}

/** judge node: this tick wrote its row (≤ one cadence old) and its door, if any, returned 0. */
export function verifyTick(root: string, m: Mandate, nowMs: number, maxAgeMin: number): Record<string, unknown> {
  const last = readTicks(root, m).at(-1) as (RecoveryTick & { rc?: number | null }) | undefined;
  const age = last ? (nowMs - Date.parse(last.at)) / 60_000 : null; // not-policy: unit conversion
  if (!last || age === null || age > maxAgeMin) return { outcome: 'fail', why: last ? `last tick ${Math.round(age!)}m old` : 'no tick row' };
  if (last.orderRecovery?.error) return { outcome: 'fail', why: 'order recovery failed' };
  if (last.heal && last.rc !== 0) return { outcome: 'fail', why: `door ${last.heal.door} rc ${last.rc}` };
  return { outcome: 'ok', heal: last.heal?.key ?? null, verify: last.verify };
}

/** OP-CEO-TICK-TIMEOUT-1218 (#47710 r1 must 1): every blocking eln call of one tick shares ONE deadline (op-decide.yaml tick.budget_sec,
 *  under the recipe's 180 s) — a call's timeout = min(its own bound, what is left); under tick.min_call_sec left, the call is not started
 *  (a read → null · a door → rc null «tick budget spent»). The row is appended after the deadline, never killed with the tick. */
export type TickSpawn = (argv: readonly string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };
/** the live TickSpawn goes through the universe helper (instance/spawn-elanous · rules-contract «우주 도장»); tests inject a fake */
export function tickCalls(o: { budgetMs: number; minCallMs: number; clock: () => number; call: TickSpawn;
  /** where the last good answer of a kept read lies, and how old it may be */
  keep?: { dir: string; nowMs: number; maxAgeMin: number } }) {
  const t0 = o.clock();
  const remaining = () => o.budgetMs - (o.clock() - t0);
  const bound = (fixedMs: number): number | null => { const left = Math.min(fixedMs, remaining()); return left < o.minCallMs ? null : left; };
  const unread: string[] = [];
  const run: Door = (argv) => {
    const ms = bound(60_000); // not-policy: one door call bound
    if (ms === null) return { rc: null, out: `tick budget spent — ${argv.slice(0, 3).join(' ')} not started` };
    const res = o.call(argv, ms);
    return { rc: res.status, out: `${res.stdout}${res.stderr}`.trim().split('\n').slice(-2).join(' · ').slice(0, 240) };
  };
  const json = (argv: readonly string[], fixedMs = 30_000, reserveMs = 0): unknown => { // not-policy: one read call bound
    const ms = bound(Math.min(fixedMs, remaining() - reserveMs));
    const name = argv.slice(0, 3).join(' ');
    if (ms === null) { unread.push(`${name}: no time left`); return null; }
    try {
      const res = o.call(argv, ms);
      try { return JSON.parse(res.stdout); } catch { unread.push(`${name}: rc ${res.status} · ${res.stdout.length} chars of broken JSON`); return null; }
    } catch (error) { unread.push(`${name}: ${String(error).slice(0, 120)}`); return null; }
  };
  /** A read that failed answers with its last good value and says how old it is, up to keep.maxAgeMin; then it is unread (null). Only for
   *  numbers and lists that steer: a check that must fail closed asks `json`. */
  const kept = (argv: readonly string[], fixedMs?: number, reserveMs?: number): unknown => {
    const before = unread.length, now = json(argv, fixedMs, reserveMs), keep = o.keep;
    if (!keep || (now === null && unread.length === before)) return now; // an answer that is `null` was read
    const file = join(keep.dir, `${argv.join('_').replace(/[^\w-]+/g, '-')}.json`);
    try {
      if (now !== null) { writeJsonAtomic(file, { at: new Date(keep.nowMs).toISOString(), value: now }); return now; }
      const last = JSON.parse(readFileSync(file, 'utf8')) as { at: string; value: unknown };
      const age = (keep.nowMs - Date.parse(last.at)) / 60_000; // not-policy: unit conversion
      if (!(age >= 0 && age <= keep.maxAgeMin)) return null;
      unread.push(`${unread.pop()} · used the answer of ${Math.floor(age)} min ago`);
      return last.value;
    } catch { return now; } // no last answer, or the disk refused it: the read itself decides
  };
  return { remaining, bound, run, json, kept, unread };
}

/** OP-CEO-TICK-TIMEOUT-1218 (#47710 r1b): the live tick's wiring — every external call (eln · ps · lsof · git · the revive spawn) goes
 *  through one tick deadline (tickCalls). The main below and the worst-case scene (live-tick.test.ts) build the SAME ports here; the
 *  scene mocks only the external CLIs and the clock. */
export interface LiveTickIo {
  readonly root: string;
  readonly hqRoot: string;
  /** wall time of this tick (mtime comparisons) */
  readonly nowMs: number;
  /** monotonic ms for the tick deadline */
  readonly clock: () => number;
  readonly spawn: TickSpawn;
  /** `ps -Ao pid=,ppid=,pcpu=,command=` with this timeout (null = failed) */
  readonly ps: (timeoutMs: number) => string | null;
  /** detached revive child (startWithReadback) */
  readonly start: (argv: readonly string[], log: string) => Started;
  readonly readbackMs?: number;
  readonly loadPerCpu?: () => number;
  readonly git?: (cwd: string, args: readonly string[], timeoutMs: number) => string | null;
  readonly cwds?: (timeoutMs: number) => readonly string[] | null;
  readonly mandate?: Mandate;
}
export async function buildLiveTick(io: LiveTickIo) {
  const { loadOpDecide } = await import('../op-decide/index.js');
  const { readSeatWorktrees } = await import('../op-decide/live.js');
  const { mailPolicy } = await import('../elan-organ/coordinator-observe.js');
  const { loadLiaisonMap } = await import('../liaison/index.js');
  const rows = opKnobs(io.root);
  const pol = loadOpDecide(undefined, rows);
  const m0 = io.mandate ?? loadMandate(undefined, rows);
  const calls = tickCalls({ budgetMs: pol.tick.budget_sec * 1000, minCallMs: pol.tick.min_call_sec * 1000, clock: io.clock, call: io.spawn, // not-policy: unit conversion
    keep: { dir: join(io.root, 'elan/organs/op/reads'), nowMs: io.nowMs, maxAgeMin: pol.tick.read_keep_min } });
  const json = (argv: readonly string[]): unknown => calls.json(argv);
  const reserveMs = pol.tick.act_reserve_sec * 1000; // not-policy: unit conversion
  const fact = (argv: readonly string[], fixedMs?: number): unknown => calls.json(argv, fixedMs, reserveMs);
  const mtimeMs = (p: string) => (existsSync(p) ? statSync(p).mtimeMs : null);
  const detach: DetachDoor = (argv, ctx) => {
    const left = calls.bound(Infinity);
    if (left === null) return { rc: null, out: 'tick budget spent — revive not started' };
    return startWithReadback(argv, ctx.tickFile, { readbackMs: Math.min(io.readbackMs ?? m0.revival.readback_sec * 1000, left), mtimeMs,
      start: (a) => io.start(a, join(io.root, 'elan/organs/op/revive', `${ctx.address.toLowerCase()}.log`)) });
  };
  const fedKpi = () => calls.kept(['fed', 'kpi', '--json'], 60_000, reserveMs) as ReturnType<LiveFactsPorts['fedKpi']>; // not-policy: one read call bound
  const tuis = () => tuisFromPanes(((fact(['side', 'ls', '--json', '--local']) as { panes?: Record<string, unknown>[] } | null)?.panes ?? []), io.nowMs);
  const openCells = (ids: readonly string[]) => {
    const items = (calls.kept(['release', 'checklist', 'list', '--json'], undefined, reserveMs) as { items?: { id?: string; status?: string }[] } | null)?.items ?? [];
    return ids.filter(id => items.some(x => x.id === id && x.status !== 'green'));
  };
  const replies = (msgId: number) => ((fact(['msg', 'list', '--thread', String(msgId), '--json']) as { id?: number; from?: string; body?: string; createdAt?: string }[] | null) ?? [])
    .filter(r => r.id !== msgId).map(r => ({ body: String(r.body ?? ''), atMs: Date.parse(String(r.createdAt ?? '')) || 0, ...(r.from ? { from: String(r.from) } : {}) }));
  let hqTop: readonly string[] = [];
  let hqUnread: string | undefined;
  let hqUnobserved: number | undefined;
  const hqCauses = (m: Mandate) => readHqCauses(m, tuis(), { stateRoot: io.root, onTop: t => { hqTop = t; }, onUnobserved: n => { hqUnobserved = n; }, onUnread: w => { hqUnread = w; }, hqRoot: io.hqRoot, ps: () => { const ms = calls.bound(10_000); return ms === null ? null : io.ps(ms); } }); // not-policy: one probe bound
  const noReader = (() => { try { return mailPolicy().route.noReader; } catch { return []; } })();
  const liaison = loadLiaisonMap();
  // OP-ELAN-DECIDES-FIRST: the decision step's live ports (each read failure = null → critical / nothing removed · fail closed)
  const decide: OpDecidePorts = {
    policy: pol,
    crownConflict: () => {
      const active = (json(['phase', 'show', '--json']) as { active?: { by?: string; why?: string } | null } | null)?.active;
      if (active === undefined) return null;
      return !!active && new RegExp(pol.critical.crown_match, 'u').test(`${active.by ?? ''} ${active.why ?? ''}`);
    },
    deputyOf: (a) => liaison?.actors.get(a)?.deputy ?? null,
    triggerOf: (a) => m0.revival.triggers?.[a] ?? [`${a.toLowerCase()}-agent`, a.toLowerCase()].find(t => existsSync(join(REPO, 'graphs/triggers', `${t}.yaml`))) ?? null,
    // bounded read (op-decide.yaml worktree_sweep budgets ∩ the tick deadline)
    worktrees: (seat) => readSeatWorktrees(io.hqRoot, m0.hq_overload.worktrees.seats, m0.hq_overload.worktrees.sub, seat,
      { budgetMs: Math.min(pol.worktree_sweep.read_budget_sec * 1000, calls.remaining()), unusedMin: pol.worktree_sweep.unused_min, want: pol.worktree_sweep.per_tick_max, nowMs: io.nowMs, clock: io.clock, // not-policy: unit conversion
        tickBound: calls.bound, ...(io.git ? { git: io.git } : {}), ...(io.cwds ? { cwds: io.cwds } : {}) }),
    clock: io.clock,
    remainingMs: calls.remaining,
  };
  const ports: LiveFactsPorts = { unread: () => calls.unread, fedKpi, tuis, openCells, replies, hqCauses, hqUnread: () => hqUnread, hqUnobserved: () => hqUnobserved, hqTop: () => hqTop, ...(io.loadPerCpu ? { loadPerCpu: io.loadPerCpu } : {}) };
  // a flow-audit init failure (policy · import) is the tick row's flow.error — never the CEO tick's death (#48678 r1 C5)
  const flow = await liveFlowPorts(io, calls).catch((e: unknown) => ({ facts: (): never => { throw e; }, ports: {} as Record<string, ActPort> }));
  return { calls, door: calls.run, detach, ports, noReader, decide, mandate: m0, flow };
}

/** OP-ELAN-IDLE-HAND-AUDIT: the flow audit's live facts ⊕ act ports — every read bounded by the tick deadline · a failed read = null
 *  (unmeasured · never a guessed violation). */
/** An ask for everything new, never for one commit. An ask that names a commit gets that one or nothing, and a fresh landing is
 *  seldom measured itself: on 12-25 such an ask (f99833b86eba) held every newer green commit back. */
export function installAsk(from: string, why: string): string[] {
  return ['loop', 'trigger', 'emit', 'rail.now', '--data', `actor=${from}`, `why=${why}`, '--json'];
}
async function liveFlowPorts(io: LiveTickIo, calls: ReturnType<typeof tickCalls>) {
  const { loadFlowAudit } = await import('./flow-audit.js');
  const { claimsFromWorkNext, idleSeatsFromCensus, mergeLogArgs, parseMergeLog } = await import('./flow-audit-live.js');
  const { readAudits } = await import('../landing-audit/live.js');
  const { readTailRows } = await import('../pipeline-check/probes.js');
  const { installJsonCommit } = await import('../../land-graph/rail-watch.js');
  const { defaultInstallRoot } = await import('../../cli/self-update.js');
  const { claimForHandLive } = await import('../work-pull/claim-for-live.js');
  const p = loadFlowAudit();
  const git = io.git ?? ((cwd: string, args: readonly string[], timeoutMs: number) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 << 20 }); return r.status === 0 ? String(r.stdout ?? '') : null; }); // not-policy: read buffer
  const facts = (landsPerHour: number | null) => {
    const phase = calls.kept(['phase', 'show', '--json']) as { active?: { targets?: { landsPerHour?: unknown } } | null } | null;
    const t = phase?.active?.targets?.landsPerHour;
    const wn = join(io.root, 'steward', 'work-next.jsonl');
    const installed = installJsonCommit(defaultInstallRoot());
    const ms = calls.bound(15_000); // not-policy: one git read bound
    const log = installed && ms !== null ? git(join(io.hqRoot, 'repo.git'), mergeLogArgs(installed, new Date(io.nowMs - p.install.window_h * 3_600_000).toISOString()), ms) : null; // not-policy: unit conversion
    return {
      landsPerHour, phaseLandTarget: typeof t === 'number' && Number.isFinite(t) ? t : null,
      refusalTop: (readAudits(io.root).at(-1)?.top ?? []).map(x => ({ class: x.id, count: x.count })),
      idleSeats: idleSeatsFromCensus(calls.json(['work', 'workers', '--json'])),
      claims: (() => { try {
        const { datedLedgerFiles } = require('../audit-ledger/dated.js') as typeof import('../audit-ledger/dated.js');
        const files = datedLedgerFiles(wn);
        return files.length ? claimsFromWorkNext(files.flatMap(file => readTailRows(file, 1 << 20))) : null;
      } catch { return null; } })(), // not-policy: tail bytes per file · unread = null (idle unmeasured)
      uninstalled: log === null ? null : parseMergeLog(log),
    };
  };
  const ports: Record<string, ActPort> = {
    [p.idle.fallback.door]: { run: (_d, item) => { const r = claimForHandLive(item.id, { by: p.from, nowMs: io.nowMs }); return r.ok ? true : { ok: false, detail: `${r.reason} ${r.line}`, transient: r.reason === 'error' }; } },
    [p.install.door]: { run: (_d, item) => { const r = calls.run(installAsk(p.from, item.why)); return r.rc === 0 ? true : { ok: false, detail: `rc=${r.rc} ${r.out}`, transient: r.rc === null }; } },
  };
  return { facts, ports };
}

if (startedHere(import.meta) && process.argv[2] === 'verify') {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const m = loadMandate(undefined, opKnobs(effectiveInstanceRoot()));
  console.log(JSON.stringify(verifyTick(effectiveInstanceRoot(), m, Date.now(), m.order_due_min)));
} else if (startedHere(import.meta)) {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const { spawnElanous, spawnElanousSync } = await import('../../instance/spawn-elanous.js');
  const plan = process.argv.includes('--plan');
  try {
    const root = effectiveInstanceRoot();
    const version = (JSON.parse(readFileSync(join(import.meta.dir, '../../../package.json'), 'utf8')) as { version: string }).version.replace(/-dev\..*$/u, '');
    const env = { ...process.env, ELANOUS_TRACK: 'OP' };
    const t = await buildLiveTick({
      root, hqRoot: process.env.ELANOUS_HQ_ROOT?.trim() || inferHqRoot(), nowMs: Date.now(), clock: Date.now,
      spawn: (argv, timeout) => { const out = spawnElanousSync(argv, { executable: 'eln', encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, env }); return { status: out.status, stdout: String(out.stdout ?? ''), stderr: String(out.stderr ?? '') }; }, // not-policy: read buffer
      ps: readPs,
      start: (a, log) => {
        mkdirSync(dirname(log), { recursive: true });
        const fd = openSync(log, 'a');
        try {
          const child = spawnElanous(a, { executable: 'eln', detached: true, stdio: ['ignore', fd, fd], env });
          const exited = new Promise<number | null>(done => { child.once('exit', (code) => done(code)); child.once('error', () => done(null)); });
          return { pid: child.pid, exited, unref: () => child.unref(), tail: () => { try { return readFileSync(log, 'utf8').trim().split('\n').slice(-2).join(' · ').slice(-160); } catch { return ''; } } };
        } finally { closeSync(fd); }
      },
    });
    const row = await runCeoTick({ root, nowMs: Date.now(), version, door: plan ? null : t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide, flow: t.flow });
    console.log(JSON.stringify({ outcome: 'ok', result: row }));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
}
