// HQ-LOAD-WATCH-HEALS — the relief organ on the machine that runs it. HQ is not among the pulse's probes, so five watches saw a 5-minute load of
// 60 to 90 on 18 cores and none took anything off (12-27).
// The state machine is the organ's own (./index.ts: sustain · certain orphans · before and after · release on recovery). HQ gets another «drain»:
//   rest = heavy housekeeping starts again only after a long gap · space = reports and counts start again only after a gap. Two allow lists.
//   One step at a time, judged once by the 5-minute load: a step that did not help is taken back.
// New code goals need no step: on an HQ this busy the batch policy counts no local slot, so they go to other machines already.
// Every hold carries `until`: a guardian that stops renewing gives everything back by itself.
// Seen: loop-agents/guardian/hq-load-relief.json (origins, steps) and the organ's ledger · hand-over: one card to OP with the origins.
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { parseReliefPolicy, PROC_TABLE_CMD, runHostLoadRelief, type ReliefPolicy, type ReliefPorts, type ReliefResult, type ReliefState } from './index.js';
import { reliefHome, reliefPolicyPath, RELIEF_POLICY_FILE } from './paths.js';

const STEPS = ['rest', 'space'] as const;
export type HqStep = typeof STEPS[number];
export interface HqReliefPolicy {
  readonly relief: ReliefPolicy;
  readonly measureFrom: number; readonly sampleCount: number; readonly sampleGapMs: number; readonly originsTop: number; readonly originsFreshMin: number;
  readonly judgeAfterMin: number; readonly helpedDrop: number; readonly retryAfterMin: number; readonly cardAfterMin: number; readonly cardEveryMin: number;
  readonly steps: Readonly<Record<HqStep, { readonly gapMin: number; readonly graphs: readonly string[] }>>;
}

export function parseHqReliefPolicy(doc: unknown): HqReliefPolicy {
  const all = (doc ?? {}) as Record<string, unknown>;
  const o = (all.hq ?? {}) as Record<string, unknown>;
  const n = (key: string): number => {
    const v = o[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`host-load-relief: hq.${key} must be a positive number`);
    return v;
  };
  const step = (id: HqStep, gapMin: number): { gapMin: number; graphs: string[] } => {
    const graphs = o[`${id}_graphs`];
    if (!Array.isArray(graphs) || graphs.some(g => typeof g !== 'string' || !/^[a-z0-9.-]{4,}\*?$/u.test(g))) throw new Error(`host-load-relief: hq.${id}_graphs must list trigger ids (a * only at the end)`);
    return { gapMin, graphs: graphs as string[] };
  };
  const relief = parseReliefPolicy({ ...all, over_load_per_cpu: n('over_load5_per_cpu'), recover_load_per_cpu: n('recover_load5_per_cpu'), sustain_min: n('sustain_min'),
    drain_hold_min: n('hold_min') });
  return {
    relief: { ...relief, humanCardMinCpu: Number.POSITIVE_INFINITY }, // the card with the origins below stands for the card with single processes
    measureFrom: n('measure_from_per_cpu'), sampleCount: Math.max(2, Math.floor(n('sample_count'))), sampleGapMs: n('sample_gap_ms'), originsTop: Math.floor(n('origins_top')),
    originsFreshMin: n('origins_fresh_min'), judgeAfterMin: n('judge_after_min'), helpedDrop: n('helped_drop'), retryAfterMin: n('retry_after_min'),
    cardAfterMin: n('card_after_min'), cardEveryMin: n('card_every_min'), steps: { rest: step('rest', n('rest_gap_min')), space: step('space', n('space_gap_min')) },
  };
}
export const loadHqReliefPolicy = (path = reliefPolicyPath()): HqReliefPolicy => {
  const { withOpsValues } = require('../ops-values/live.js') as typeof import('../ops-values/live.js');
  return parseHqReliefPolicy(withOpsValues(RELIEF_POLICY_FILE, parse(readFileSync(path, 'utf8'))));
};
export const maySpace = (list: readonly string[], graph: string): boolean => list.some(g => (g.endsWith('*') ? graph.startsWith(g.slice(0, -1)) : g === graph));

// ── where the load comes from ───────────────────────────────────────────────────────────────────────────────────────────
export interface HqOrigin { readonly name: string; readonly cpuSec: number; readonly starts: number }
interface Row { readonly ppid: number; readonly sec: number; readonly cmd: string }
const ORIGIN_PS = 'ps -axww -o pid=,ppid=,time=,command=';

function rowsOf(text: string): Map<number, Row> {
  const out = new Map<number, Row>();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(.+)$/u.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), sec: Number(m[3] ?? 0) * 86_400 + m[4]!.split(':').reduce((t, p) => t * 60 + Number(p), 0), cmd: m[5]! }); // not-policy: unit conversion
  }
  return out;
}

const base = (path: string): string => path.split('/').pop()!.slice(0, 40);
/** A process by its program, or its script and the command words after elanous.mjs. Never another argument: one may hold a secret. */
function plainName(cmd: string): string {
  const words = cmd.trim().split(/\s+/u);
  const at = words.findIndex((w, i) => i > 0 && /\.(?:ts|mjs|js|py|sh)$/u.test(w));
  if (at < 0) return base(words[0]!);
  const said: string[] = [];
  if (words[at]!.endsWith('elanous.mjs')) for (let i = at + 1; i < words.length && said.length < 2; i++) {
    if (words[i]!.startsWith('-')) { i++; continue; }
    if (!/^[a-z][a-z-]{1,24}$/u.test(words[i]!)) break;
    said.push(words[i]!);
  }
  return [base(words[at]!), ...said].join(' ');
}
/** The origin of a process: its nearest ancestor that is a trigger run, a loop agent or a pane; else the topmost process above it. */
function originOf(pid: number, rows: ReadonlyMap<number, Row>, graphOf: (runId: string) => string | null): string {
  let last = 'gone', at = pid;
  for (let i = 0; i < 64 && at > 1; i++) { // not-policy: a loop in a torn table ends
    const row = rows.get(at);
    if (!row) break;
    const run = /\bloop trigger run-launch ([0-9a-f-]{8,})/u.exec(row.cmd)?.[1];
    if (run) return `trigger ${graphOf(run) ?? 'unknown'}`;
    const agent = /\bloop agent ([a-z0-9-]+)/u.exec(row.cmd)?.[1];
    if (agent) return `agent ${agent}`;
    const pane = /holder-main\.ts\b.*?--title (.+?)(?= --|$)/u.exec(row.cmd)?.[1];
    if (pane) return `session ${pane.slice(0, 40)}`;
    last = plainName(row.cmd); at = row.ppid;
  }
  return last;
}
/** Origins over several process tables: CPU seconds used and processes first seen between the first table and the last. null = a table was unread. */
export function measureOrigins(tables: readonly (string | null)[], graphOf: (runId: string) => string | null, top: number): HqOrigin[] | null {
  const seen = tables.map(t => (t === null ? new Map<number, Row>() : rowsOf(t)));
  if (seen.length < 2 || seen.some(t => !t.size)) return null;
  const sum = new Map<string, { cpuSec: number; starts: number }>();
  for (let i = 1; i < seen.length; i++) for (const [pid, row] of seen[i]!) {
    const old = seen[i - 1]!.get(pid), same = !!old && old.cmd === row.cmd && old.sec <= row.sec;
    const used = row.sec - (same ? old!.sec : 0);
    if (same && used <= 0) continue;
    const name = originOf(pid, seen[i]!, graphOf), t = sum.get(name) ?? { cpuSec: 0, starts: 0 };
    sum.set(name, { cpuSec: t.cpuSec + used, starts: t.starts + (same ? 0 : 1) });
  }
  return [...sum].map(([name, t]) => ({ name, cpuSec: Math.round(t.cpuSec * 10) / 10, starts: t.starts }))
    .sort((a, b) => b.cpuSec - a.cpuSec || b.starts - a.starts || a.name.localeCompare(b.name)).slice(0, top);
}
export const originLine = (o: HqOrigin): string => `${o.name} ${o.cpuSec}s cpu ${o.starts} starts`;

// ── state and what the consumers read ───────────────────────────────────────────────────────────────────────────────────
interface HqAct { readonly step: HqStep; readonly at: string; readonly before: number; readonly until: string; readonly helped?: true; readonly graphs: readonly string[]; readonly gapMin: number }
interface HqReliefState {
  readonly relief: ReliefState; readonly acts: readonly HqAct[]; readonly retryAt: Partial<Record<HqStep, string>>;
  readonly origins?: { readonly at: string; readonly until: string; readonly sec: number; readonly rows: readonly HqOrigin[] }; readonly cardAt?: string;
}
const EMPTY: HqReliefState = { relief: { hosts: {} }, acts: [], retryAt: {} };
export const hqReliefStatePath = (stateRoot: string): string => join(reliefHome(stateRoot), 'hq-load-relief.json');
export function readHqReliefState(stateRoot: string): HqReliefState {
  try {
    const s = JSON.parse(readFileSync(hqReliefStatePath(stateRoot), 'utf8')) as HqReliefState;
    return s?.relief && typeof s.relief.hosts === 'object' && Array.isArray(s.acts) && s.retryAt ? s : EMPTY;
  } catch { return EMPTY; }
}
function writeState(stateRoot: string, s: HqReliefState): void {
  const p = hqReliefStatePath(stateRoot), t = `${p}.${process.pid}.tmp`;
  mkdirSync(dirname(p), { recursive: true }); writeFileSync(t, JSON.stringify(s)); renameSync(t, p);
}
/** What holds on HQ now. No file, a broken one or a hold past its time = nothing holds. */
export function readHqRelief(stateRoot: string | undefined, nowMs: number): { readonly spacedMs: ReadonlyMap<string, number>; readonly origins: readonly HqOrigin[] } {
  const s = stateRoot ? readHqReliefState(stateRoot) : EMPTY;
  const live = s.acts.filter(a => Date.parse(a.until) > nowMs);
  return { origins: s.origins && Date.parse(s.origins.until) > nowMs ? s.origins.rows : [],
    spacedMs: new Map(live.flatMap(a => a.graphs.map(g => [g, a.gapMin * 60_000] as const))) }; // not-policy: unit conversion
}

// ── one pass ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface HqReliefPorts {
  /** the 5-minute load and the cores · null = unread */
  readonly load: () => { readonly load5: number; readonly ncpu: number } | null;
  readonly table: () => string | null;
  readonly sleep: (ms: number) => void;
  readonly graphOf: (runId: string) => string | null;
  /** the triggers started since then, the most often started first */
  readonly started: (sinceMs: number) => readonly string[];
  readonly organ: Pick<ReliefPorts, 'observe' | 'registry' | 'kill' | 'card' | 'record'>;
}

export function runHqLoadRelief(input: { readonly stateRoot: string; readonly host: string; readonly nowMs: number; readonly policy: HqReliefPolicy;
  readonly self?: ReadonlySet<number> }, ports: HqReliefPorts): ReliefResult {
  const { policy, nowMs, host, stateRoot } = input;
  const p = policy.relief, at = new Date(nowMs).toISOString();
  const later = (min: number): string => new Date(nowMs + min * 60_000).toISOString(); // not-policy: unit conversion
  const age = (iso: string | null | undefined): number => (iso ? (nowMs - Date.parse(iso)) / 60_000 : Number.POSITIVE_INFINITY); // not-policy: unit conversion
  let s = readHqReliefState(stateRoot);
  const load = ports.load(), load5 = load ? Math.round(load.load5 * 100) / 100 : null, ratio = load ? load.load5 / load.ncpu : null;
  const row = (action: 'hq-step' | 'hq-undo' | 'observe-failed' | 'human-card', ok: boolean, line: string, more: { before?: number; after?: number; facts?: Record<string, unknown> } = {}): void => {
    try { ports.organ.record({ at, kind: 'host-load-act', host, action, ok, load1: load5, ncpu: load?.ncpu ?? null, ratio: ratio === null ? null : Math.round(ratio * 1000) / 1000, line, ...more }); }
    catch { /* the ledger is observation */ }
  };

  // where the load comes from: from the line on at which the OP tick asks for it
  let measured = load !== null;
  if (!load) row('observe-failed', false, 'load unreadable: nothing done on HQ this pulse');
  if (ratio !== null && ratio >= policy.measureFrom) {
    const tables: (string | null)[] = [];
    for (let i = 0; i < policy.sampleCount; i++) {
      if (i) ports.sleep(policy.sampleGapMs); // short processes are only seen when the table is read several times
      tables.push(ports.table());
    }
    const rows = measureOrigins(tables, ports.graphOf, policy.originsTop);
    if (rows) s = { ...s, origins: { at, until: later(policy.originsFreshMin), sec: Math.round((policy.sampleCount - 1) * policy.sampleGapMs / 1000), rows } }; // not-policy: unit conversion
    else { measured = false; row('observe-failed', false, 'process table unreadable: nothing done on HQ this pulse'); }
  }
  const drop = (act: HqAct): number => (act.before > 0 ? 1 - load5! / act.before : 0);
  const say = (act: HqAct): string => `${act.step}: ${act.graphs.length} triggers wait ${act.gapMin} min between starts: ${act.graphs.join(' ')}`;

  /** Renew what helps, take back what did not, then take one more step while HQ is over its line. */
  const relieve = (): { ok: boolean; line: string } => {
    const lines: string[] = [];
    let retryAt = s.retryAt;
    const listed = (step: HqStep): string[] => ports.started(nowMs - policy.steps[step].gapMin * 60_000).filter(g => maySpace(policy.steps[step].graphs, g)); // not-policy: unit conversion
    const acts = s.acts.filter(a => Date.parse(a.until) > nowMs).flatMap((act): HqAct[] => {
      // a listed trigger that starts for the first time while the step holds joins it
      const renewed = { ...act, until: later(p.drainHoldMin), graphs: [...new Set([...act.graphs, ...listed(act.step)])] };
      if (act.helped || age(act.at) < policy.judgeAfterMin) return [renewed];
      const helped = drop(act) >= policy.helpedDrop, facts = { step: act.step }, moved = `load ${act.before} → ${load5}`;
      row(helped ? 'hq-step' : 'hq-undo', true, `${act.step} ${helped ? `helped (${moved}): kept` : `did not help (${moved}): taken back`}`, { before: act.before, after: load5!, facts });
      if (helped) return [{ ...renewed, helped: true }];
      retryAt = { ...retryAt, [act.step]: later(policy.retryAfterMin) };
      lines.push(`${act.step} taken back`);
      return [];
    });
    // one step at a time, or nobody could tell which one helped
    if (ratio! > p.overLoadPerCpu && acts.every(a => a.helped)) {
      const next = STEPS.filter(id => !acts.some(a => a.step === id) && Date.parse(retryAt[id] ?? at) <= nowMs).map((step): HqAct =>
        ({ step, at, before: load5!, until: later(p.drainHoldMin), gapMin: policy.steps[step].gapMin, graphs: listed(step) })).find(act => act.graphs.length);
      if (next) {
        acts.push(next); lines.push(say(next));
        row('hq-step', true, say(next), { before: load5!, facts: { step: next.step, graphs: next.graphs, origins: s.origins?.rows } });
      }
    }
    s = { ...s, acts, retryAt };
    return acts.length || ratio! <= p.overLoadPerCpu ? { ok: true, line: lines.join(' · ') || `HQ holds ${acts.map(a => a.step).join(' and ') || 'nothing'}` } : { ok: false, line: [...lines, 'nothing more to take off HQ now'].join(' · ') };
  };
  const giveBack = (): { ok: boolean; line: string } => {
    const held = s.acts.map(a => a.step).join(' and ') || 'nothing held';
    s = { ...s, acts: [] };
    return { ok: true, line: `HQ is under its line: ${held}, given back` };
  };

  const { loadKillerPolicy } = require('../immune/t-killer.js') as typeof import('../immune/t-killer.js');
  const { killer, treg } = loadKillerPolicy();
  const res = runHostLoadRelief({ hosts: [{ host, reachable: measured, load1: load?.load5 ?? null, ncpu: load?.ncpu ?? null }], state: s.relief, policy: p, nowMs, treg,
    tolerance: [...killer.killer.tolerance_classes, ...p.neverReap], self: new Map([[host, input.self ?? new Set<number>()]]) }, { ...ports.organ, drain: relieve, release: giveBack });

  const over = age(res.state.hosts[host]?.overSince);
  if (res.hosts[0]?.status === 'sustained' && p.enabled && over >= policy.cardAfterMin && age(s.cardAt) >= policy.cardEveryMin) {
    const done = s.acts.map(say).join(' · ') || 'nothing on the two lists runs often enough to space out';
    const from = (s.origins?.rows ?? []).map(originLine).join(' · ') || 'unread';
    const body = `[Guardian · HQ load] 5-minute load ${load5} on ${load!.ncpu} cores for ${Math.round(over)} min. Done: ${done}. Largest origins in ${s.origins?.sec ?? 0}s: ${from}. `
      + 'Scripts and sessions belong to their owners: ask the owner of the largest one to run it elsewhere or less often.';
    let id: number | string | null = null;
    try { id = ports.organ.card(`hq-load-origins:${at.slice(0, 16)}`, body); } catch { /* said in the row; the next pulse asks again */ }
    row('human-card', id !== null, id !== null ? `card ${id}` : 'card not written');
    if (id !== null) s = { ...s, cardAt: at };
  }
  writeState(stateRoot, { ...s, relief: res.state });
  return res;
}

/** The guardian's live pass on HQ. `ports` and `policy` = scenes replace a boundary. */
export function runHqLoadReliefLive(opts: { readonly stateRoot: string; readonly host: string; readonly nowMs: number;
  readonly post: (key: string, body: string) => number | string | null; readonly ports?: Partial<HqReliefPorts>; readonly policy?: HqReliefPolicy }): ReliefResult {
  const { shortHost, runShell, readLocalRegistry } = require('../reap/index.js') as typeof import('../reap/index.js');
  const { liveReliefPorts } = require('./live.js') as typeof import('./live.js');
  const me = shortHost(), policy = opts.policy ?? loadHqReliefPolicy();
  const organ = liveReliefPorts({ stateRoot: opts.stateRoot, resRoot: null, stages: [], localHost: me, nowMs: opts.nowMs, post: opts.post });
  const file = join(opts.stateRoot, 'graph-trigger-registry.db');
  const db: Database | null = existsSync(file) ? new (require('bun:sqlite') as typeof import('bun:sqlite')).Database(file, { readonly: true }) : null;
  const shell = (cmd: string): string | null => { const r = runShell(me, cmd); return r.ok ? r.out : null; };
  try {
    return runHqLoadRelief({ stateRoot: opts.stateRoot, host: opts.host, nowMs: opts.nowMs, policy, self: new Set([process.pid, process.ppid]) }, {
      load: () => { const load5 = loadavg()[1], ncpu = cpus().length; return typeof load5 === 'number' && Number.isFinite(load5) && ncpu > 0 ? { load5, ncpu } : null; },
      table: () => shell(ORIGIN_PS),
      sleep: ms => { Bun.sleepSync(ms); }, // wait: between two process tables, ten seconds in all
      graphOf: id => (db?.query('SELECT graph_id AS g FROM graph_trigger_launches WHERE run_id = ?').get(id) as { g: string } | null)?.g ?? null,
      started: since => ((db?.query('SELECT graph_id AS g FROM graph_trigger_launches WHERE started_at > ? GROUP BY graph_id ORDER BY COUNT(*) DESC, graph_id').all(new Date(since).toISOString()) ?? []) as { g: string }[]).map(r => r.g),
      organ: { observe: () => shell(PROC_TABLE_CMD), registry: () => readLocalRegistry(opts.stateRoot), kill: (_, c) => organ.kill(me, c), card: organ.card, record: organ.record },
      ...opts.ports,
    });
  } finally { db?.close(); }
}
