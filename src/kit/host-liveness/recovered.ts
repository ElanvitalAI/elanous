// HOST-RECOVERED-TRIGGER (0.4.18 P1 · 대표 12-16 «기기(mbpo 등)가 돌아오면 통합관제에 트리거되는 것 구현돼 있나?»).
//
// S: the guardian's health tick (observations.ts) already lifts a host down → ready when ssh ⊕ tailnet answer again, and
//    host-liveness-absent.yaml wakes the guardian when the sweep goes silent — the «gone» half is wired.
// C: nothing consumed the «back» half: the recovery was one registry write and one cognition row, so a machine that came back
//    after hours (a laptop on a trip, a VM host on another network) woke nobody, and the experiments waiting for it (a VM probe,
//    a clean install) waited for a person to remember them.
// Q: how does «it is back» reach the control room once per return, and start what was waiting — without a host list in code,
//    without running anything on a person's own machine they did not allow?
// A: producer — every applied down → ready transition of the tick becomes one `host.recovered` trigger event (host · minutes it
//    was down · when it came back), debounced per host (policy `recovered.debounce_min`). Consumer — graphs/triggers/
//    host-liveness-recovered.yaml reads each new event, folds that host's waiting experiments from the world ledger
//    (`world-host-experiment` rows · `eln world host experiment`), starts them only when the host's registry tags carry the run
//    tag (policy `recovered.run_tag`), records one start row per experiment (the wait is consumed) and posts one control line.
//    Recipes are the policy's allowlist (`recovered.recipes` · `eln` arguments); a ledger row only names one.
//
// 세 얼굴 — 관측: `{stateRoot}/host-registry/recovered/last.json` (the consumer's report) ⊕ `world-host-experiment` rows ⊕ the
//   trigger event ledger · 판단 근거: the policy block (debounce · run tag · recipe allowlist · per-event cap) · 수복과 인계: a
//   failed launch is a `start` row with ok:false (the wait is kept) and a fail outcome for the graph's verify; a held experiment
//   stays waiting for the next recovery; the control line names every case.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { HostHealthTransition, HostObservationPolicy } from './observations.js';
import type { WorldHostExperimentEvent } from '../../resource-ledger/world-ledger-events.js';

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/host-liveness.yaml');

export interface RecoveredRecipe { readonly args: readonly string[]; readonly purpose: string }
export interface RecoveredPolicy {
  readonly topic: string;
  readonly debounceMin: number;
  readonly runTag: string;
  readonly maxExperimentsPerEvent: number;
  readonly notify: { readonly from: string; readonly to: string; readonly kind: string; readonly intent: string };
  readonly recipes: Readonly<Record<string, RecoveredRecipe>>;
}

const RECIPE_ID = /^[a-z0-9][\w-]{0,79}$/u;
const HOST = /^[A-Za-z0-9][\w.-]{0,199}$/u;

/** Fail-closed: the `recovered:` block of graphs/policies/host-liveness.yaml. */
export function loadRecoveredPolicy(path = DEFAULT_POLICY_PATH): RecoveredPolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as { recovered?: Record<string, unknown> } | null;
  const r = doc?.recovered;
  if (!r || typeof r !== 'object') throw new Error(`host-liveness policy ${path}: recovered block missing`);
  const s = (v: unknown, f: string) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`host-liveness recovered.${f}: string required`); return v.trim(); };
  const n = (v: unknown, f: string, min: number) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`host-liveness recovered.${f}: number ≥ ${min} required`); return v; };
  const nt = (r.notify ?? {}) as Record<string, unknown>;
  const recipes: Record<string, RecoveredRecipe> = {};
  for (const [id, v] of Object.entries((r.recipes ?? {}) as Record<string, unknown>)) {
    if (!RECIPE_ID.test(id)) throw new Error(`host-liveness recovered.recipes: bad id «${id}»`);
    const rec = (v ?? {}) as { args?: unknown; purpose?: unknown };
    if (!Array.isArray(rec.args) || !rec.args.length || !rec.args.every(a => typeof a === 'string' && a.length > 0 && a.length <= 200)) throw new Error(`host-liveness recovered.recipes.${id}.args: non-empty string list required`);
    // #46998 r1 m2: a recipe that does not name the recovered host would run the same thing whichever host came back
    if (!(rec.args as string[]).some(a => a.includes('{host}'))) throw new Error(`host-liveness recovered.recipes.${id}.args: must pass the recovered host ({host})`);
    recipes[id] = { args: rec.args as string[], purpose: s(rec.purpose, `recipes.${id}.purpose`) };
  }
  return {
    topic: s(r.topic, 'topic'), debounceMin: n(r.debounce_min, 'debounce_min', 0), runTag: s(r.run_tag, 'run_tag'),
    maxExperimentsPerEvent: n(r.max_experiments_per_event, 'max_experiments_per_event', 1),
    notify: { from: s(nt.from, 'notify.from'), to: s(nt.to, 'notify.to'), kind: s(nt.kind, 'notify.kind'), intent: s(nt.intent, 'notify.intent') },
    recipes,
  };
}

// ── producer ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RecoveredCandidate { readonly host: string; readonly downSince: string | null; readonly downMin: number | null; readonly recoveredAt: string }

/** Pure: when did this host last go down? The newest guardian `host-health:<host>:down:` cognition row that acted. */
export function downSinceOf(events: readonly { event: string }[], host: string, downHealth: string): string | null {
  const prefix = `host-health:${host}:${downHealth}:`;
  let best: string | null = null;
  for (const e of events) {
    if (e.event !== 'world-host-cognition') continue;
    const c = e as unknown as { host: string; changeKey: string; at: string; result: string };
    if (c.host === host && c.result === 'acted' && String(c.changeKey).startsWith(prefix) && (!best || Date.parse(c.at) > Date.parse(best))) best = c.at;
  }
  return best;
}

/** Pure: the tick's applied transitions that are a recovery (down → ready) → candidates with the time the host was down. */
export function recoveredCandidates(applied: readonly HostHealthTransition[], events: readonly { event: string }[], obs: Pick<HostObservationPolicy, 'downHealth' | 'readyHealth'>, now: Date): RecoveredCandidate[] {
  return applied.filter(t => t.from === obs.downHealth && t.to === obs.readyHealth).map(t => {
    const since = downSinceOf(events, t.host, obs.downHealth);
    const min = since ? Math.max(0, Math.round((now.getTime() - Date.parse(since)) / 60_000)) : null;
    return { host: t.host, downSince: since, downMin: min, recoveredAt: now.toISOString() };
  });
}

/** Pure: the debounce — a host that emitted within `debounceMin` emits nothing (named in `skipped`). */
export function debounceRecovered(c: readonly RecoveredCandidate[], lastEmitted: Readonly<Record<string, string>>, debounceMin: number, now: Date): { emit: RecoveredCandidate[]; skipped: Array<{ host: string; why: string }> } {
  const emit: RecoveredCandidate[] = []; const skipped: Array<{ host: string; why: string }> = [];
  for (const x of c) {
    const last = lastEmitted[x.host];
    const age = last ? (now.getTime() - Date.parse(last)) / 60_000 : Infinity;
    if (age < debounceMin) skipped.push({ host: x.host, why: `recovered event ${Math.round(age)}m ago (debounce ${debounceMin}m)` });
    else emit.push(x);
  }
  return { emit, skipped };
}

const recoveredDir = (stateRoot: string) => join(stateRoot, 'host-registry', 'recovered');
const readJson = <T>(p: string, f: T): T => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return f; } };
const writeJson = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(v)}\n`); };

export interface EmitDeps {
  readonly now: Date;
  readonly stateRoot: string;
  readonly policy: RecoveredPolicy;
  readonly obs: Pick<HostObservationPolicy, 'downHealth' | 'readyHealth'>;
  readonly events: readonly { event: string }[];
  /** the trigger event door (src/loops/trigger-events.ts appendTriggerEvent) */
  append(topic: string, fields: Record<string, string | number | boolean>): void;
}

interface EmitState { last: Record<string, string>; pending: RecoveredCandidate[] }
const emitStatePath = (stateRoot: string) => join(recoveredDir(stateRoot), 'emitted.json');
export function readEmitState(stateRoot: string): EmitState {
  const v = readJson<Partial<EmitState>>(emitStatePath(stateRoot), {});
  return { last: v.last && typeof v.last === 'object' ? v.last : {}, pending: Array.isArray(v.pending) ? v.pending : [] };
}

/** The tick's producer step (every tick): new recoveries (debounced) join the pending outbox, which is written BEFORE any append,
 *  then every pending recovery is appended as one `host.recovered` event. #46998 r1 m3: the down → ready transition happens once —
 *  an append that fails stays pending and the next tick retries it (no transition needed). */
export function emitRecovered(applied: readonly HostHealthTransition[], d: EmitDeps): { emitted: RecoveredCandidate[]; skipped: Array<{ host: string; why: string }>; pending: string[] } {
  const cands = recoveredCandidates(applied, d.events, d.obs, d.now);
  const st = readEmitState(d.stateRoot);
  if (!cands.length && !st.pending.length) return { emitted: [], skipped: [], pending: [] };
  const { emit, skipped } = debounceRecovered(cands.filter(c => !st.pending.some(p => p.host === c.host)), st.last, d.policy.debounceMin, d.now);
  const pending = [...st.pending, ...emit];
  if (emit.length) writeJson(emitStatePath(d.stateRoot), { last: st.last, pending });
  const emitted: RecoveredCandidate[] = []; const left: RecoveredCandidate[] = [];
  for (const c of pending) {
    try {
      d.append(d.policy.topic, { host: c.host, down_min: c.downMin ?? -1, down_since: c.downSince ?? '', recovered_at: c.recoveredAt });
      st.last[c.host] = c.recoveredAt; emitted.push(c);
    } catch (e) { left.push(c); skipped.push({ host: c.host, why: `event append failed (pending · retried next tick): ${(e as Error).message.slice(0, 120)}` }); }
  }
  writeJson(emitStatePath(d.stateRoot), { last: st.last, pending: left });
  return { emitted, skipped, pending: left.map(c => c.host) };
}

// ── waiting experiments (world ledger) ────────────────────────────────────────────────────────────────────────────────

export interface WaitingExperiment { readonly host: string; readonly experiment: string; readonly recipe: string; readonly since: string; readonly reason: string }

/** Pure: the experiments waiting on `host` — the newest row per (host · experiment) is `wait` or `hold` (start · cancel consume it). */
export function waitingExperiments(events: readonly { event: string }[], host: string): WaitingExperiment[] {
  const latest = new Map<string, WorldHostExperimentEvent>(); const since = new Map<string, string>();
  for (const e of events) {
    if (e.event !== 'world-host-experiment') continue;
    const x = e as unknown as WorldHostExperimentEvent;
    if (x.host !== host) continue;
    // a failed start keeps the wait (the next recovery retries it)
    if (x.op === 'start' && x.ok === false) continue;
    latest.set(x.experiment, x);
    if (x.op === 'wait' && !since.has(x.experiment)) since.set(x.experiment, x.at);
    if (x.op === 'cancel' || x.op === 'start') since.delete(x.experiment);
  }
  return [...latest.values()].filter(x => x.op === 'wait' || x.op === 'hold')
    .map(x => ({ host: x.host, experiment: x.experiment, recipe: x.recipe, since: since.get(x.experiment) ?? x.at, reason: x.reason }))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.experiment.localeCompare(b.experiment));
}

/** One `world-host-experiment` row (the CLI door · the consumer). Throws on a bad id / recipe / host. */
export function experimentRow(o: { host: string; experiment: string; recipe: string; op: WorldHostExperimentEvent['op']; reason: string; by: string; at?: string; detail?: string; ok?: boolean }): WorldHostExperimentEvent {
  if (!HOST.test(o.host)) throw new Error(`bad host «${o.host}»`);
  if (!/^[A-Za-z0-9][\w.:-]{0,79}$/u.test(o.experiment)) throw new Error(`bad experiment id «${o.experiment}»`);
  if (!RECIPE_ID.test(o.recipe)) throw new Error(`bad recipe id «${o.recipe}»`);
  if (!o.reason.trim()) throw new Error('reason required');
  return { event: 'world-host-experiment', at: o.at ?? new Date().toISOString(), by: o.by, host: o.host, experiment: o.experiment, recipe: o.recipe, op: o.op,
    reason: o.reason.trim().slice(0, 1000), ...(o.detail ? { detail: o.detail.slice(0, 1000) } : {}), ...(o.ok !== undefined ? { ok: o.ok } : {}) };
}

/** Pure: the `eln` arguments of a recipe for one host (`{host}` substituted) · null = not in the allowlist. */
export function recipeArgs(p: RecoveredPolicy, recipe: string, host: string): string[] | null {
  const r = p.recipes[recipe];
  if (!r || !HOST.test(host)) return null;
  return r.args.map(a => a.split('{host}').join(host));
}

// ── consumer (the graph's react step) ─────────────────────────────────────────────────────────────────────────────────

export interface RecoveredEventRow { readonly id: string; readonly at: string; readonly topic: string; readonly host?: unknown; readonly down_min?: unknown; readonly recovered_at?: unknown }

export interface ReactDeps {
  readonly now: Date;
  readonly stateRoot: string;
  readonly policy: RecoveredPolicy;
  /** the trigger event ledger rows from byte `offset` (all topics · the consumer filters) → rows ⊕ the offset after the last whole line */
  triggerEvents(cursor: { offset: number; ledgerId?: string }): { rows: readonly RecoveredEventRow[]; end: number; ledgerId?: string };
  /** the world ledger rows (waiting experiments) */
  ledgerEvents(): readonly { event: string }[];
  /** the host's effective registry tags · null = not in the registry */
  tagsOf(host: string): readonly string[] | null;
  record(rows: readonly WorldHostExperimentEvent[]): void;
  /** start one recipe (detached) → pid ⊕ log · or the error */
  launch(args: readonly string[], logPath: string): { ok: true; pid: number } | { ok: false; error: string };
  /** post one control line → posted? */
  notify(line: string): boolean;
}

export interface HostReaction {
  readonly eventId: string;
  readonly host: string;
  readonly downMin: number | null;
  readonly waiting: number;
  readonly started: string[];
  readonly failed: Array<{ experiment: string; why: string }>;
  readonly held: Array<{ experiment: string; why: string }>;
  readonly line: string;
  readonly notified: boolean;
}

const fmtDown = (m: number | null) => m === null || m < 0 ? '꺼짐 시간 모름' : m >= 120 ? `꺼짐 ${Math.round(m / 60)}시간` : `꺼짐 ${m}분`;

/** One run: every `host.recovered` event not yet consumed → start its host's waiting experiments (run tag only) ⊕ one line. */
export function reactRecovered(d: ReactDeps): { at: string; reactions: HostReaction[]; unposted: number } {
  const dir = recoveredDir(d.stateRoot);
  // #46998 r1 m1: a persistent byte cursor into the append-only trigger ledger (not a bounded id set — an id set forgets the
  // 501st-oldest row and re-reads it) · a ledger shorter than the cursor was rotated → from its start
  const cursorPath = join(dir, 'cursor.json');
  // (r1bd should) the cursor carries the ledger's identity too — a replaced ledger (new file, any size) reads from its start
  const cursor = readJson<{ offset?: number; ledgerId?: string }>(cursorPath, {});
  const read = d.triggerEvents({ offset: typeof cursor.offset === 'number' && cursor.offset >= 0 ? cursor.offset : 0, ...(typeof cursor.ledgerId === 'string' ? { ledgerId: cursor.ledgerId } : {}) });
  const fresh = read.rows.filter(r => r.topic === d.policy.topic && typeof r.id === 'string' && typeof r.host === 'string' && HOST.test(String(r.host)));
  // #46998 r1 m4: control lines are an outbox apart from the experiment start — an unposted line is retried every run until posted
  const outboxPath = join(dir, 'outbox.json');
  const outbox = readJson<string[]>(outboxPath, []).filter(l => typeof l === 'string');
  const unposted: string[] = [];
  for (const l of outbox) if (!d.notify(l)) unposted.push(l);
  const reactions: HostReaction[] = [];
  if (fresh.length) {
    const ledger = d.ledgerEvents();
    const seenHost = new Set<string>();
    for (const ev of fresh) {
      const host = String(ev.host);
      const downMin = typeof ev.down_min === 'number' && ev.down_min >= 0 ? ev.down_min : null;
      // two events of one host in one run (a missed run): the experiments start once; the second only gets consumed.
      const waiting = seenHost.has(host) ? [] : waitingExperiments(ledger, host);
      seenHost.add(host);
      const tags = d.tagsOf(host);
      const allowed = !!tags && tags.includes(d.policy.runTag);
      const started: string[] = []; const failed: Array<{ experiment: string; why: string }> = []; const held: Array<{ experiment: string; why: string }> = [];
      const rows: WorldHostExperimentEvent[] = [];
      const at = d.now.toISOString();
      waiting.forEach(w => {
        const base = { host, experiment: w.experiment, recipe: w.recipe, by: 'GUARDIAN', at };
        const args = recipeArgs(d.policy, w.recipe, host);
        if (!allowed) { held.push({ experiment: w.experiment, why: `no ${d.policy.runTag} tag` }); rows.push(experimentRow({ ...base, op: 'hold', reason: `host.recovered ${ev.id}: ${host} lacks ${d.policy.runTag} — notice only, the wait stays` })); return; }
        if (!args) { held.push({ experiment: w.experiment, why: `recipe ${w.recipe} not in recovered.recipes` }); rows.push(experimentRow({ ...base, op: 'hold', reason: `host.recovered ${ev.id}: recipe ${w.recipe} is not in the policy allowlist — the wait stays` })); return; }
        if (started.length + failed.length >= d.policy.maxExperimentsPerEvent) { held.push({ experiment: w.experiment, why: `over max_experiments_per_event ${d.policy.maxExperimentsPerEvent}` }); return; }
        const log = join(dir, 'runs', `${host}-${w.experiment.replace(/[^\w.-]/gu, '_')}-${at.replace(/[^\dT]/gu, '')}.log`);
        mkdirSync(dirname(log), { recursive: true });
        const r = d.launch(args, log);
        if (r.ok) { started.push(w.experiment); rows.push(experimentRow({ ...base, op: 'start', ok: true, reason: `host.recovered ${ev.id}: started eln ${args.join(' ')}`, detail: `pid ${r.pid} · log ${log}` })); }
        else { failed.push({ experiment: w.experiment, why: r.error }); rows.push(experimentRow({ ...base, op: 'start', ok: false, reason: `host.recovered ${ev.id}: launch failed — the wait stays`, detail: r.error })); }
      });
      if (rows.length) d.record(rows);
      const parts = [`${host} 복귀(${fmtDown(downMin)})`];
      if (!waiting.length) parts.push('대기 실험 0 — 알림만');
      else {
        if (started.length) parts.push(`대기 실험 ${started.length}개 시작(${started.join(', ')})`);
        if (failed.length) parts.push(`시작 실패 ${failed.length}(${failed.map(f => f.experiment).join(', ')})`);
        if (held.length) parts.push(`보류 ${held.length}(${held[0]!.why})`);
      }
      const line = `[host.recovered] ${parts.join(' · ')}`;
      const notified = d.notify(line);
      if (!notified) unposted.push(line);
      reactions.push({ eventId: ev.id, host, downMin, waiting: waiting.length, started, failed, held, line, notified });
    }
  }
  writeJson(outboxPath, unposted);
  writeJson(cursorPath, { offset: read.end, ...(read.ledgerId ? { ledgerId: read.ledgerId } : {}), at: d.now.toISOString() });
  const out = { at: d.now.toISOString(), reactions, unposted: unposted.length };
  writeJson(join(dir, 'last.json'), out);
  return out;
}

/** The graph's verify: last.json written this run · no failed launch · every reaction's line was posted. */
export function verifyRecovered(stateRoot: string, sinceMs: number): Record<string, unknown> {
  const p = join(recoveredDir(stateRoot), 'last.json');
  if (!existsSync(p)) return { outcome: 'fail', why: 'no report' };
  const rep = readJson<{ at?: string; reactions?: HostReaction[] }>(p, {});
  if (!rep.at || Date.parse(rep.at) < sinceMs) return { outcome: 'fail', why: `last.json is from ${rep.at ?? '?'}` };
  const rs = rep.reactions ?? [];
  const failed = rs.filter(r => r.failed.length);
  if (failed.length) return { outcome: 'fail', why: `launch failed: ${failed.map(r => `${r.host} ${r.failed.map(f => `${f.experiment} (${f.why})`).join(',')}`).join(' · ').slice(0, 300)}` };
  const unposted = readJson<string[]>(join(recoveredDir(stateRoot), 'outbox.json'), []);
  if (unposted.length) return { outcome: 'fail', why: `${unposted.length} control line(s) not posted yet (outbox · retried next run)` };
  return { outcome: 'ok', reactions: rs.length, started: rs.reduce((n, r) => n + r.started.length, 0) };
}
