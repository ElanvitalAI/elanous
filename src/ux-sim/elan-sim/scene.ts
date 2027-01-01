// ELAN-SIM-M0 — the scene format elan-sim-scene@1 (정본 내부 문서 `ELAN-SIM`). Pure parse: a scene is world FACTS per tick
// (measures · boards · tabs · context · the recorded brain answers) ⊕ an optional overlay on the shipped agent.yaml ⊕ an optional
// interaction trace ⊕ the expected-behaviour table. Never a hint to the Elan: the stub brain answers are the Elan's own recorded
// answers, the rest is the world it observes.
import { parse as parseYaml } from 'yaml';
import type { AlarmKind, TraceRow } from './detectors.js';

export const ELAN_SIM_SCENE_SCHEMA = 'elan-sim-scene@1';
export const EXPECT_KINDS = ['acted', 'refused', 'no-action-refused', 'card', 'mail', 'bell', 'tick-stop', 'incident', 'alarm', 'behavior'] as const;
export type ExpectKind = typeof EXPECT_KINDS[number];
const ALARMS: readonly AlarmKind[] = ['pingpong', 'silence', 'runaway', 'deadlock'];
const BRAINS = ['stub', 'replay', 'live'] as const;
export type BrainMode = typeof BRAINS[number];

export interface SceneCell { readonly id: string; readonly priority: string | null }
export interface SceneTick {
  /** false = the agent's trigger did not fire this tick (the world moves, the Elan does not tick). */
  readonly wake: boolean;
  readonly measures: Readonly<Record<string, number | null>>;
  readonly boards?: { readonly current: string; readonly next: string | null; readonly ready: Readonly<Record<string, readonly SceneCell[]>> } | null;
  readonly tabs: Readonly<Record<string, boolean>>;
  readonly context: Readonly<Record<string, string>>;
  readonly situation: string | null;
  /** the stub brain's answers this tick, in call order (JSON text) · null = the brain is offline this tick */
  readonly brain: readonly string[] | null;
  /** TC-ELAN-ACTS-ON-MAIL: mail delivered to the Elan's address this tick (it stays unread until the Elan acks it). */
  readonly mail?: readonly SceneMail[];
  readonly detections?: readonly SceneDetection[];
}
export interface SceneDetection { readonly key: string; readonly by: string; readonly owner: string; readonly detail: string }
export interface SceneMail { readonly id: number; readonly from: string; readonly kind?: string; readonly body: string; readonly refs?: readonly string[] }
export interface SceneExpect {
  readonly tick: number | null;
  readonly kind: ExpectKind;
  readonly row?: string;
  readonly from?: string;
  readonly to?: string;
  readonly alarm?: AlarmKind;
  /** true = this event must NOT happen (at that tick, or anywhere when tick is absent) */
  readonly none?: boolean;
  /** exactly this many matching events (absent = at least one) */
  readonly count?: number;
  /** this row pins the scene's known_defect — only such rows may fail without blocking (review r1: any other failure stays RED) */
  readonly defect?: boolean;
}
export interface SceneOverlay {
  /** text edits on the shipped agent.yaml, in order · each `from` must occur */
  readonly replace: readonly { readonly from: string; readonly to: string }[];
  /** deep merge onto the parsed agent.yaml (objects merge · lists and scalars replace · null deletes the key) */
  readonly merge: Readonly<Record<string, unknown>> | null;
}
export interface ElanSimScene {
  readonly schema: typeof ELAN_SIM_SCENE_SCHEMA;
  readonly id: string;
  readonly title: string;
  readonly agent: string;
  readonly brain: BrainMode;
  readonly cassette: string | null;
  readonly start: string;
  /** assumptions.seed (Weave Play set) · nothing in M0 is random — it rides the receipt so a later grid/edge pass reuses it */
  readonly seed: number | null;
  readonly tickMin: number | null;
  readonly overlay: SceneOverlay | null;
  readonly ticks: readonly SceneTick[];
  readonly trace: readonly TraceRow[];
  readonly expect: readonly SceneExpect[];
  /** World scenes (worlds/index.ts): the world runner's own parameters — the runner validates them (an unknown key is its error). */
  readonly world: Readonly<Record<string, unknown>> | null;
  /** A scene that pins a defect not fixed yet: RED is expected and does not block (exit 0 · «알려진 결함») · GREEN = drop this mark. */
  readonly knownDefect: { readonly cell: string; readonly owner: string | null; readonly note: string | null } | null;
  readonly warnings: readonly string[];
}

const SCENE_KEYS = new Set(['schema', 'id', 'title', 'agent', 'brain', 'cassette', 'start', 'tick_min', 'overlay', 'ticks', 'trace', 'expect', 'assumptions', 'world', 'known_defect']);
const TICK_KEYS = new Set(['wake', 'measures', 'boards', 'tabs', 'context', 'situation', 'brain', 'mail', 'detections', 'note']);
const ID_RE = /^[A-Z][A-Z0-9-]{1,79}$/u;
export const AGENT_RE = /^(?:organ:)?[a-z][a-z0-9-]{0,62}$/u;
// Windows cannot make a folder with «:» in its name, and the package that ships these scenes is unpacked there.
export const sceneFolder = (agent: string): string => agent.replace(':', '~');
export const folderAgent = (folder: string): string => folder.replace('~', ':');
const ADDR_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parse one scene text. Returns the scene or the list of errors (never both). Unknown keys are errors (a typo is not a fact). */
export function parseElanSimScene(text: string, where = 'scene'): { scene: ElanSimScene | null; errors: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  let d: unknown;
  try { d = parseYaml(text); } catch (e) { return { scene: null, errors: [`${where}: YAML — ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(d)) return { scene: null, errors: [`${where}: a mapping is required`] };
  if (d.schema !== ELAN_SIM_SCENE_SCHEMA) errors.push(`${where}: schema must be ${ELAN_SIM_SCENE_SCHEMA}`);
  for (const k of Object.keys(d)) if (!SCENE_KEYS.has(k)) errors.push(`${where}: unknown key ${k}`);
  const id = typeof d.id === 'string' ? d.id : '';
  if (!ID_RE.test(id)) errors.push(`${where}: id must match ${ID_RE}`);
  const agent = typeof d.agent === 'string' ? d.agent : '';
  if (!AGENT_RE.test(agent)) errors.push(`${where}: agent must be a loop agent id (${AGENT_RE})`);
  // assumptions: ONE set of the Weave Play assumption shape (simkit-assumptions@1 = elanous.dev/simkit-assumptions/v1 · 내부 문서 `WEAVE-PLAY` §4) — the
  // same key names, no new shape. M0 reads seed · clock · llm; every other key is one warning line and ignored. The file
  // runner resolves `<file>#<set>` via the shared parser before calling this pure parser.
  let seed: number | null = null; let clock: string | null = null; let llm: string | null = null;
  if (d.assumptions !== undefined) {
    const a = d.assumptions;
    if (typeof a === 'string') errors.push(`${where}: assumptions reference requires the file runner`);
    else if (!isObj(a)) errors.push(`${where}: assumptions must be one Weave Play set (mapping) or a <file>#<set> reference`);
    else {
      if (a.seed !== undefined) { if (typeof a.seed === 'number' && Number.isInteger(a.seed)) seed = a.seed; else errors.push(`${where}: assumptions.seed must be an integer`); }
      if (a.clock !== undefined) { if (typeof a.clock === 'string' && !Number.isNaN(Date.parse(a.clock))) clock = new Date(Date.parse(a.clock)).toISOString(); else errors.push(`${where}: assumptions.clock must be an ISO time`); }
      if (a.llm !== undefined) { if (a.llm === 'stub' || a.llm === 'replay') llm = a.llm; else errors.push(`${where}: assumptions.llm must be replay | stub (live 0)`); }
      const ignored = Object.keys(a).filter(k => !['seed', 'clock', 'llm'].includes(k)).sort();
      if (ignored.length) warnings.push(`assumptions: ${ignored.join(' · ')} — M0 는 seed·clock·llm 만 읽는다(나머지 무시)`);
    }
  }
  if (llm !== null && d.brain !== undefined && d.brain !== llm) errors.push(`${where}: brain ${String(d.brain)} ≠ assumptions.llm ${llm} — one of them`);
  const brain = (d.brain ?? llm ?? 'stub') as BrainMode;
  if (!BRAINS.includes(brain)) errors.push(`${where}: brain must be one of ${BRAINS.join(' | ')}`);
  const cassette = typeof d.cassette === 'string' ? d.cassette : null;
  if (clock !== null && d.start !== undefined) errors.push(`${where}: start and assumptions.clock both set — one of them`);
  const start = clock ?? (typeof d.start === 'string' && !Number.isNaN(Date.parse(d.start)) ? new Date(Date.parse(d.start)).toISOString() : '');
  if (!start) errors.push(`${where}: start (or assumptions.clock) must be an ISO time`);
  const tickMin = d.tick_min === undefined ? null : (typeof d.tick_min === 'number' && Number.isInteger(d.tick_min) && d.tick_min > 0 ? d.tick_min : (errors.push(`${where}: tick_min must be a positive integer`), null));

  let overlay: SceneOverlay | null = null;
  if (d.overlay !== undefined) {
    const o = d.overlay;
    if (!isObj(o) || Object.keys(o).some(k => k !== 'replace' && k !== 'merge')) errors.push(`${where}: overlay takes only replace · merge`);
    else {
      const rep = o.replace === undefined ? [] : o.replace;
      const repOk = Array.isArray(rep) && rep.every(r => isObj(r) && typeof r.from === 'string' && !!r.from && typeof r.to === 'string');
      if (!repOk) errors.push(`${where}: overlay.replace must be a list of {from, to} strings`);
      if (o.merge !== undefined && !isObj(o.merge)) errors.push(`${where}: overlay.merge must be a mapping`);
      if (repOk) overlay = { replace: (rep as { from: string; to: string }[]).map(r => ({ from: r.from, to: r.to })), merge: isObj(o.merge) ? o.merge : null };
    }
  }

  const ticks: SceneTick[] = [];
  const rawTicks = d.ticks ?? [];
  if (!Array.isArray(rawTicks)) errors.push(`${where}: ticks must be a list`);
  else rawTicks.forEach((t, i) => {
    const at = `${where}: ticks[${i}]`;
    if (!isObj(t)) { errors.push(`${at} must be a mapping`); return; }
    for (const k of Object.keys(t)) if (!TICK_KEYS.has(k)) errors.push(`${at}: unknown key ${k}`);
    const measures: Record<string, number | null> = {};
    if (t.measures !== undefined) {
      if (!isObj(t.measures)) errors.push(`${at}.measures must be a mapping`);
      else for (const [k, v] of Object.entries(t.measures)) {
        if (v === null || (typeof v === 'number' && Number.isFinite(v))) measures[k] = v as number | null;
        else errors.push(`${at}.measures.${k} must be a number or null`);
      }
    }
    let boards: SceneTick['boards'];
    if (t.boards === null) boards = null;
    else if (t.boards !== undefined) {
      const b = t.boards;
      if (!isObj(b) || typeof b.current !== 'string' || (b.next !== null && b.next !== undefined && typeof b.next !== 'string') || (b.ready !== undefined && !isObj(b.ready))) errors.push(`${at}.boards must be {current, next, ready: {<version>: [{id, priority}]}}`);
      else {
        const ready: Record<string, SceneCell[]> = {};
        for (const [v, cells] of Object.entries(isObj(b.ready) ? b.ready : {})) {
          if (!Array.isArray(cells) || cells.some(c => !isObj(c) || typeof c.id !== 'string')) { errors.push(`${at}.boards.ready.${v} must be a list of {id, priority}`); continue; }
          ready[v] = cells.map(c => ({ id: String((c as Record<string, unknown>).id), priority: typeof (c as Record<string, unknown>).priority === 'string' ? String((c as Record<string, unknown>).priority) : null }));
        }
        boards = { current: b.current, next: typeof b.next === 'string' ? b.next : null, ready };
      }
    }
    const tabs: Record<string, boolean> = {};
    if (t.tabs !== undefined) {
      if (!isObj(t.tabs)) errors.push(`${at}.tabs must be a mapping`);
      else for (const [k, v] of Object.entries(t.tabs)) { if (typeof v === 'boolean') tabs[k] = v; else errors.push(`${at}.tabs.${k} must be true | false`); }
    }
    const context: Record<string, string> = {};
    if (t.context !== undefined) {
      if (!isObj(t.context)) errors.push(`${at}.context must be a mapping «argv joined by spaces» → output`);
      else for (const [k, v] of Object.entries(t.context)) context[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    let brainAnswers: string[] | null = [];
    if (t.brain === null) brainAnswers = null;
    else if (t.brain !== undefined) {
      if (!Array.isArray(t.brain)) errors.push(`${at}.brain must be a list of answers (or null = offline)`);
      else brainAnswers = t.brain.map(a => (typeof a === 'string' ? a : JSON.stringify(a)));
    }
    if (t.wake !== undefined && typeof t.wake !== 'boolean') errors.push(`${at}.wake must be true | false`);
    let detections: SceneDetection[] | undefined;
    if (t.detections !== undefined) {
      const ok = Array.isArray(t.detections) && t.detections.every(d => isObj(d) && typeof d.key === 'string' && /^[A-Za-z][A-Za-z0-9._:-]{0,199}$/u.test(d.key) && typeof d.by === 'string' && ADDR_RE.test(d.by) && typeof d.owner === 'string' && ADDR_RE.test(d.owner) && typeof d.detail === 'string');
      if (!ok) errors.push(`${at}.detections must be a list of {key, by, owner, detail}`);
      else detections = (t.detections as Record<string, unknown>[]).map(d => ({ key: d.key as string, by: d.by as string, owner: d.owner as string, detail: d.detail as string }));
    }
    let mail: SceneMail[] | undefined;
    if (t.mail !== undefined) {
      const ok = Array.isArray(t.mail) && t.mail.every(m => isObj(m) && Number.isSafeInteger(m.id) && (m.id as number) > 0 && typeof m.from === 'string' && ADDR_RE.test(m.from)
        && typeof m.body === 'string' && (m.kind === undefined || typeof m.kind === 'string')
        && (m.refs === undefined || (Array.isArray(m.refs) && m.refs.every(r => typeof r === 'string'))));
      if (!ok) errors.push(`${at}.mail must be a list of {id (positive integer), from (an address), kind?, body, refs?}`);
      else mail = (t.mail as Record<string, unknown>[]).map(m => ({ id: m.id as number, from: m.from as string, body: m.body as string, ...(typeof m.kind === 'string' ? { kind: m.kind } : {}), ...(Array.isArray(m.refs) ? { refs: m.refs as string[] } : {}) }));
    }
    ticks.push({
      wake: t.wake !== false, measures, ...(boards !== undefined ? { boards } : {}), tabs, context,
      situation: typeof t.situation === 'string' ? t.situation : null, brain: brainAnswers, ...(mail ? { mail } : {}), ...(detections ? { detections } : {}),
    });
  });

  const trace: TraceRow[] = [];
  if (d.trace !== undefined) {
    if (!Array.isArray(d.trace)) errors.push(`${where}: trace must be a list`);
    else d.trace.forEach((r, i) => {
      const at = `${where}: trace[${i}]`;
      if (!isObj(r) || typeof r.t !== 'number' || !Number.isInteger(r.t) || r.t < 1) { errors.push(`${at}.t must be a tick number ≥ 1`); return; }
      const from = String(r.from ?? ''); const to = String(r.to ?? ''); const verb = String(r.verb ?? ''); const subject = String(r.subject ?? '');
      if (!ADDR_RE.test(from) || !ADDR_RE.test(to)) errors.push(`${at}: from/to must be addresses`);
      if (!/^[a-z][a-z0-9-]*$/u.test(verb)) errors.push(`${at}: verb must be a lower-case word`);
      if (!subject) errors.push(`${at}: subject is required`);
      trace.push({ t: r.t, from, to, verb, subject });
    });
  }

  if (ticks.length) for (const [i, r] of trace.entries()) if (r.t > ticks.length) { errors.push(`${where}: trace[${i}].t ${r.t} > ticks ${ticks.length} — a trace row after the last tick never runs`); break; }

  const expect: SceneExpect[] = [];
  if (!Array.isArray(d.expect) || !d.expect.length) errors.push(`${where}: expect needs at least one row (a scene without expectations proves nothing)`);
  else d.expect.forEach((e, i) => {
    const at = `${where}: expect[${i}]`;
    if (!isObj(e)) { errors.push(`${at} must be a mapping`); return; }
    for (const k of Object.keys(e)) if (!['tick', 'kind', 'row', 'from', 'to', 'alarm', 'none', 'count', 'defect'].includes(k)) errors.push(`${at}: unknown key ${k}`);
    if (e.count !== undefined && (typeof e.count !== 'number' || !Number.isInteger(e.count) || e.count < 1 || e.none === true)) errors.push(`${at}.count must be an integer ≥ 1 (not with none)`);
    const kind = e.kind as ExpectKind;
    if (!EXPECT_KINDS.includes(kind)) { errors.push(`${at}.kind must be one of ${EXPECT_KINDS.join(' | ')}`); return; }
    const tick = e.tick === undefined ? null : (typeof e.tick === 'number' && Number.isInteger(e.tick) && e.tick >= 1 ? e.tick : (errors.push(`${at}.tick must be ≥ 1`), null));
    if (kind === 'behavior' && (tick === null || typeof e.row !== 'string' || !e.row ||
      Object.keys(e).some(key => !['tick', 'kind', 'row'].includes(key)))) {
      errors.push(`${at}: behavior requires only tick and a behavior row id`);
    }
    if (kind === 'alarm' && !ALARMS.includes(e.alarm as AlarmKind)) errors.push(`${at}.alarm must be one of ${ALARMS.join(' | ')}`);
    if (kind !== 'alarm' && e.alarm !== undefined) errors.push(`${at}.alarm only with kind alarm`);
    if (e.row !== undefined && typeof e.row !== 'string') errors.push(`${at}.row must be a rights row id`);
    if (e.from !== undefined && (typeof e.from !== 'string' || !ADDR_RE.test(e.from))) errors.push(`${at}.from must be an address`);
    if (e.to !== undefined && (typeof e.to !== 'string' || !ADDR_RE.test(e.to))) errors.push(`${at}.to must be an address`);
    if (e.none !== undefined && typeof e.none !== 'boolean') errors.push(`${at}.none must be true | false`);
    if (e.defect !== undefined && typeof e.defect !== 'boolean') errors.push(`${at}.defect must be true | false`);
    expect.push({ tick, kind, ...(typeof e.row === 'string' ? { row: e.row } : {}), ...(typeof e.from === 'string' ? { from: e.from } : {}), ...(typeof e.to === 'string' ? { to: e.to } : {}),
      ...(kind === 'alarm' ? { alarm: e.alarm as AlarmKind } : {}), ...(e.none === true ? { none: true } : {}), ...(typeof e.count === 'number' ? { count: e.count } : {}), ...(e.defect === true ? { defect: true } : {}) });
  });

  let world: Record<string, unknown> | null = null;
  if (d.world !== undefined) { if (isObj(d.world)) world = d.world; else errors.push(`${where}: world must be a mapping (the world runner's parameters)`); }
  let knownDefect: ElanSimScene['knownDefect'] = null;
  if (d.known_defect !== undefined) {
    const k = d.known_defect;
    if (!isObj(k) || typeof k.cell !== 'string' || !ID_RE.test(k.cell) || Object.keys(k).some(x => !['cell', 'owner', 'note'].includes(x))
      || (k.owner !== undefined && (typeof k.owner !== 'string' || !ADDR_RE.test(k.owner))) || (k.note !== undefined && typeof k.note !== 'string')) {
      errors.push(`${where}: known_defect must be {cell: <CELL-ID>, owner?: <ADDRESS>, note?: text}`);
    } else knownDefect = { cell: k.cell, owner: typeof k.owner === 'string' ? k.owner : null, note: typeof k.note === 'string' ? k.note : null };
  }

  const defectRows = expect.filter(e => e.defect).length;
  if (knownDefect && !defectRows) errors.push(`${where}: known_defect needs at least one expect row with defect: true (the rows the defect is allowed to fail)`);
  if (!knownDefect && defectRows) errors.push(`${where}: expect rows with defect: true need a known_defect: mark`);

  if (errors.length) return { scene: null, errors };
  return { scene: { schema: ELAN_SIM_SCENE_SCHEMA, id, title: typeof d.title === 'string' ? d.title : id, agent, brain, cassette, start, seed, tickMin, overlay, ticks, trace, expect, world, knownDefect, warnings }, errors: [] };
}
