// kit/op-mandate/live — one CEO tick on a state root: facts from the guardian's diagnosis files, the Elans' tick files, this host's
// load and `eln fed kpi` → ceoTick → the heal's door runs through the installed eln (rc recorded) → one row appended to
// <state>/elan/organs/op/ceo-ticks.jsonl → `{outcome, result}` (graph cmd node contract). Live by default (no shadow mode);
// `--plan` prints the tick without running the door (a person reading it, never the trigger).
// Facts this reader cannot observe yet (guardian brain windows · harmful acts · ledger split · turn/act counts) stay null and are
// listed in `unobserved` — never a guessed symptom.
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readHqTickHealth } from '../../hq/tick-gate.js';
import { inferHqRoot } from '../../instance/work-root.js';
import { latestTriggerErrors } from '../../loops/trigger-ledger-read.js';
import { opKnobs } from '../op-decide/knobs.js';
import { runOpDecide, type DecideResult, type OpDecidePorts } from '../op-decide/live.js';
import type { DecisionRow } from '../op-decide/index.js';
import type { ActPort } from '../elan-organ/act-doors.js';
import type { FlowFacts } from './flow-audit.js';
import { runFlowAudit } from './flow-audit-live.js';
import { ceoTick, groupLoadCauses, loadMandate, type CeoFacts, type CeoTickRow, type HqCauseSample, type HqTui, type Mandate } from './index.js';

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
  readonly fedKpi: () => { landedPerHour?: number; aux?: { greens?: number } } | null;
  /** this host's load/cpu (default os.loadavg) and its load causes — read only when over hq_overload.load_per_cpu */
  readonly loadPerCpu?: () => number;
  readonly hqCauses?: (m: Mandate) => HqCauseSample[];
  /** hand TUI sessions on this host (default none — the live main reads `side ls --json --local`) */
  readonly tuis?: () => HqTui[];
  /** of these cell ids, the ones still open (not green) — read only when a ranked cause names a cell */
  readonly openCells?: (ids: readonly string[]) => string[];
  /** threaded replies to the given posted orders — read back for declines (decline_match) */
  readonly replies?: (msgId: number) => readonly { readonly body: string; readonly atMs: number }[];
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

/** live cause reader: `ps -Ao pid=,ppid=,pcpu=,command=` ⊕ worktree dirs per seat (hq_overload.worktrees) ⊕ hand TUI sessions →
 *  groupLoadCauses. A read failure = no sample. */
export function readHqCauses(m: Mandate, tuis: readonly HqTui[] = [], o: { hqRoot?: string; ps?: () => string | null } = {}): HqCauseSample[] {
  const p = m.hq_overload;
  const out = o.ps ? o.ps() : readPs(10_000); // not-policy: one probe bound
  const procs = String(out ?? '').split('\n').flatMap(l => { const x = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/u.exec(l); return x ? [{ pid: Number(x[1]), ppid: Number(x[2]), pcpu: Number(x[3]), cmd: x[4]! }] : []; });
  const seats = join(o.hqRoot ?? (process.env.ELANOUS_HQ_ROOT?.trim() || inferHqRoot()), p.worktrees.seats); // the HQ root convention (instance/work-root)
  const worktrees = existsSync(seats) ? readdirSync(seats).flatMap(seat => {
    const d = join(seats, seat, p.worktrees.sub);
    try { return [{ seat, count: readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).length }]; } catch { return []; }
  }) : [];
  return groupLoadCauses(p, procs, worktrees, tuis);
}

export function liveFacts(root: string, m: Mandate, nowMs: number, ports: LiveFactsPorts, prevRows: readonly CeoTickRow[] = []): CeoFacts {
  const g = m.inputs.guardian_diagnosis!;
  const ages = (g.files ?? []).map(f => ageMin(join(root, f), nowMs)).filter((a): a is number => a !== null);
  const targets = (parseYaml(readFileSync(TARGETS, 'utf8')) as { targets: Record<string, number> }).targets;
  const kpi = ports.fedKpi();
  const reports = m.inputs.elan_reports;
  const elans = Object.entries(reports?.elans ?? {}).map(([address, f]) => ({
    address, tickAgeMin: ageMin(join(root, 'loop-agents', f), nowMs),
    freshMin: reports?.fresh_min_by_elan?.[address] ?? reports!.fresh_min,
  }));
  const staleTriggers = elans.flatMap(e => {
    const trigger = m.revival.triggers?.[e.address];
    return trigger && (e.tickAgeMin === null || e.tickAgeMin > e.freshMin) ? [trigger] : [];
  });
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
      const causes = ports.hqCauses ? ports.hqCauses(m) : readHqCauses(m, ports.tuis ? ports.tuis() : []);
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
          .flatMap(r => r.heal?.orders ?? []).filter(o => !o.held && !o.failed && typeof o.msgId === 'number');
        for (const o of sent) for (const r of ports.replies(o.msgId!)) if (re.test(r.body)) declines.push({ cause: o.cause, atMs: r.atMs });
      }
      return { ...observed, causes, openCells, declines };
    })(),
    elans: elans.map(e => ({ ...e, failure: errors?.get(m.revival.triggers?.[e.address] ?? '') })),
    kpis: [
      { name: 'lands_per_hour', stage: 'land', value: kpi?.landedPerHour ?? null, target: targets.lands_per_hour! },
      { name: 'greens_per_hour', stage: 'judge', value: kpi?.aux?.greens ?? null, target: targets.greens_per_hour! },
    ],
    patterns: [],
    budgetOverrun: null,
    topGoals: Object.entries(targets).map(([k, v]) => `${k}=${v}`).sort().join(' · '),
  };
}

export type DetachDoor = (argv: readonly string[], ctx: { readonly address: string; readonly tickFile: string | null }) => Promise<{ rc: number | null; out: string }> | { rc: number | null; out: string };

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
      const gid = existsSync(tp) ? (parseYaml(readFileSync(tp, 'utf8')) as { graph_id?: string } | null)?.graph_id : undefined;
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
export async function startWithReadback(argv: readonly string[], tickFile: string | null, o: { start(argv: readonly string[]): Started; readbackMs: number; mtimeMs(p: string): number | null }): Promise<{ rc: number | null; out: string }> {
  const before = tickFile ? o.mtimeMs(tickFile) : null;
  let s: Started;
  try { s = o.start(argv); } catch (e) { return { rc: null, out: `spawn failed ${String(e).slice(0, 120)}` }; }
  if (!s.pid) return { rc: null, out: `spawn failed ${argv.slice(0, 3).join(' ')}` };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const code = await Promise.race([s.exited, new Promise<'alive'>(r => { timer = setTimeout(() => r('alive'), o.readbackMs); })]);
  clearTimeout(timer);
  const what = argv.slice(0, 4).join(' ');
  if (code !== 'alive') return code === 0 ? { rc: 0, out: `${what} done pid ${s.pid}` } : { rc: code, out: `${what} exited early rc ${code} · ${s.tail()}`.slice(0, 200) };
  s.unref();
  const after = tickFile ? o.mtimeMs(tickFile) : null;
  const beat = after !== null && (before === null || after > before);
  return { rc: 0, out: `${what} alive pid ${s.pid} · ${beat ? 'beat' : 'tick pending (next CEO tick verifies)'}` };
}

/** revive acts (R3 · `loop agent <id> tick`) can run for a full agent tick (minutes) — they are started detached in parallel, read back
 *  briefly (startWithReadback) and the NEXT CEO tick verifies them (R4 · the revived Elan's tick file fresh). A revive whose address map
 *  is wrong (reviveMapAudit) is refused (rc 2) instead of reviving the wrong Elan. */
export async function runCeoTick(o: { root: string; nowMs: number; version: string; door: Door | null; detach?: DetachDoor; ports: LiveFactsPorts; mandate?: Mandate; mapAudit?: Record<string, string>;
  /** OP-ELAN-DECIDES-FIRST: no-reader addresses (coordinator-organs.yaml) ⊕ the decision step's ports — absent = no decision step */
  noReader?: readonly string[]; decide?: OpDecidePorts;
  /** OP-ELAN-IDLE-HAND-AUDIT: the flow audit beside the one-heal pick (kit/op-mandate/flow-audit) — absent = not run */
  flow?: { facts: (landsPerHour: number | null) => FlowFacts; ports: Readonly<Record<string, ActPort>> } }) {
  const m = o.mandate ?? loadMandate(undefined, opKnobs(o.root));
  const prev = readTicks(o.root, m);
  const facts = liveFacts(o.root, m, o.nowMs, o.ports, prev);
  const row = ceoTick({ facts, mandate: m, prev, nowMs: o.nowMs, version: o.version, ...(o.noReader ? { noReader: o.noReader } : {}) }) as CeoTickRow & { rc?: number | null; out?: string; unobserved?: string[]; decide?: { rows: Pick<DecisionRow, 'key' | 'kind' | 'subject' | 'tier' | 'reason' | 'rc'>[]; digest: DecideResult['digest']; deferred: number; progress: boolean } };
  // not-landed = the reader exists only after that PR lands (the guardian world rows) — never a guessed symptom meanwhile
  row.unobserved = ['guardian.brainExhausted', 'guardian.harmful', 'guardian.ledgerSplit', 'guardian.turns'].map(k => `${k} (not-landed: guardian world rows #44547)`)
    .concat(['patterns (not-landed: org sensor OP-ELAN-ORG-SENSOR)', 'budgetOverrun (not-landed: quartermaster bill #44547)']);
  if (o.door) {
    for (const card of row.flapCards ?? []) card.sent = o.door(card.argv).rc === 0;
    if (row.heal) {
      // A request without a matching act cannot be delivered. Preserve the original order for OP
      // without guessing an act or treating other CLI errors (also rc 2) as a successful handoff.
      const recordOrder = (owner: string, argv: readonly string[], result: ReturnType<Door>) => {
        const body = argv.indexOf('--body');
        if (result.rc !== 2 || argv[0] !== 'msg' || argv[1] !== 'post' || body < 0 || !argv[body + 1]
            || !result.out.split(' · ').some(line => line.startsWith(`msg: no-act-door: ${owner} `))) return result;
        (row.pendingOrders ??= []).push({ owner, body: argv[body + 1]!, reason: 'no-act-door', rc: result.rc });
        return { rc: 0, out: `Order pending for ${owner} (no-act-door, rc 2)` };
      };
      const detach = o.detach;
      let rs: { rc: number | null; out: string }[];
      if (row.heal.revive && detach) {
        const faults = o.mapAudit ?? reviveMapAudit(m);
        rs = await Promise.all(row.heal.revive.map(async ({ address, argv }) => {
          if (faults[address]) return { rc: 2, out: `revive-map ${address}: ${faults[address]}` };
          const f = m.inputs.elan_reports?.elans?.[address];
          return detach(argv, { address, tickFile: f ? join(o.root, 'loop-agents', f) : null });
        }));
      } else if (row.heal.orders) { // HQ overload: one order per ranked cause · a held one (open cell · cooldown · declined) is not sent
        const held = row.heal.orders.filter(x => x.held).map(x => `${x.cause}→${x.owner} held ${x.held}`);
        rs = row.heal.orders.filter(x => !x.held && !x.decide).map(x => {
          const r = o.door!(x.argv);
          const id = /#(\d+)/u.exec(r.out)?.[1];
          if (r.rc !== 0) x.failed = `rc ${r.rc}`;
          else if (id) x.msgId = Number(id);
          return recordOrder(x.owner, x.argv, r);
        });
        if (held.length) rs.push({ rc: 0, out: held.join(' · ') });
      } else if (row.heal.door === 'decide') rs = [];
      else {
        const { door, owner, argv } = row.heal;
        const result = o.door(argv);
        rs = [door === 'order' ? recordOrder(owner, argv, result) : result];
      }
      row.rc = rs.find(r => r.rc !== 0)?.rc ?? 0; row.out = rs.map(r => r.out).join(' · ').slice(0, 480);
    }
  }
  // 선 수습 · 후 보고: OP decides the parts that climbed to it ⊕ its decide inbox, every tick (the digest is due on its own clock)
  if (o.decide) {
    const top = row.heal ? row.deviations.find(d => d.key === row.heal!.key) : undefined;
    const d = runOpDecide({ root: o.root, nowMs: o.nowMs, heal: row.heal, ...(top ? { dev: top } : {}), door: o.door, ports: o.decide });
    // progress = one of OP's own acts for this heal ran a door with rc 0 (the next tick does not count it as a repeat)
    const progress = d.rows.some(r => r.source === 'tick' && r.tier === 'act' && r.argv.length > 0 && r.rc === 0);
    row.decide = { rows: d.rows.map(r => ({ key: r.key, kind: r.kind, subject: r.subject, tier: r.tier, reason: r.reason, rc: r.rc ?? null })), digest: d.digest, deferred: d.deferred, progress };
    const failed = d.rows.find(r => r.source === 'tick' && r.rc !== undefined && r.rc !== null && r.rc !== 0);
    if (failed && row.heal) { row.rc = row.rc && row.rc !== 0 ? row.rc : failed.rc!; row.out = `${row.out ?? ''} · decide ${failed.kind} ${failed.subject} rc ${failed.rc}`.slice(0, 480); }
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
  if (o.door) {
    const p = ticksPath(o.root, m);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(row) + '\n');
  }
  return row;
}

/** judge node: this tick wrote its row (≤ one cadence old) and its door, if any, returned 0. */
export function verifyTick(root: string, m: Mandate, nowMs: number, maxAgeMin: number): Record<string, unknown> {
  const last = readTicks(root, m).at(-1) as (CeoTickRow & { rc?: number | null }) | undefined;
  const age = last ? (nowMs - Date.parse(last.at)) / 60_000 : null; // not-policy: unit conversion
  if (!last || age === null || age > maxAgeMin) return { outcome: 'fail', why: last ? `last tick ${Math.round(age!)}m old` : 'no tick row' };
  if (last.heal && last.rc !== 0) return { outcome: 'fail', why: `door ${last.heal.door} rc ${last.rc}` };
  return { outcome: 'ok', heal: last.heal?.key ?? null, verify: last.verify };
}

/** OP-CEO-TICK-TIMEOUT-1218 (#47710 r1 must 1): every blocking eln call of one tick shares ONE deadline (op-decide.yaml tick.budget_sec,
 *  under the recipe's 180 s) — a call's timeout = min(its own bound, what is left); under tick.min_call_sec left, the call is not started
 *  (a read → null · a door → rc null «tick budget spent»). The row is appended after the deadline, never killed with the tick. */
export type TickSpawn = (argv: readonly string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };
/** the live TickSpawn goes through the universe helper (instance/spawn-elanous · rules-contract «우주 도장»); tests inject a fake */
export function tickCalls(o: { budgetMs: number; minCallMs: number; clock: () => number; call: TickSpawn }) {
  const t0 = o.clock();
  const remaining = () => o.budgetMs - (o.clock() - t0);
  const bound = (fixedMs: number): number | null => { const left = Math.min(fixedMs, remaining()); return left < o.minCallMs ? null : left; };
  const run: Door = (argv) => {
    const ms = bound(60_000); // not-policy: one door call bound
    if (ms === null) return { rc: null, out: `tick budget spent — ${argv.slice(0, 3).join(' ')} not started` };
    const res = o.call(argv, ms);
    return { rc: res.status, out: `${res.stdout}${res.stderr}`.trim().split('\n').slice(-2).join(' · ').slice(0, 240) };
  };
  const json = (argv: readonly string[], fixedMs = 30_000): unknown => { // not-policy: one read call bound
    const ms = bound(fixedMs);
    if (ms === null) return null;
    try { return JSON.parse(o.call(argv, ms).stdout); } catch { return null; }
  };
  return { remaining, bound, run, json };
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
  const calls = tickCalls({ budgetMs: pol.tick.budget_sec * 1000, minCallMs: pol.tick.min_call_sec * 1000, clock: io.clock, call: io.spawn }); // not-policy: unit conversion
  const json = (argv: readonly string[]): unknown => calls.json(argv);
  const mtimeMs = (p: string) => (existsSync(p) ? statSync(p).mtimeMs : null);
  const detach: DetachDoor = (argv, ctx) => {
    const left = calls.bound(Infinity);
    if (left === null) return { rc: null, out: 'tick budget spent — revive not started' };
    return startWithReadback(argv, ctx.tickFile, { readbackMs: Math.min(io.readbackMs ?? m0.revival.readback_sec * 1000, left), mtimeMs,
      start: (a) => io.start(a, join(io.root, 'elan/organs/op/revive', `${ctx.address.toLowerCase()}.log`)) });
  };
  const fedKpi = () => calls.json(['fed', 'kpi', '--json'], 60_000) as ReturnType<LiveFactsPorts['fedKpi']>; // not-policy: one read call bound
  const tuis = () => tuisFromPanes(((json(['side', 'ls', '--json', '--local']) as { panes?: Record<string, unknown>[] } | null)?.panes ?? []), io.nowMs);
  const openCells = (ids: readonly string[]) => {
    const items = (json(['release', 'checklist', 'list', '--json']) as { items?: { id?: string; status?: string }[] } | null)?.items ?? [];
    return ids.filter(id => items.some(x => x.id === id && x.status !== 'green'));
  };
  const replies = (msgId: number) => ((json(['msg', 'list', '--thread', String(msgId), '--json']) as { id?: number; body?: string; createdAt?: string }[] | null) ?? [])
    .filter(r => r.id !== msgId).map(r => ({ body: String(r.body ?? ''), atMs: Date.parse(String(r.createdAt ?? '')) || 0 }));
  const hqCauses = (m: Mandate) => readHqCauses(m, tuis(), { hqRoot: io.hqRoot, ps: () => { const ms = calls.bound(10_000); return ms === null ? null : io.ps(ms); } }); // not-policy: one probe bound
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
  const ports: LiveFactsPorts = { fedKpi, tuis, openCells, replies, hqCauses, ...(io.loadPerCpu ? { loadPerCpu: io.loadPerCpu } : {}) };
  // a flow-audit init failure (policy · import) is the tick row's flow.error — never the CEO tick's death (#48678 r1 C5)
  const flow = await liveFlowPorts(io, calls).catch((e: unknown) => ({ facts: (): never => { throw e; }, ports: {} as Record<string, ActPort> }));
  return { calls, door: calls.run, detach, ports, noReader, decide, mandate: m0, flow };
}

/** OP-ELAN-IDLE-HAND-AUDIT: the flow audit's live facts ⊕ act ports — every read bounded by the tick deadline · a failed read = null
 *  (unmeasured · never a guessed violation). */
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
    const phase = calls.json(['phase', 'show', '--json']) as { active?: { targets?: { landsPerHour?: unknown } } | null } | null;
    const t = phase?.active?.targets?.landsPerHour;
    const wn = join(io.root, 'steward', 'work-next.jsonl');
    const installed = installJsonCommit(defaultInstallRoot());
    const ms = calls.bound(15_000); // not-policy: one git read bound
    const log = installed && ms !== null ? git(join(io.hqRoot, 'repo.git'), mergeLogArgs(installed, new Date(io.nowMs - p.install.window_h * 3_600_000).toISOString()), ms) : null; // not-policy: unit conversion
    return {
      landsPerHour, phaseLandTarget: typeof t === 'number' && Number.isFinite(t) ? t : null,
      refusalTop: (readAudits(io.root).at(-1)?.top ?? []).map(x => ({ class: x.id, count: x.count })),
      idleSeats: idleSeatsFromCensus(calls.json(['work', 'workers', '--json'])),
      claims: (() => { try { return existsSync(wn) ? claimsFromWorkNext(readTailRows(wn, 1 << 20)) : null; } catch { return null; } })(), // not-policy: tail bytes · unread = null (idle unmeasured)
      uninstalled: log === null ? null : parseMergeLog(log),
    };
  };
  const ports: Record<string, ActPort> = {
    [p.idle.fallback.door]: { run: (_d, item) => { const r = claimForHandLive(item.id, { by: p.from, nowMs: io.nowMs }); return r.ok ? true : { ok: false, detail: `${r.reason} ${r.line}`, transient: r.reason === 'error' }; } },
    [p.install.door]: { run: (_d, item) => { const r = calls.run(['loop', 'trigger', 'emit', 'rail.now', '--data', `actor=${p.from}`, `why=${item.why}`, `expected_sha=${item.id}`, '--json']); return r.rc === 0 ? true : { ok: false, detail: `rc=${r.rc} ${r.out}`, transient: r.rc === null }; } },
  };
  return { facts, ports };
}

if (import.meta.main && process.argv[2] === 'verify') {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const m = loadMandate(undefined, opKnobs(effectiveInstanceRoot()));
  console.log(JSON.stringify(verifyTick(effectiveInstanceRoot(), m, Date.now(), m.order_due_min)));
} else if (import.meta.main) {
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
