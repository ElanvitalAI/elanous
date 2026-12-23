// ORGAN-REVIVE-VERIFY-ESCALATE: spawn receipts are not recovery. The CEO ledger owns each outage until a fresh tick lands.
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { parseRunTimeoutPolicy } from '../../loops/trigger-launch.js';
import { triggerRegistryPath } from '../../loops/trigger-ledger-read.js';
import { wakePeriod } from '../../loop-agent/v3/agent-yaml-values.js';
import { readHeldTick, type TickHolder } from '../tick-lock/locked-tick.js';
import type { CeoTickRow, Mandate } from './index.js';
import type { DetachDoor, Door } from './live.js';

const REPO = join(import.meta.dir, '../../..');
const MIN = 60_000; // not-policy: unit conversion
export interface ReviveRow {
  address: string; argv: readonly string[]; pid: number | null; revived_at: string; tick_file: string | null; tick_at_before: string | null;
  acts?: { argv: readonly string[]; pid: number | null; revived_at: string; tick_file: string | null; tick_at_before: string | null; rc: number | null }[];
  down_since: string; deadline: number; attempts: number; failures: number; verify: 'open' | 'failed' | 'revived';
  reason?: string; detail?: string; holder?: TickHolder; rc?: number | null; exitCode?: number | null;
  handoff?: { to: string; pid: number; startedAt: string; rc: number | null }; escalated?: string;
}
export interface RevivalFacts { timeoutSec: number; cadenceMin: number; holder?: TickHolder; alive: boolean | null; trigger?: string }
export type RevivalProbe = (address: string, row: ReviveRow, nowMs: number) => RevivalFacts;
const json = (p: string): Record<string, unknown> => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return {}; } };
export function tickAt(p: string | null): string | null { const at = p ? json(p).at : null; return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null; }
const fill = (a: readonly string[], v: Record<string, string>) => a.map(s => s.replace(/\{([a-z_]+)\}/gu, (x, k: string) => v[k] ?? x));

export function revivalProbe(root: string, m: Mandate): RevivalProbe {
  const p = parseRunTimeoutPolicy(readFileSync(join(REPO, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
  return (address, row, nowMs) => {
    const agent = m.revival.agents[address]!;
    const trigger = m.revival.triggers?.[address] ?? agent;
    const def = parse(readFileSync(join(REPO, 'graphs/loop-agents', agent, 'agent.yaml'), 'utf8'));
    const wake = (Array.isArray(def.wake) ? def.wake : [def.wake]).find((w: { registered_as: string }) => w?.registered_as === trigger)?.trigger;
    const cadenceMin = wakePeriod(wake?.condition?.max_wait_min) ?? Number(/^\*\/(\d+) /u.exec(wake?.cron ?? '')?.[1] ?? m.revival.tick_every_min);
    let alive: boolean | null = null;
    if (row.pid) { try { process.kill(row.pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'ESRCH' ? false : null; } }
    let fire: string | undefined; let db: Database | undefined;
    try {
      db = new Database(triggerRegistryPath(root), { readonly: true });
      const r = db.query<{ status: string; error: string | null }, [string, string, string]>(`SELECT status, error FROM graph_trigger_fires
        WHERE graph_id = ? AND updated_at >= ? AND updated_at <= ? ORDER BY updated_at DESC LIMIT 1`).get(trigger, row.revived_at, new Date(nowMs).toISOString());
      if (r && /cap-deferred|stale-skipped|deferred: run_concurrency/u.test(`${r.status} ${r.error}`)) fire = `${r.status} ${r.error ?? ''}`;
    } catch { /* absent ledger is unknown, never evidence of starvation */ } finally { db?.close(); }
    return { timeoutSec: p.perGraph[trigger] ?? p.perGraph[`${agent}-agent`] ?? p.defaultSec, cadenceMin,
      holder: readHeldTick(join(root, 'loop-agents', agent), nowMs), alive, ...(fire ? { trigger: fire } : {}) };
  };
}
/** ORGAN-RUNNING-NOT-DOWN: a tick file is written at the end of a tick, so a long tick looks dead from the outside. On 12-22 OP
 *  reported RUN-DOCTOR «down again» 27 s into a 137 s tick. The held tick lock says it runs; past its run timeout it counts as down. */
export function tickRunning(root: string, m: Mandate, address: string, nowMs: number): boolean {
  const file = m.inputs.elan_reports?.elans?.[address];
  const holder = file ? readHeldTick(dirname(join(root, 'loop-agents', file)), nowMs) : undefined;
  if (!holder) return false;
  const p = parseRunTimeoutPolicy(readFileSync(join(REPO, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
  const agent = m.revival.agents[address] ?? '';
  return holder.ageSec <= (p.perGraph[m.revival.triggers?.[address] ?? agent] ?? p.perGraph[`${agent}-agent`] ?? p.defaultSec);
}
/** Null policy = twice the target cadence, bounded by its actual run timeout. Explicit values are clamped at read time too. */
export function verifyMinutes(m: Mandate, f: RevivalFacts): number {
  const n = m.revival.verify_within_min;
  return Math.min(f.timeoutSec / 60, Math.max(1, typeof n === 'number' && Number.isFinite(n) ? n : 2 * f.cadenceMin));
}

export async function verifyRevivals(o: { root: string; nowMs: number; m: Mandate; prev: readonly CeoTickRow[]; row: CeoTickRow;
  door: Door; detach?: DetachDoor; probe?: RevivalProbe; audit: Record<string, string> }) {
  const { m, nowMs, row, door } = o;
  const probe = o.probe ?? revivalProbe(o.root, m);
  const states = structuredClone(o.prev.at(-1)?.reviveRows ?? []);
  const cards: NonNullable<CeoTickRow['flapCards']>[number][] = [];
  const at = new Date(nowMs).toISOString();
  const requested = row.heal?.revive ?? [];
  const spawn = async (r: ReviveRow, argv: readonly string[], f: RevivalFacts) => {
    r.argv = argv; r.revived_at = at; r.tick_at_before = tickAt(r.tick_file); r.attempts++; r.deadline = nowMs + verifyMinutes(m, f) * MIN;
    const result: Awaited<ReturnType<DetachDoor>> = o.detach ? await o.detach(argv, { address: r.address, tickFile: r.tick_file }) : door(argv);
    r.pid = 'pid' in result ? result.pid ?? null : null; r.rc = result.rc;
    r.exitCode = 'exitCode' in result ? result.exitCode : result.rc !== 0 ? result.rc : undefined;
    r.detail = result.out;
    (r.acts ??= []).push({ argv, pid: r.pid, revived_at: at, tick_file: r.tick_file, tick_at_before: r.tick_at_before, rc: result.rc });
  };
  const handoff = (r: ReviveRow, h: TickHolder) => {
    if (r.handoff?.pid === h.pid && r.handoff.startedAt === h.startedAt && r.handoff.rc === 0) return;
    const a = fill(m.doors['revive-stuck']!, { from: m.from, to: m.revival.stuck_owner!, body: `${r.address}: holder age ${h.ageSec}s; started ${h.startedAt}; tick file ${r.tick_file}`, pid: String(h.pid) });
    r.handoff = { to: m.revival.stuck_owner!, pid: h.pid, startedAt: h.startedAt, rc: door(a).rc };
  };
  for (const r of states) {
    if (r.verify === 'revived') continue;
    const beat = tickAt(r.tick_file);
    if (beat && Date.parse(beat) > Date.parse(r.revived_at) && Date.parse(beat) <= nowMs) { r.verify = 'revived'; continue; }
    const f = probe(r.address, r, nowMs);
    const stale = f.holder && f.holder.ageSec > f.timeoutSec;
    if (!stale && (f.holder || nowMs < r.deadline)) continue; // it holds its tick lock within the limit: working, so no failure, restart or card yet
    r.verify = 'failed'; r.failures++; r.holder = f.holder;
    r.reason = stale ? 'stale-holder' : f.trigger ? 'trigger-starved' : r.exitCode !== undefined || f.alive === false ? 'child-exited'
      : f.alive && nowMs - Date.parse(r.revived_at) > f.timeoutSec * 1000 ? 'child-timeout' : 'tick-not-advanced';
    r.detail = stale ? `holder pid ${f.holder!.pid} age ${f.holder!.ageSec}s > run timeout ${f.timeoutSec}s`
      : f.trigger ?? (r.reason === 'child-exited' ? `child pid ${r.pid ?? 'unknown'} exited rc ${r.exitCode ?? 'unknown'}` : `tick at ${beat ?? 'unreadable'}; child alive ${f.alive}`);
    if (stale) handoff(r, f.holder!);
    if (r.failures === 1) {
      // Stale holders climb to the doctor directly; never spawn a second tick against the same lock.
      const next = m.revival.revive_ladder?.[1];
      if (!stale && next) await spawn(r, fill(next, { agent: m.revival.agents[r.address]!, trigger: m.revival.triggers?.[r.address] ?? m.revival.agents[r.address]! }), f);
      continue;
    }
    r.escalated = r.reason;
    const body = `P0 ${r.address}; down ${Math.floor((nowMs - Date.parse(r.down_since)) / MIN)} minutes; revive attempts ${r.attempts}; ${r.reason}: ${r.detail}; holder pid ${f.holder?.pid ?? 'unknown'} age ${f.holder?.ageSec ?? 'unknown'}s`;
    for (const [target, template] of [[m.from, m.doors['flap-card']!], ['CEO', m.doors['crown-card']!]] as const) {
      const key = `revive:${r.address}:${r.down_since}:${r.reason}:${target}`;
      if (!o.prev.some(p => p.flapCards?.some(c => c.key === key && c.sent))) cards.push({ key, revived_at: r.revived_at,
        argv: fill(template, { from: m.from, to: target, body }) });
    }
  }
  await Promise.all(requested.map(async ({ address, argv }) => {
    if (o.audit[address] || states.some(r => r.address === address && r.verify !== 'revived')) return;
    // Keep a completed episode until the next actual outage, not merely a stale mtime on a fresh report.
    const tick_file = m.inputs.elan_reports?.elans?.[address];
    const file = tick_file ? join(o.root, 'loop-agents', tick_file) : null;
    const before = tickAt(file);
    const prior = states.find(r => r.address === address);
    if (prior && before && nowMs - Date.parse(before) <= (m.inputs.elan_reports?.fresh_min_by_elan?.[address] ?? m.inputs.elan_reports!.fresh_min) * MIN) return;
    if (prior) states.splice(states.indexOf(prior), 1);
    const r: ReviveRow = { address, argv, pid: null, revived_at: at, tick_file: file, tick_at_before: before, down_since: before ?? at,
      deadline: nowMs, attempts: 0, failures: 0, verify: 'open' };
    const f = probe(address, r, nowMs);
    r.deadline = nowMs + verifyMinutes(m, f) * MIN;
    if (f.holder && f.holder.ageSec > f.timeoutSec) { r.reason = 'stale-holder'; r.holder = f.holder; handoff(r, f.holder); }
    else await spawn(r, argv, f);
    states.push(r);
  }));
  const fault = requested.find(r => o.audit[r.address]);
  const failedAct = states.find(r => r.verify !== 'revived' && r.rc !== undefined && r.rc !== 0);
  return { reviveRows: states, cards, rc: fault ? 2 : states.some(r => r.verify === 'failed') ? 1 : failedAct ? failedAct.rc : 0,
    out: fault ? `revive-map ${fault.address}: ${o.audit[fault.address]}` : states.map(r => `${r.address} ${r.verify}${r.reason ? ':' + r.reason : ''}`).join(' · ') };
}
