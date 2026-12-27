// kit/fire — 신호 누적 → 문턱 → 판단 → 행동 사다리 (GUARDIAN-TO-ELAN · LOAD-NEURON-FIRE 첫 실물 · 대표 12-03 05:1x
// «조율자들도 자기 위치 자각이 없다 · 수호자는 엘란 변환 1순위»).
//
// S: a coordinator's behaviour layer is policy YAML ⊕ a deterministic pulse (LLM 0); its LLM speaks only when spoken to. 12-02
//    night one cloud host timed out again and again (ratchet 120 s · tsc 900 s) and one local host at load 19 kept getting work — nobody saw it,
//    because no single reading crossed a line; only their sum did.
// C: a new sensor per symptom is a new watcher per symptom; an LLM on every pulse is money for nothing.
// Q: what is the smallest shared shape that notices «many small signs in one place», decides once, acts within declared rights
//    and checks that it worked?
// A: an integrate-and-fire compartment per (region, key): declared inputs add their weight, the potential decays by a half-life,
//    a threshold fires once (then a refractory period). A fire classifies its cause (declared rules), runs rung 1 of the cause's
//    ladder at once (deterministic — works with no LLM), and after `recover_check_min` checks the potential: recovered → receipt;
//    else the next rung. The brain (one judge turn on its declared grade, budgeted by fires/day) only PICKS a cause and a rung
//    from the declared table — never a free action. Mail: every line goes to one digest (`mail.digest_to`, every_min); only a card
//    rung (or a blocked brain) goes to `mail.first_class_to` at once.
// Every number is a `$policies` ref of the declaring agent.yaml (no constant here). Agents differ only by their `fire:` block.
//
// 세 얼굴: 관측 = <stateRoot>/loop-agents/<agent>/fire-<sub>.json (compartments · fires) ⊕ fire-receipts.jsonl / 판단 근거 = the
//   agent.yaml fire: block (inputs · regions · classify · ladder · actions · brain) / 수복과 인계 = ladder rungs → card rung → the
//   first-class owner · every rung = one receipt with its undo line.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lastLines } from '../../storage/last-lines.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(s).filter(Boolean) : []);
const ID = /^[a-z][a-z0-9-]{0,63}$/u;

export interface FireRegion { readonly threshold: number; readonly halfLifeMin: number; readonly refractoryMin: number }
export interface FireInput {
  readonly id: string; readonly region: string; readonly weight: number;
  /** where the reading comes from — exactly one */
  readonly rows?: string; readonly jsonl?: string; readonly json?: string;
  /** Numeric comparison, or a row timestamp compared as its age in minutes. */
  readonly value?: string; readonly over?: number; readonly below?: number; readonly atLeast?: number;
  readonly ageFrom?: string;
  readonly notMatches?: Readonly<Record<string, string>>;
  /** Current conditions contribute once per input while present, without accumulating or decaying. */
  readonly level?: boolean;
  readonly blocksRecovery?: boolean;
  readonly windowMin?: number; readonly dropRatio?: number;
  /** Grouped JSONL history with an optional fresher JSON snapshot as the current reading. */
  readonly latest?: string; readonly items?: string; readonly groupBy?: string; readonly latestValue?: string;
  /** jsonl: field → allowed values · field → any of these substrings (case-insensitive) */
  readonly where?: Readonly<Record<string, readonly string[]>>; readonly contains?: Readonly<Record<string, readonly string[]>>;
  /** the compartment key: a field path of the row / line (key_from) or a literal (key) */
  readonly keyFrom?: string; readonly key?: string;
}
/** A rung: an action port of the host body (`port`) · a proposal line into the digest (`propose`) · a first-class card (`card`). */
export interface FireAction { readonly id: string; readonly port?: string; readonly propose?: string; readonly card?: string; readonly undo: string;
  /** GUARDIAN-FULL-ELAN: the port's declared parameters (e.g. which stages an input cut lowers) — data, never a number (numbers = $policies) */
  readonly args?: Readonly<Record<string, unknown>>;
  readonly argv?: readonly string[]; readonly targetsFrom?: string;
}
export interface FireSpec {
  readonly regions: Readonly<Record<string, FireRegion>>;
  readonly inputs: readonly FireInput[];
  readonly causes: readonly string[];
  readonly classify: ReadonlyArray<{ readonly cause: string; readonly has: readonly string[]; readonly any: readonly string[]; readonly ordered: boolean }>;
  readonly ladder: Readonly<Record<string, readonly string[]>>;
  readonly actions: Readonly<Record<string, FireAction>>;
  readonly brain: { readonly grade: string; readonly firesPerDayMax: number } | null;
  readonly recoverObservation?: { readonly cause: string; readonly cardAfterMin: number };
  readonly recoverCheckMin: number; readonly recoverRatio: number;
  readonly mail: { readonly digestTo: string; readonly everyMin: number; readonly firstClassTo: string };
}

/** agent.yaml `fire:` → spec (lint errors listed · `num` resolves `$policies.<name>`). The first ladder rung must be a port or
 *  a proposal (deterministic, no LLM) · the last must be a card (a ladder never ends in silence). */
export function parseFireSpec(raw: unknown, num: (v: unknown, at: string) => number | null, at: string): { spec: FireSpec | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { spec: null, errors: [`${at} must be a mapping {regions · inputs · causes · classify · ladder · actions · recover · mail}`] };
  const n = (v: unknown, a: string): number => { const x = num(v, a); if (x === null) { errors.push(`${a} must be $policies.<name>`); return NaN; } return x; };
  const regions: Record<string, FireRegion> = {};
  for (const [r, v] of Object.entries(isObj(raw.regions) ? raw.regions : {})) {
    const o = isObj(v) ? v : {};
    regions[r] = { threshold: n(o.threshold, `${at}.regions.${r}.threshold`), halfLifeMin: n(o.half_life_min, `${at}.regions.${r}.half_life_min`), refractoryMin: n(o.refractory_min, `${at}.regions.${r}.refractory_min`) };
  }
  if (!Object.keys(regions).length) errors.push(`${at}.regions needs at least one region`);
  const inputs: FireInput[] = [];
  (Array.isArray(raw.inputs) ? raw.inputs : []).forEach((x, i) => {
    const o = isObj(x) ? x : {}; const iat = `${at}.inputs[${i}]`; const id = s(o.id);
    if (!ID.test(id)) { errors.push(`${iat}.id is required`); return; }
    const region = s(o.region); if (!regions[region]) errors.push(`${iat} ${id}: region ${region || '—'} is not under regions`);
    const from = (['rows', 'jsonl', 'json'] as const).filter(k => s(o[k]));
    if (from.length !== 1) errors.push(`${iat} ${id}: exactly one of rows | jsonl | json`);
    const where: Record<string, string[]> = {}; for (const [k, v] of Object.entries(isObj(o.where) ? o.where : {})) where[k] = strs(v);
    const contains: Record<string, string[]> = {}; for (const [k, v] of Object.entries(isObj(o.contains) ? o.contains : {})) contains[k] = strs(v).map(t => t.toLowerCase());
    const notMatches: Record<string, string> = {};
    for (const [k, v] of Object.entries(isObj(o.not_matches) ? o.not_matches : {})) {
      try { if (!s(v)) throw new Error(); new RegExp(s(v), 'iu'); notMatches[k] = s(v); }
      catch { errors.push(`${iat}.not_matches.${k} must be a regular expression`); }
    }
    const atLeast = o.at_least === undefined ? undefined : n(o.at_least, `${iat}.at_least`);
    const windowMin = o.window_min === undefined ? undefined : n(o.window_min, `${iat}.window_min`);
    const dropRatio = o.drop_ratio === undefined ? undefined : n(o.drop_ratio, `${iat}.drop_ratio`);
    if (o.latest !== undefined && (!s(o.latest) || !s(o.jsonl) || !s(o.items) || !s(o.group_by) || !s(o.value) || !s(o.latest_value) || !(windowMin! > 0))) errors.push(`${iat}.latest requires jsonl, items, group_by, value, latest_value and window_min`);
    if (dropRatio !== undefined && (!o.latest || !(dropRatio > 0 && dropRatio <= 1))) errors.push(`${iat}.drop_ratio requires latest and a ratio in (0, 1]`);
    const over = o.over === undefined ? undefined : n(o.over, `${iat}.over`); const below = o.below === undefined ? undefined : n(o.below, `${iat}.below`);
    if ((o.json !== undefined || (o.rows !== undefined && (!o.level || o.value !== undefined || o.age_from !== undefined))) && ((!s(o.value) && !s(o.age_from)) || (over === undefined && below === undefined && atLeast === undefined))) errors.push(`${iat} ${id}: rows / json need value and over | below`);
    if (o.blocks_recovery !== undefined && (typeof o.blocks_recovery !== 'boolean' || !o.level)) errors.push(`${iat}.blocks_recovery needs a level input`);
    inputs.push({ id, region, level: o.level === true, blocksRecovery: o.blocks_recovery === true, ageFrom: s(o.age_from), atLeast, notMatches, windowMin, dropRatio,
      latest: s(o.latest), items: s(o.items), groupBy: s(o.group_by), latestValue: s(o.latest_value), weight: n(o.weight, `${iat}.weight`), ...(s(o.rows) ? { rows: s(o.rows) } : {}), ...(s(o.jsonl) ? { jsonl: s(o.jsonl) } : {}), ...(s(o.json) ? { json: s(o.json) } : {}),
      ...(s(o.value) ? { value: s(o.value) } : {}), ...(over !== undefined ? { over } : {}), ...(below !== undefined ? { below } : {}),
      ...(Object.keys(where).length ? { where } : {}), ...(Object.keys(contains).length ? { contains } : {}), ...(s(o.key_from) ? { keyFrom: s(o.key_from) } : {}), ...(s(o.key) ? { key: s(o.key) } : {}) });
  });
  if (!inputs.length) errors.push(`${at}.inputs needs at least one input`);
  const causes = strs(raw.causes); if (!causes.length) errors.push(`${at}.causes needs at least one cause`);
  const actions: Record<string, FireAction> = {};
  for (const [id, v] of Object.entries(isObj(raw.actions) ? raw.actions : {})) {
    const o = isObj(v) ? v : {};
    const kinds = (['port', 'propose', 'card', 'argv'] as const).filter(k => k === 'argv' ? Array.isArray(o.argv) : s(o[k]));
    if (kinds.length !== 1) errors.push(`${at}.actions.${id}: exactly one of port | propose | card | argv`);
    if (!s(o.undo)) errors.push(`${at}.actions.${id}.undo is required (how this rung is taken back)`);
    if (o.args !== undefined && (!isObj(o.args) || !s(o.port))) errors.push(`${at}.actions.${id}.args is a mapping on a port rung only`);
    const argv = strs(o.argv);
    const targetsFrom = s(o.targets_from);
    if (o.argv !== undefined && (!Array.isArray(o.argv) || argv.length !== o.argv.length || argv[0] !== 'eln')) errors.push(`${at}.actions.${id}.argv must start with eln and contain nonempty strings`);
    if (targetsFrom && (!argv.length || !inputs.some(i => i.id === targetsFrom && i.level && i.keyFrom))) errors.push(`${at}.actions.${id}.targets_from needs an argv and a keyed level input`);
    actions[id] = { id, ...(argv.length ? { argv, targetsFrom } : {}), ...(s(o.port) ? { port: s(o.port) } : {}), ...(s(o.propose) ? { propose: s(o.propose) } : {}), ...(s(o.card) ? { card: s(o.card) } : {}), undo: s(o.undo), ...(isObj(o.args) ? { args: o.args } : {}) };
  }
  const classify = (Array.isArray(raw.classify) ? raw.classify : []).map((x, i) => {
    const o = isObj(x) ? x : {}; const cause = s(o.cause); const has = strs(o.has); const any = strs(o.any);
    if (!causes.includes(cause)) errors.push(`${at}.classify[${i}].cause ${cause || '—'} is not under causes`);
    for (const h of [...has, ...any]) if (!inputs.some(p => p.id === h)) errors.push(`${at}.classify[${i}].has ${h} is not an input`);
    return { cause, has, any, ordered: o.ordered === true };
  });
  if (!classify.some(c => !c.has.length && !c.any.length)) errors.push(`${at}.classify needs a last rule without has: (the default cause)`);
  const ladder: Record<string, string[]> = {};
  for (const c of causes) {
    const steps = strs(isObj(raw.ladder) ? raw.ladder[c] : undefined); ladder[c] = steps;
    if (!steps.length) { errors.push(`${at}.ladder.${c} needs at least one rung`); continue; }
    for (const a of steps) if (!actions[a]) errors.push(`${at}.ladder.${c}: ${a} is not under actions`);
    if (actions[steps[0]!]?.card) errors.push(`${at}.ladder.${c}: rung 1 must be a port or a proposal (deterministic) — a card is the last rung`);
    if (!actions[steps[steps.length - 1]!]?.card) errors.push(`${at}.ladder.${c}: the last rung must be a card (a ladder never ends in silence)`);
  }
  const b = isObj(raw.brain) ? raw.brain : null;
  const brain = b ? { grade: s(b.grade), firesPerDayMax: n(b.fires_per_day_max, `${at}.brain.fires_per_day_max`) } : null;
  if (brain && !brain.grade) errors.push(`${at}.brain.grade names a uses.yaml loop-voice grade`);
  const rec = isObj(raw.recover) ? raw.recover : {};
  const observeCause = s(rec.observe_cause);
  const recoverObservation = rec.observe_cause === undefined && rec.unobservable_min === undefined ? undefined
    : { cause: observeCause, cardAfterMin: n(rec.unobservable_min, `${at}.recover.unobservable_min`) };
  if (recoverObservation && (!classify.some(rule => rule.cause === observeCause && [...rule.has, ...rule.any].some(id => inputs.some(input => input.id === id && input.level)))
    || !(recoverObservation.cardAfterMin > 0))) errors.push(`${at}.recover needs an observed cause with level inputs and a positive unobservable_min`);
  const m = isObj(raw.mail) ? raw.mail : {};
  const mail = { digestTo: s(m.digest_to), everyMin: n(m.every_min, `${at}.mail.every_min`), firstClassTo: s(m.first_class_to) };
  if (!mail.digestTo || !mail.firstClassTo) errors.push(`${at}.mail needs digest_to and first_class_to`);
  const spec: FireSpec = { regions, inputs, causes, classify, ladder, actions, brain, recoverObservation, recoverCheckMin: n(rec.check_min, `${at}.recover.check_min`), recoverRatio: n(rec.ratio, `${at}.recover.ratio`), mail };
  return { spec: errors.length ? null : spec, errors };
}

// ── state ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface FireEvent { readonly input: string; readonly region: string; readonly key: string; readonly at: string; readonly why?: string; readonly sourceKey?: string }
interface Comp { v: number; at: string; refractoryUntil: string | null; recent: FireEvent[] }
export type JudgeState = 'off' | 'pending' | 'done' | 'over-budget' | 'blocked' | 'invalid';
export interface FireRec {
  readonly id: string; readonly at: string; readonly comp: string; readonly region: string; readonly key: string; readonly events: readonly FireEvent[];
  cause: string; by: 'rule' | 'brain'; rung: number; done: string[]; checkAt: string; status: 'acting' | 'recovered' | 'exhausted';
  unobservableSince?: string;
  judge: JudgeState; pick: { cause: string; action: string; why: string } | null; carded: boolean;
}
interface TimedReading { readonly at: number; readonly value: number }
export interface FireState { readings?: Record<string, Record<string, TimedReading[]>>; comps: Record<string, Comp>; cursor: Record<string, string>; fires: FireRec[]; digest: { since: string | null; lines: string[] }; brainDay: { day: string; n: number } }
const empty = (): FireState => ({ comps: {}, cursor: {}, fires: [], digest: { since: null, lines: [] }, brainDay: { day: '', n: 0 } });
export const fireStatePath = (stateRoot: string, agent: string, sub: string): string => join(stateRoot, 'loop-agents', agent, `fire-${sub}.json`);
export const fireReceiptsPath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'fire-receipts.jsonl');
export function readFireState(p: string): FireState { try { return { ...empty(), ...(JSON.parse(readFileSync(p, 'utf8')) as Partial<FireState>) }; } catch { return empty(); } }
function writeFireState(p: string, st: FireState): void {
  mkdirSync(dirname(p), { recursive: true });
  // keep the ledger bounded: closed fires older than the newest 50 drop out (their receipts stay in fire-receipts.jsonl)
  st.fires = st.fires.filter(f => f.status === 'acting').concat(st.fires.filter(f => f.status !== 'acting').slice(-50));
  writeFileSync(`${p}.${process.pid}.tmp`, JSON.stringify(st)); renameSync(`${p}.${process.pid}.tmp`, p);
}

const pathGet = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (isObj(a) ? a[k] : undefined), o);
const decay = (v: number, fromMs: number, toMs: number, halfLifeMin: number): number => (toMs <= fromMs ? v : v * 0.5 ** ((toMs - fromMs) / (halfLifeMin * 60_000)));

export interface FireRow { readonly id: string; readonly facts?: Readonly<Record<string, unknown>> }
export interface FirePorts {
  readonly stateRoot: string; readonly agent: string; readonly sub: string; readonly now: Date;
  /** the host body's rows of a kind (the guardian world rows) · null = no sensor */
  rows(kind: string): readonly FireRow[] | null;
  /** an action port of the host body (route-away …) on the compartment key */
  act(port: string, target: { region: string; key: string; fire?: string; cause?: string }, args?: Readonly<Record<string, unknown>>): { ok: boolean; line: string } | undefined;
  exec?(argv: readonly string[]): { ok: boolean; line: string };
  post(key: string, to: string, body: string): number | null;
}

/** Collect this tick's events from the declared inputs (reading only · cursors advance in `st`). */
export function collectEvents(spec: FireSpec, ports: Pick<FirePorts, 'stateRoot' | 'now' | 'rows'>, st: FireState): { events: FireEvent[]; unobservable: ReadonlySet<string> } {
  const at = ports.now.toISOString(); const nowMs = ports.now.getTime(); const out: FireEvent[] = [];
  const unobservable = new Set<string>();
  const tpl = (p: string) => p.replace('{stateRoot}', ports.stateRoot);
  // Several signals read one ledger: its end is read once per round.
  const tails = new Map<string, string[]>();
  const tail = (p: string): string[] => { let t = tails.get(p); if (!t) tails.set(p, t = lastLines(p, 2000)); return t; };
  const hit = (inp: FireInput, v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && ((inp.over !== undefined && v > inp.over) || (inp.below !== undefined && v < inp.below) || (inp.atLeast !== undefined && v >= inp.atLeast));
  for (const inp of spec.inputs) {
    try {
      const exclusions = Object.entries(inp.notMatches ?? {}).map(([key, pattern]) => [key, new RegExp(pattern, 'iu')] as const);
      const matches = (row: unknown) => {
        const field = (key: string) => String(pathGet(row, key) ?? '');
        return (!inp.where || Object.entries(inp.where).every(([k, vs]) => vs.includes(field(k))))
          && (!inp.contains || Object.entries(inp.contains).every(([k, vs]) => vs.some(v => field(k).toLowerCase().includes(v))))
          && exclusions.every(([k, re]) => !re.test(field(k)));
      };
      const emit = (row: unknown, why: string) => {
        const source = inp.keyFrom ? pathGet(row, inp.keyFrom) : undefined;
        const sourceKey = source == null ? undefined : String(source);
        out.push({ input: inp.id, region: inp.region, key: inp.key ?? sourceKey ?? 'all', at, why, sourceKey });
      };
      if (inp.latest) {
        const cutoff = nowMs - inp.windowMin! * 60_000;
        const history = new Map<string, { time: number; value: number; peak: number }>();
        const p = tpl(inp.jsonl!);
        let lines: string[] = [];
        try { lines = tail(p); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unobservable.add(inp.id); }
        for (const line of lines) {
          if (!line.trim()) continue;
          let row: unknown; try { row = JSON.parse(line); } catch { unobservable.add(inp.id); continue; }
          const time = Date.parse(s(pathGet(row, 'at')));
          const group = s(pathGet(row, inp.groupBy!));
          const value = pathGet(row, inp.value!);
          if (!group || !Number.isFinite(time) || time < cutoff || time > nowMs || typeof value !== 'number' || !Number.isFinite(value) || !matches(row)) continue;
          const prior = history.get(group);
          history.set(group, { time: Math.max(time, prior?.time ?? time), value: !prior || time >= prior.time ? value : prior.value, peak: Math.max(value, prior?.peak ?? value) });
        }
        let snapshot: unknown;
        try { snapshot = JSON.parse(readFileSync(tpl(inp.latest), 'utf8')); }
        catch { /* request rows remain readable while the snapshot is missing */ }
        const time = Date.parse(s(pathGet(snapshot, 'at')));
        const items = pathGet(snapshot, inp.items!);
        const fresh = Number.isFinite(time) && time >= cutoff && time <= nowMs && Array.isArray(items);
        if (!fresh) unobservable.add(inp.id);
        const current = new Map<string, number>();
        if (fresh) for (const row of items) {
          const group = s(pathGet(row, inp.groupBy!)); const value = pathGet(row, inp.latestValue!);
          if (group && typeof value === 'number' && Number.isFinite(value)) current.set(group, value);
          else unobservable.add(inp.id);
        }
        if (inp.dropRatio !== undefined) {
          // Requests are sparse. Keep observed snapshots so a fall from a quiet
          // lane's last measured peak still registers even if it made no request.
          const allReadings = st.readings ??= {};
          const groups = allReadings[inp.id] ??= {};
          for (const group of new Set([...Object.keys(groups), ...current.keys()])) {
            const samples = (groups[group] ?? []).filter(sample => sample.at >= cutoff && sample.at <= nowMs);
            const value = current.get(group);
            if (value !== undefined && !samples.some(sample => sample.at === time)) samples.push({ at: time, value });
            if (samples.length) groups[group] = samples;
            else delete groups[group];
          }
        }
        // A newer request can land between the snapshot write and this read.
        for (const [group, entry] of history) if (!fresh || entry.time > time) current.set(group, entry.value);
        for (const [group, value] of current) {
          const peak = (st.readings?.[inp.id]?.[group] ?? [])
            .reduce((max, sample) => Math.max(max, sample.value), history.get(group)?.peak ?? 0);
          if (inp.dropRatio === undefined ? hit(inp, value) : peak > 0 && (peak - value) / peak >= inp.dropRatio) emit({}, `${group}=${value}${inp.dropRatio === undefined ? '' : ` · peak=${peak}`}`);
        }
      } else if (inp.rows) {
        const rows = ports.rows(inp.rows);
        if (!rows) { unobservable.add(inp.id); continue; }
        for (const r of rows) {
          if (!matches(r)) continue;
          const v = inp.ageFrom ? (nowMs - Date.parse(s(pathGet(r, inp.ageFrom)))) / 60_000 : inp.value ? pathGet(r, inp.value) : 1;
          if ((!inp.value && !inp.ageFrom) || hit(inp, v)) emit(r, inp.ageFrom || inp.value ? `${inp.ageFrom || inp.value}=${String(v)}` : r.id);
        }
      } else if (inp.json) {
        const p = tpl(inp.json); if (!existsSync(p)) continue;
        const v = pathGet(JSON.parse(readFileSync(p, 'utf8')), inp.value!);
        if (hit(inp, v)) out.push({ input: inp.id, region: inp.region, key: inp.key ?? 'all', at, why: `${inp.value}=${String(v)}` });
      } else if (inp.jsonl) {
        const p = tpl(inp.jsonl); if (!existsSync(p)) continue;
        const halfLife = spec.regions[inp.region]!.halfLifeMin;
        const since = Date.parse(st.cursor[inp.id] ?? new Date(nowMs - halfLife * 60_000).toISOString());
        let newest = since;
        for (const line of tail(p)) {
          if (!line.trim()) continue;
          let o: unknown; try { o = JSON.parse(line); } catch { continue; }
          if (!isObj(o)) continue;
          const t = Date.parse(s(o.at)); if (!Number.isFinite(t) || t <= since || t > nowMs) continue;
          if (!matches(o)) continue;
          newest = Math.max(newest, t);
          out.push({ input: inp.id, region: inp.region, key: String(inp.keyFrom ? pathGet(o, inp.keyFrom) ?? inp.key ?? 'all' : inp.key ?? 'all'), at: s(o.at), ...(s(o.why) ? { why: s(o.why).slice(0, 80) } : {}) });
        }
        st.cursor[inp.id] = new Date(Math.max(newest, since)).toISOString();
      }
    } catch { unobservable.add(inp.id); }
  }
  return { events: out, unobservable };
}

export interface FireTickResult { readonly kpi: { readonly value: string; readonly ok: boolean | null }; readonly actions: readonly string[]; readonly fired: readonly FireRec[] }

/** One tick: collect → integrate → fire (classify · rung 1) → recovery checks (next rung) → brain-blocked cards → digest flush. */
export function runFire(spec: FireSpec, ports: FirePorts): FireTickResult {
  const p = fireStatePath(ports.stateRoot, ports.agent, ports.sub); const st = readFireState(p);
  const nowMs = ports.now.getTime(); const at = ports.now.toISOString(); const actions: string[] = []; const fired: FireRec[] = [];
  const receipt = (row: Obj) => { try { const rp = fireReceiptsPath(ports.stateRoot, ports.agent); mkdirSync(dirname(rp), { recursive: true }); appendFileSync(rp, `${JSON.stringify({ at, agent: ports.agent, sub: ports.sub, ...row })}\n`); } catch { /* receipts are observation */ } };
  const digest = (line: string) => { if (!st.digest.since) st.digest.since = at; st.digest.lines.push(`${at.slice(11, 16)}Z ${line}`); };
  const firstClass = (f: FireRec, body: string) => { ports.post(`fire:${ports.agent}:${f.id}:card`, spec.mail.firstClassTo, body); f.carded = true; actions.push(`card ${f.id}`); };
  const { events, unobservable } = collectEvents(spec, ports, st);
  const observation = spec.recoverObservation;
  const observedInputs = new Set(spec.classify.filter(rule => rule.cause === observation?.cause).flatMap(rule => [...rule.has, ...rule.any]));
  const levelInputs = new Map(spec.inputs.filter(i => i.level).map(i => [i.id, i]));
  const levels = new Map<string, FireEvent[]>();
  for (const event of events) {
    if (!levelInputs.has(event.input)) continue;
    const key = `${event.region}:${event.key}`;
    const group = levels.get(key) ?? [];
    group.push(event); levels.set(key, group);
    st.comps[key] ??= { v: 0, at, refractoryUntil: null, recent: [] };
  }
  const levelPotential = (key: string) => [...new Set(levels.get(key)?.map(e => e.input))].reduce((sum, id) => sum + levelInputs.get(id)!.weight, 0);
  const ordered = (cause: string) => spec.classify.some(rule => rule.cause === cause && rule.ordered);
  const runRung = (f: FireRec, action: string, by: string): void => {
    const a = spec.actions[action]!; let ok = true; let line: string;
    if (a.port) { const r = ports.act(a.port, { region: f.region, key: f.key, fire: f.id, cause: f.cause }, a.args ?? {}); ok = !!r?.ok; line = r?.line ?? `port ${a.port} not on this body`; digest(`[${f.region}:${f.key}] ${f.cause} → ${action}: ${line}`); }
    else if (a.argv) {
      const targets = a.targetsFrom
        ? [...new Set((levels.get(f.comp) ?? []).filter(event => event.input === a.targetsFrom).map(event => event.sourceKey)
          .filter((key): key is string => !!key && /^[a-z0-9][a-z0-9._-]*$/iu.test(key)))]
        : [f.key];
      const results = targets.map(target => {
        try { return ports.exec?.(a.argv!.map(arg => arg.replace(/\{(target|fire|stateRoot)\}/gu, (_, key: string) => ({ target, fire: f.id, stateRoot: ports.stateRoot })[key]!))); }
        catch (error) { return { ok: false, line: String(error).slice(0, 200) }; }
      });
      ok = results.some(result => result?.ok);
      line = results.map(result => result?.line ?? 'door unavailable').join(' · ') || 'no matching target';
      digest(`[${f.comp}] ${f.cause} → ${action}: ${line}`);
    }
    else if (a.propose) { line = a.propose.replace('{key}', f.key).replace('{cause}', f.cause); digest(`[${f.region}:${f.key}] ${f.cause} → 제안 ${line}`); }
    else { line = a.card!.replace('{key}', f.key).replace('{cause}', f.cause); if (!f.carded) firstClass(f, `[${ports.agent} · 일급] ${line} — 점화 ${f.id} · 사건 ${f.events.length} · 해본 것: ${f.done.join(' → ') || '없음'}`); }
    f.done.push(action); f.checkAt = new Date(nowMs + spec.recoverCheckMin * 60_000).toISOString();
    actions.push(`${action} ${f.key}`);
    receipt({ fire: f.id, comp: f.comp, cause: f.cause, by, action, ok, line, undo: a.undo, rung: f.rung + 1 });
    // a rung that could not act (one machine: no other host to route to) climbs at once — never waits a recovery window on nothing
    const next = spec.ladder[f.cause]!.find(x => !f.done.includes(x));
    if (!ok && next && (ordered(f.cause) || !spec.actions[next]!.card)) { f.rung += 1; runRung(f, next, 'rule'); }
  };
  // ① integrate
  for (const e of events) {
    if (levelInputs.has(e.input)) continue;
    const r = spec.regions[e.region]!; const ck = `${e.region}:${e.key}`;
    const c = st.comps[ck] ?? { v: 0, at, refractoryUntil: null, recent: [] };
    const t = Math.min(Date.parse(e.at), nowMs);
    c.v = decay(c.v, Date.parse(c.at), t, r.halfLifeMin) + spec.inputs.find(x => x.id === e.input)!.weight;
    c.at = new Date(Math.max(t, Date.parse(c.at))).toISOString(); c.recent = [...c.recent, e].slice(-20);
    st.comps[ck] = c;
  }
  // ② fire
  for (const [ck, c] of Object.entries(st.comps)) {
    const region = ck.slice(0, ck.indexOf(':')); const key = ck.slice(ck.indexOf(':') + 1); const r = spec.regions[region];
    if (!r) { delete st.comps[ck]; continue; }
    c.v = decay(c.v, Date.parse(c.at), nowMs, r.halfLifeMin); c.at = at;
    const potential = c.v + levelPotential(ck);
    if (potential < r.threshold || (c.refractoryUntil && nowMs < Date.parse(c.refractoryUntil))) continue;
    if (st.fires.some(f => f.comp === ck && f.status === 'acting')) continue;   // one ladder per compartment at a time — it climbs, it does not restart
    const evidence = [...c.recent, ...(levels.get(ck) ?? [])];
    const seen = new Set(evidence.map(e => e.input));
    const cause = spec.classify.find(rule => rule.has.every(h => seen.has(h)) && (!rule.any?.length || rule.any.some(h => seen.has(h))))!.cause;
    const budget = spec.brain ? (st.brainDay.day === at.slice(0, 10) ? st.brainDay.n : 0) : 0;
    const f: FireRec = { id: `${ck}@${at}`, at, comp: ck, region, key, events: evidence, cause, by: 'rule', rung: 0, done: [], checkAt: at, status: 'acting',
      judge: !spec.brain || ordered(cause) ? 'off' : budget >= spec.brain.firesPerDayMax ? 'over-budget' : 'pending', pick: null, carded: false };
    if (spec.brain && f.judge === 'pending') st.brainDay = { day: at.slice(0, 10), n: budget + 1 };
    receipt({ fire: f.id, comp: ck, potential: Math.round(potential * 100) / 100, threshold: r.threshold, cause, events: f.events.map(e => `${e.input}${e.why ? `(${e.why})` : ''}`), judge: f.judge });
    c.v = 0; c.refractoryUntil = new Date(nowMs + r.refractoryMin * 60_000).toISOString(); c.recent = [];
    st.fires.push(f); fired.push(f);
    runRung(f, spec.ladder[cause]![0]!, 'rule');
  }
  // ③ recovery check → next rung (the brain's pick when it named a later rung of the cause's ladder)
  for (const f of st.fires) {
    if (f.status !== 'acting' || fired.includes(f)) continue;
    if (f.judge === 'blocked' && !f.carded) firstClass(f, `[${ports.agent} · 일급 · 판단 기관 막힘] ${f.comp} ${f.cause} — 결정적 1단(${f.done[0] ?? '-'})만 했다 · 판단 등급 ${spec.brain?.grade ?? '-'} 전 단계 막힘`);
    if (observation && f.cause === observation.cause) {
      const missing = spec.inputs.filter(i => i.region === f.region && i.level && observedInputs.has(i.id) && unobservable.has(i.id)).map(i => i.id);
      if (missing.length) {
        if (!f.unobservableSince) {
          f.unobservableSince = at;
          receipt({ fire: f.id, comp: f.comp, outcome: 'unobservable', inputs: missing });
        }
        if (!f.carded && nowMs - Date.parse(f.unobservableSince) >= observation.cardAfterMin * 60_000) {
          firstClass(f, `[${ports.agent} · 일급 · 미관측] ${f.comp} ${f.cause} — 감각원 확인 필요: ${missing.join(', ')} · 점화 ${f.id}`);
          receipt({ fire: f.id, comp: f.comp, outcome: 'unobservable-card', inputs: missing });
        }
        continue;
      }
      delete f.unobservableSince;
    }
    if (nowMs < Date.parse(f.checkAt)) continue;
    const r = spec.regions[f.region]!; const c = st.comps[f.comp];
    const potential = (c?.v ?? 0) + levelPotential(f.comp);
    const blocked = levels.get(f.comp)?.some(event => levelInputs.get(event.input)?.blocksRecovery);
    if (!blocked && potential < r.threshold * spec.recoverRatio) { f.status = 'recovered'; receipt({ fire: f.id, comp: f.comp, outcome: 'recovered', potential: Math.round(potential * 100) / 100, after: f.done }); digest(`[${f.comp}] 회복 (${f.done.join(' → ')})`); continue; }
    const ladder = spec.ladder[f.cause]!;
    const rest = ladder.filter(a => !f.done.includes(a));
    if (!rest.length) { f.status = 'exhausted'; receipt({ fire: f.id, comp: f.comp, outcome: 'exhausted', after: f.done }); continue; }
    const picked = f.pick && rest.includes(f.pick.action) ? f.pick.action : null;
    f.rung += 1; runRung(f, picked ?? rest[0]!, picked ? 'brain' : 'rule');
  }
  // ④ digest — one mail to digest_to per every_min, only when something moved
  if (st.digest.lines.length && st.digest.since && nowMs - Date.parse(st.digest.since) >= spec.mail.everyMin * 60_000) {
    ports.post(`fire:${ports.agent}:${ports.sub}:digest:${at}`, spec.mail.digestTo, `[${ports.agent} · 점화 묶음 ${st.digest.lines.length}줄]\n${st.digest.lines.slice(-30).join('\n')}`);
    st.digest = { since: null, lines: [] };
  }
  writeFireState(p, st);
  const top = Object.entries(st.comps).map(([k, c]) => ({ k, ratio: (c.v + levelPotential(k)) / (spec.regions[k.slice(0, k.indexOf(':'))]?.threshold ?? 1) })).sort((a, b) => b.ratio - a.ratio)[0];
  const acting = st.fires.filter(f => f.status === 'acting').length; const exhausted = st.fires.filter(f => f.status === 'exhausted' && f.at.slice(0, 10) === at.slice(0, 10)).length;
  return { kpi: { value: `막전위 최고 ${top ? `${top.k} ${top.ratio.toFixed(2)}` : '-'} · 점화 ${fired.length} · 회복 대기 ${acting} · 사다리 소진(오늘) ${exhausted}`, ok: exhausted === 0 }, actions, fired };
}

// ── the brain: one judge turn per pending fire, picking from the declared table only ─────────────────────────────────────
export interface FireBrainLlm { complete(system: string, user: string): Promise<{ text: string; model?: string | null }> }
export interface FireBrainInput { readonly stateRoot: string; readonly agent: string; readonly sub: string; readonly now: Date;
  /** the agent's reason to exist (soul purpose · seat · L0) — the first lines of the judge's input */
  readonly existence: string;
  /** the KPI tree it keeps (name · target) */
  readonly kpiTree: string;
  readonly llm: FireBrainLlm | null }

/** Pure: the judge prompt — existence first, then the KPI tree, the event bundle and the closed choice table. */
export function fireJudgePrompt(spec: FireSpec, f: FireRec, existence: string, kpiTree: string): { system: string; user: string } {
  const table = spec.causes.map(c => `- ${c}: ${spec.ladder[c]!.filter(a => !f.done.includes(a)).join(' → ') || '(남은 단 없음)'}`).join('\n');
  return {
    system: `## 존재 이유\n${existence.trim()}\n\n## 지키는 KPI\n${kpiTree.trim()}\n\n## 답 형식\n오직 JSON {"cause":"<원인>","action":"<행동>","why":"<한 줄>"}. 원인과 행동은 아래 표 안에서만 고른다. 표 밖 행동은 없다.`,
    user: `## 점화 ${f.id} (규칙 분류 ${f.cause} · 이미 한 것 ${f.done.join(' → ') || '없음'})\n${f.events.map(e => `${e.at.slice(11, 19)}Z ${e.input} ${e.key}${e.why ? ` ${e.why}` : ''}`).join('\n')}\n\n## 고를 수 있는 것 (원인: 남은 행동 사다리)\n${table}`,
  };
}

/** Judge every pending fire (async · after the pulse): a valid pick is stored for the next rung · no LLM / every step failed =
 *  `blocked` (the next tick sends the first-class card; rung 1 already ran) · an answer outside the table = `invalid`. */
export async function judgeFires(spec: FireSpec, input: FireBrainInput): Promise<{ judged: number; blocked: number; invalid: number }> {
  const p = fireStatePath(input.stateRoot, input.agent, input.sub); const st = readFireState(p);
  let judged = 0; let blocked = 0; let invalid = 0;
  for (const f of st.fires.filter(x => x.judge === 'pending')) {
    if (!input.llm) { f.judge = 'blocked'; blocked++; continue; }
    const q = fireJudgePrompt(spec, f, input.existence, input.kpiTree);
    try {
      const out = await input.llm.complete(q.system, q.user);
      const m = /\{[\s\S]*\}/u.exec(out.text); const j = m ? JSON.parse(m[0]) as Obj : {};
      const cause = s(j.cause); const action = s(j.action);
      if (spec.classify.some(rule => rule.cause === cause && rule.ordered) || !spec.causes.includes(cause) || !(spec.ladder[cause] ?? []).includes(action) || f.done.includes(action)) { f.judge = 'invalid'; invalid++; continue; }
      f.pick = { cause, action, why: s(j.why).slice(0, 200) }; f.judge = 'done'; judged++;
      if (cause !== f.cause) { f.cause = cause; f.by = 'brain'; }
      try { appendFileSync(fireReceiptsPath(input.stateRoot, input.agent), `${JSON.stringify({ at: input.now.toISOString(), agent: input.agent, sub: input.sub, fire: f.id, brain: spec.brain?.grade ?? null, model: out.model ?? null, pick: f.pick })}\n`); } catch { /* */ }
    } catch { f.judge = 'blocked'; blocked++; }
  }
  writeFireState(p, st);
  return { judged, blocked, invalid };
}
