// kit/elan-resident/contract — the Elan intelligence contract (ELAN-INTELLIGENCE-CONTRACT · 대표 12-03 16:3x «엘란이 기획만큼 똑똑하지
// 않다»). Pure: readings · the per-tick contract verdict · brain outcomes · activation proof · the missing-organ list.
//
// S: 12-03 the resident Elans (DSP #42181 · GUARDIAN #42191) had brains and still looked dull: GUARDIAN read review_slot_wait_p50
//    18 against ≤ 2 and did nothing (its only organs were mail and cards) · 5 brain turns in 10 min picked the same lease-close
//    (the only choice on the table) · DSP reported idle_hands_with_ready_cells 0 «met» while 2–5 workers idled (the KPI was
//    filtered by the rule gates) · three GUARDIAN KPIs printed `?` · GUARDIAN full-Elan code did not run because the nexus
//    predated the install.
// C: not model intelligence — the wiring between a KPI and an act was missing, and nothing counted the silence.
// Q: what makes «a KPI is breached and the agent does nothing, says nothing» impossible to miss?
// A: every tick, every declared KPI ends in exactly one typed record — `action` (an organ that serves the KPI acts this tick) ·
//    `missing-organ` (organ name + why: not built · declined with a reason · excluded after no effect · named by the brain) ·
//    `unobservable` (a typed reason, never `?`). A breach with an organ that neither acted nor said why = `silence`; a reading
//    with no value and no reason = `blind`. silence + blind = the contract KPI `elan_contract_defects` (target 0). Brain picks
//    get an outcome (done · blocked · no-effect · not-run) the next tick; the same pick with no effect N× leaves the table.
//    A deploy whose sha the running process does not carry past the grace = one repair card.
//
// 세 얼굴: 관측 = <stateRoot>/loop-agents/<id>/elan-contract.json (KPI file) ⊕ <stateRoot>/elan/missing-organs.jsonl ⊕ facts
//   «엘란 계약 …» / 판단 근거 = agent.yaml `elan.contract` (KPI → organs · every number a $policies ref) / 수복과 인계 =
//   missing-organ rows → `eln elan missing-organs` (OP turns them into cells) · silence → one bus line per Elan per window.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// ── readings (c) ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A KPI observer's answer: a value, or a typed reason it cannot be observed. `null` (no value, no reason) is the `?` defect. */
export type KpiReading =
  | { readonly kind: 'value'; readonly value: number }
  | { readonly kind: 'unobservable'; readonly reason: string };

export const valueReading = (value: number): KpiReading => ({ kind: 'value', value });
export const unobservable = (reason: string): KpiReading => ({ kind: 'unobservable', reason: reason.trim() || 'no reason given' });

/** Any raw reading → a typed one. A finite number = value · a `{unobservable: reason}` = typed · everything else (null · NaN ·
 *  '?') = null — the caller passes `whyMissing` when it knows why, otherwise the contract counts it blind. */
export function readingOf(raw: unknown, whyMissing?: string): KpiReading | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return valueReading(raw);
  if (raw && typeof raw === 'object' && typeof (raw as { unobservable?: unknown }).unobservable === 'string') return unobservable((raw as { unobservable: string }).unobservable);
  return whyMissing ? unobservable(whyMissing) : null;
}

/** A reading that carries its observation time: older than `maxAgeMin` = unobservable(stale …) — a receipt from a host that went
 *  down is not today's value (12-03: the land graph read old receipts of down hosts as live). */
export function freshReading(value: number | null, observedAtMs: number | null, nowMs: number, maxAgeMin: number, source: string): KpiReading {
  if (observedAtMs === null || !Number.isFinite(observedAtMs)) return unobservable(`${source}: no observation time`);
  const ageMin = (nowMs - observedAtMs) / 60_000;
  if (ageMin > maxAgeMin) return unobservable(`stale: ${source} ${Math.round(ageMin)}m old > ${maxAgeMin}m`);
  return value === null || !Number.isFinite(value) ? unobservable(`${source}: no value`) : valueReading(value);
}

export const readingLine = (r: KpiReading | null): string => (r === null ? '?(blind)' : r.kind === 'value' ? String(r.value) : `unobservable(${r.reason})`);

// ── the contract spec (agent.yaml `elan.contract`) ───────────────────────────────────────────────────────────────

export interface ElanContractSpec {
  /** KPI name → the organs (this body's action ids) that serve it — the agent's organ registry. */
  readonly organs: Readonly<Record<string, readonly string[]>>;
  /** Organs a procedure graph runs (not the pulse body): organ → the graph and its organ file under the agent home. The graph
   *  writes `{ at, acted: [{ target, ok, line }], declined }` each run; the pulse reads it as the organ's act or its decline. */
  readonly graphOrgans?: Readonly<Record<string, { readonly graph: string; readonly file: string }>>;
  /** silence / blind defects reach the bus at most once per this many minutes per Elan. */
  readonly silenceBusEveryMin: number;
  /** a deploy whose sha this process does not run past this many minutes = a repair card. */
  readonly activationGraceMin: number;
  /** who gets the activation repair card (an address). */
  readonly repairTo: string;
}

// ── the per-tick verdict (a) ─────────────────────────────────────────────────────────────────────────────────────

export interface ContractKpi {
  readonly name: string;
  readonly dir: 'at_most' | 'at_least';
  readonly target: number;
  readonly reading: KpiReading | null;
  /** Time recorded by the measurement source, not the time it was read. */
  readonly observedAt?: string;
  /** A required observation source is broken, rather than a known, acceptable absence. */
  readonly observationDefect?: boolean;
}
export type ContractRecord =
  | { readonly kind: 'action'; readonly kpi: string; readonly organ: string; readonly target: string; readonly via: 'rules' | 'brain' | 'acted' }
  | { readonly kind: 'missing-organ'; readonly kpi: string; readonly organ: string; readonly why: string; readonly source: 'contract' | 'brain' | 'outcome' }
  | { readonly kind: 'unobservable'; readonly kpi: string; readonly reason: string }
  | { readonly kind: 'blind'; readonly kpi: string }
  | { readonly kind: 'silence'; readonly kpi: string; readonly organs: readonly string[] };

export interface ContractInput {
  readonly kpis: readonly ContractKpi[];
  /** what runs this tick: planned (rules ⊕ brain) and already acted (a pulse body) — `${action}:${target}` keys with origin. */
  readonly acts: ReadonlyArray<{ readonly action: string; readonly target: string; readonly via: 'rules' | 'brain' | 'acted' }>;
  /** the body's action ids (an organ named in the contract but absent here is not built). */
  readonly available: ReadonlySet<string>;
  /** organ → why it could not act this tick (the body says so · no reason = silence). */
  readonly declined: Readonly<Record<string, string>>;
  /** missing organs the brain named this tick (`missing: [{organ, why}]`). */
  readonly brainMissing: ReadonlyArray<{ readonly organ: string; readonly why: string }>;
  /** organs taken off the table after no effect (organ → why). */
  readonly excluded: Readonly<Record<string, string>>;
}
export interface ContractVerdict {
  readonly records: readonly ContractRecord[];
  readonly breached: readonly string[];
  readonly observationDefects: readonly { readonly kpi: string; readonly reason: string }[];
  readonly defects: number;
  readonly counts: { readonly action: number; readonly missingOrgan: number; readonly unobservable: number; readonly blind: number; readonly silence: number };
  readonly line: string;
}

export const kpiBreached = (k: ContractKpi): boolean | null =>
  k.reading?.kind !== 'value' ? null : k.dir === 'at_most' ? k.reading.value > k.target : k.reading.value < k.target;

/** Pure: one record per KPI (a breach may carry several action / missing-organ rows) — never zero for a breach. */
export function evaluateContract(spec: Pick<ElanContractSpec, 'organs'>, input: ContractInput): ContractVerdict {
  const records: ContractRecord[] = []; const breached: string[] = [];
  // the brain's «missing organ» answers are not per KPI: each lands once — on the breached KPI that declares it, else the first one
  const isBreached = (k: ContractKpi): boolean => kpiBreached(k) === true;
  const brainHome = new Map(input.brainMissing.map(m => [m.organ, (input.kpis.find(k => isBreached(k) && (spec.organs[k.name] ?? []).includes(m.organ)) ?? input.kpis.find(isBreached))?.name]));
  for (const k of input.kpis) {
    if (k.reading === null) { records.push({ kind: 'blind', kpi: k.name }); continue; }
    if (k.reading.kind === 'unobservable') { records.push({ kind: 'unobservable', kpi: k.name, reason: k.reading.reason }); continue; }
    if (!kpiBreached(k)) continue;
    breached.push(k.name);
    const organs = spec.organs[k.name] ?? [];
    const acts = input.acts.filter(a => organs.includes(a.action));
    if (acts.length) { for (const a of acts) records.push({ kind: 'action', kpi: k.name, organ: a.action, target: a.target, via: a.via }); continue; }
    const named: ContractRecord[] = [];
    if (!organs.length) named.push({ kind: 'missing-organ', kpi: k.name, organ: `${k.name}:unassigned`, why: 'no organ declared for this KPI (elan.contract.organs)', source: 'contract' });
    const silent: string[] = [];
    for (const o of organs) {
      if (input.excluded[o]) named.push({ kind: 'missing-organ', kpi: k.name, organ: o, why: input.excluded[o]!, source: 'outcome' });
      else if (!input.available.has(o)) named.push({ kind: 'missing-organ', kpi: k.name, organ: o, why: 'declared in elan.contract but the body has no such action (not built)', source: 'contract' });
      else if (input.declined[o]) named.push({ kind: 'missing-organ', kpi: k.name, organ: o, why: `organ could not act: ${input.declined[o]}`, source: 'contract' });
      else silent.push(o);
    }
    for (const m of input.brainMissing) if (brainHome.get(m.organ) === k.name && !named.some(r => r.kind === 'missing-organ' && r.organ === m.organ)) named.push({ kind: 'missing-organ', kpi: k.name, organ: m.organ, why: m.why, source: 'brain' });
    // an organ that neither acted nor said why is silence even when another row names something (the contract asks every organ)
    if (silent.length) records.push({ kind: 'silence', kpi: k.name, organs: silent });
    records.push(...named);
  }
  const c = (kind: ContractRecord['kind']): number => records.filter(r => r.kind === kind).length;
  const counts = { action: c('action'), missingOrgan: c('missing-organ'), unobservable: c('unobservable'), blind: c('blind'), silence: c('silence') };
  const observationDefects = input.kpis.flatMap(k => k.observationDefect && k.reading?.kind === 'unobservable' ? [{ kpi: k.name, reason: k.reading.reason }] : []);
  const defects = counts.blind + counts.silence + observationDefects.length;
  const line = `엘란 계약 — 위반 ${breached.length}${breached.length ? `(${breached.join('·')})` : ''} · 행동 ${counts.action} · 없는 기관 ${counts.missingOrgan} · 관측 불가 ${counts.unobservable} · 결함 ${defects}(침묵 ${counts.silence} · 눈 감음 ${counts.blind} · 관측원 장애 ${observationDefects.length})`;
  return { records, breached, observationDefects, defects, counts, line };
}

// ── bodyless organs (ELAN-BODYLESS-ORGAN-RUNTIME · OP 12-19) ──────────────────────────────────────────────────────────

/** The organ a breached KPI is routed to when every organ the contract names for it has no body here: the shared prescription
 *  ladder (kit/elan-resident/ladder.ts · owner → GUARDIAN → OP). */
export const ELAN_RX_LADDER_ORGAN = 'rx-ladder';
/** The lint code of a contract organ with no body in this runtime (one card per organ · never a brain «idle organ»). */
export const BODYLESS_LINT = 'contract-bodyless-organ';

/** Pure: the contract organs this body cannot run (not an action · not a graph organ the runtime added to the actions). */
export function bodylessOrgans(organs: Readonly<Record<string, readonly string[]>>, available: ReadonlySet<string>): string[] {
  return [...new Set(Object.values(organs).flat())].filter(o => !available.has(o) && o !== ELAN_RX_LADDER_ORGAN).sort();
}

/** Pure: the contract organs with the bodyless ones taken out · a KPI left with none (it named only bodyless organs) is routed to
 *  the ladder organ — a KPI that never named an organ keeps its `:unassigned` row (that is a contract gap, not a bodyless one). */
export function routeBodyless(organs: Readonly<Record<string, readonly string[]>>, bodyless: ReadonlySet<string>): { organs: Record<string, string[]>; routed: string[] } {
  const out: Record<string, string[]> = {}; const routed: string[] = [];
  for (const [kpi, list] of Object.entries(organs)) {
    const kept = list.filter(o => !bodyless.has(o));
    if (list.length && !kept.length) { out[kpi] = [ELAN_RX_LADDER_ORGAN]; routed.push(kpi); } else out[kpi] = kept;
  }
  return { organs: out, routed };
}

// ── brain outcomes (coordinator 12-03 «picks logged with empty result») ───────────────────────────────────────────

export type PickResult = 'done' | 'blocked' | 'no-effect' | 'not-run';
export interface PickOutcome { readonly at: string; readonly key: string; readonly result: PickResult; readonly reason: string }
export interface LastPicks { readonly at: string; readonly demand: number | null; readonly kpi: number | null; readonly picks: readonly string[] }

/** Pure: what became of the last turn's picks. `acted` / `failStreak` = the runtime state · `results` = a body's own result per
 *  key (a pulse body that ran them) · an act that ran OK but left demand and KPI no better = no-effect. */
export function pickOutcomes(last: LastPicks, now: { demand: number | null; kpi: number | null; at: string; kpiDir?: 'at_most' | 'at_least' }, acted: Readonly<Record<string, string>>,
  failStreak: Readonly<Record<string, number | { readonly n: number }>>, results: Readonly<Record<string, { ok: boolean; line: string }>> = {}): PickOutcome[] {
  const since = Date.parse(last.at);
  const better = (a: number | null, b: number | null): boolean => a !== null && b !== null && b < a;
  // an at_least KPI (greens_per_hour) improves UP; demand is always «lower is better»
  const kpiBetter = now.kpiDir === 'at_least' ? better(now.kpi, last.kpi) : better(last.kpi, now.kpi);
  const improved = better(last.demand, now.demand) || kpiBetter;
  return last.picks.map(key => {
    const r = results[key];
    if (r && !r.ok) return { at: now.at, key, result: 'blocked' as const, reason: r.line.slice(0, 160) || 'blocked' };
    const fs = failStreak[key];
    const fails = typeof fs === 'number' ? fs : fs?.n ?? 0;
    if (!r && fails > 0) return { at: now.at, key, result: 'blocked' as const, reason: `action failed ×${fails}` };
    const ran = r?.ok || (acted[key] !== undefined && Date.parse(acted[key]!) >= since);
    if (!ran) return { at: now.at, key, result: 'not-run' as const, reason: 'not executed since the pick' };
    return improved ? { at: now.at, key, result: 'done' as const, reason: `demand ${last.demand}→${now.demand} · kpi ${last.kpi}→${now.kpi}` }
      : { at: now.at, key, result: 'no-effect' as const, reason: `ran, demand ${last.demand}→${now.demand} · kpi ${last.kpi}→${now.kpi}` };
  });
}

/** Pure: (action, target) pairs to take off the table — no effect (or blocked) `after` times within the kept outcomes. */
export function excludedPicks(outcomes: readonly PickOutcome[], after: number): Map<string, string> {
  const n = new Map<string, number>();
  for (const o of outcomes) if (o.result === 'no-effect' || o.result === 'blocked') n.set(o.key, (n.get(o.key) ?? 0) + 1);
  return new Map([...n].filter(([, c]) => after > 0 && c >= after).map(([k, c]) => [k, `pick ${k} had no effect ×${c} — off the brain's table (an organ that moves this KPI is missing)`]));
}

export const outcomesPromptLines = (outcomes: readonly PickOutcome[], n: number): string[] =>
  outcomes.slice(-n).map(o => `- ${o.at.slice(11, 16)}Z ${o.key} → ${o.result} (${o.reason})`);

// ── activation proof (c) ─────────────────────────────────────────────────────────────────────────────────────────

export interface BuildFacts {
  /** the sha the running process loaded (null = unknown). */
  readonly runningSha: string | null;
  /** when the running process started (ms). */
  readonly startedAtMs: number;
  /** the sha installed now and when it was installed (null = unknown). */
  readonly deployedSha: string | null;
  readonly deployedAtMs: number | null;
}
export interface VersionDriftRow {
  readonly component: string;
  readonly runningSha: string | null;
  readonly startedAtMs: number | null;
  readonly deployedSha: string | null;
  readonly deployedAtMs: number | null;
}
export interface VersionDriftMetric {
  readonly count: number;
  readonly observable: boolean;
  readonly line: string;
  readonly startupLines: readonly string[];
}

export const VERSION_DRIFT_SERVICE = 'service';
export const VERSION_DRIFT_TRIGGER_RUNNER = 'trigger-runner';

/** Pure: compare every resident startup revision and time with the current deployed revision and time. */
export function versionDriftMetric(rows: readonly VersionDriftRow[], unavailable = 0): VersionDriftMetric {
  const sha = (value: string | null): value is string => typeof value === 'string' && /^[0-9a-f]{7,40}$/iu.test(value);
  const validTime = (value: number | null): value is number => value !== null && Number.isFinite(value) && value > 0;
  const unknown = unavailable + rows.filter(row => !sha(row.runningSha) || !sha(row.deployedSha) || !validTime(row.startedAtMs) || !validTime(row.deployedAtMs)).length;
  const count = rows.filter(row => sha(row.runningSha) && sha(row.deployedSha) && validTime(row.startedAtMs) && validTime(row.deployedAtMs)
    && !row.runningSha.toLowerCase().startsWith(row.deployedSha.toLowerCase()) && !row.deployedSha.toLowerCase().startsWith(row.runningSha.toLowerCase())).length;
  const startupLines = rows.map(row => `${row.component} startup version ${row.runningSha ?? '?'} at ${typeof row.startedAtMs === 'number' && Number.isFinite(row.startedAtMs) ? new Date(row.startedAtMs).toISOString() : 'unknown'} · current version ${row.deployedSha ?? '?'} at ${validTime(row.deployedAtMs) ? new Date(row.deployedAtMs).toISOString() : 'unknown'}`);
  return { count, observable: unknown === 0, line: unknown === 0 ? `version drift ${count}` : `version drift unknown (${unknown})`, startupLines };
}

export const versionDriftLedgerPath = (stateRoot: string): string => join(stateRoot, 'elan', 'version-drift.json');

function readVersionDriftRows(stateRoot: string): VersionDriftRow[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(versionDriftLedgerPath(stateRoot), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    return Object.entries(parsed).flatMap(([component, value]) => value && typeof value === 'object' && !Array.isArray(value)
      ? [{ ...(value as Omit<VersionDriftRow, 'component'>), component }]
      : []).filter(row => typeof row.component === 'string');
  } catch { return []; }
}

export function readVersionDriftMetric(stateRoot: string): VersionDriftMetric {
  return versionDriftMetric(readVersionDriftRows(stateRoot));
}

/** Read the startup facts persisted by the shipped resident entrypoints (msg service and ELS holder). */
export function residentVersionDriftMetric(stateRoot: string, build: BuildFacts | null): VersionDriftMetric {
  const rows: VersionDriftRow[] = [];
  const deployedSha = build?.deployedSha ?? null;
  const deployedAtMs = build?.deployedAtMs ?? null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, 'control', 'ledger.json'), 'utf8'));
    if (Array.isArray(parsed)) {
      const service = parsed.find(row => row && typeof row === 'object' && (row as { name?: unknown }).name === 'msg-sse') as { attrs?: unknown } | undefined;
      const attrs = service?.attrs && typeof service.attrs === 'object' ? service.attrs as Record<string, unknown> : null;
      if (attrs) rows.push({ component: VERSION_DRIFT_SERVICE,
        runningSha: typeof attrs.runningSha === 'string' ? attrs.runningSha : null,
        startedAtMs: typeof attrs.startedAtMs === 'number' ? attrs.startedAtMs : null, deployedSha, deployedAtMs });
    }
  } catch { /* absent service ledger is an unreadable source, not a fabricated current row */ }
  try {
    const holders = readdirSync(join(stateRoot, 'els', 'holders')).filter(name => name.endsWith('.json'));
    const facts = holders.flatMap(name => {
      try {
        const parsed = JSON.parse(readFileSync(join(stateRoot, 'els', 'holders', name), 'utf8')) as Record<string, unknown>;
        return typeof parsed.holderStartedAt === 'number' || typeof parsed.holderSourceHead === 'string'
          ? [{ runningSha: typeof parsed.holderSourceHead === 'string' ? parsed.holderSourceHead : null,
            startedAtMs: typeof parsed.holderStartedAt === 'number' ? parsed.holderStartedAt : null }] : [];
      } catch { return []; }
    }).sort((a, b) => (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0));
    if (facts.length) rows.push({ component: VERSION_DRIFT_TRIGGER_RUNNER, ...facts[0], deployedSha, deployedAtMs });
  } catch { /* no holder has started yet */ }
  return rows.length ? versionDriftMetric(rows) : readVersionDriftMetric(stateRoot);
}

/** Record the current startup fact and return the product's aggregate over every resident component seen in this state root. */
export function recordVersionDriftMetric(stateRoot: string, component: string, build: BuildFacts | null): VersionDriftMetric {
  const path = versionDriftLedgerPath(stateRoot);
  let rows = readVersionDriftRows(stateRoot);
  rows = [...rows.filter(row => row.component !== component), {
    component,
    runningSha: build?.runningSha ?? null,
    startedAtMs: build?.startedAtMs ?? null,
    deployedSha: build?.deployedSha ?? null,
    deployedAtMs: build?.deployedAtMs ?? null,
  }];
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(rows.map(row => [row.component, row]))));
    renameSync(tmp, path);
  } catch { /* The returned metric remains the live observation. */ }
  return versionDriftMetric(rows);
}
export type ActivationVerdict =
  | { readonly state: 'current'; readonly line: string }
  | { readonly state: 'unknown'; readonly line: string }
  | { readonly state: 'pending'; readonly line: string }
  | { readonly state: 'stale'; readonly line: string; readonly deployedSha: string; readonly ageMin: number };

/** Pure: is the deployed build running? A process that started before the deploy (or loaded another sha) past `graceMin` = stale. */
export function activationVerdict(b: BuildFacts | null, nowMs: number, graceMin: number): ActivationVerdict {
  if (!b) return { state: 'unknown', line: '빌드 모름(activation 포트 없음)' };
  const knownSha = (sha: string | null): sha is string => typeof sha === 'string' && /^[0-9a-f]{7,40}$/iu.test(sha);
  const run = knownSha(b.runningSha) ? b.runningSha.slice(0, 10) : '?';
  if (!knownSha(b.deployedSha) || b.deployedAtMs === null || !Number.isFinite(nowMs) || nowMs <= 0
    || !Number.isFinite(b.deployedAtMs) || b.deployedAtMs <= 0 || b.deployedAtMs > nowMs
    || !Number.isFinite(b.startedAtMs) || b.startedAtMs <= 0 || b.startedAtMs > nowMs)
    return { state: 'unknown', line: `빌드 ${run} · 배포 모름` };
  // Start time alone cannot identify the running revision, including after a same-SHA reinstall.
  if (!knownSha(b.runningSha)) return { state: 'unknown', line: 'Build ? · running version unknown' };
  const behind = !(b.runningSha.toLowerCase().startsWith(b.deployedSha.toLowerCase()) || b.deployedSha.toLowerCase().startsWith(b.runningSha.toLowerCase()));
  if (!behind) return { state: 'current', line: `빌드 ${run} (배포와 같음)` };
  const ageMin = (nowMs - b.deployedAtMs) / 60_000;
  const olderProcess = b.startedAtMs < b.deployedAtMs;
  const line = `빌드 ${run} · 배포 ${b.deployedSha.slice(0, 10)} ${Math.round(ageMin)}분 전${olderProcess ? ' · 이 프로세스는 배포 전에 떴다' : ''}`;
  return ageMin > graceMin ? { state: 'stale', line, deployedSha: b.deployedSha, ageMin } : { state: 'pending', line };
}

// ── graph organs (an organ a procedure graph runs) ──────────────────────────────────────────────────────────────

/** The file a graph organ writes each run (under the agent home · `elan.contract.graph_organs.<organ>.file`). */
export interface GraphOrganChoice { readonly action: string; readonly target: string; readonly why: string }
export interface GraphOrganFile {
  readonly at: string;
  readonly graph?: string;
  readonly acted: ReadonlyArray<{ readonly target: string; readonly ok: boolean; readonly line: string }>;
  /** why the organ did not move its KPI this run (null = nothing to decline). */
  readonly declined: string | null;
  /** Optional observation lines surfaced by an observer graph organ while fresh. */
  readonly facts?: readonly string[];
  /** Optional closed-table choices surfaced by an observer graph organ while fresh. */
  readonly choices?: readonly GraphOrganChoice[];
  /** Optional outcomes of brain picks executed by this graph organ on this run. */
  readonly pickResults?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
}
export function writeGraphOrganFile(agentHome: string, file: string, f: GraphOrganFile): void {
  const p = join(agentHome, file); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(f)); renameSync(t, p);
}
/** Pure-ish: each graph organ's last run → acts (`organ:target` → the run's at) and declines (organ → why). A missing or stale file
 *  is a decline with that reason — a graph organ that did not run is never silence. */
export function readGraphOrgans(spec: ElanContractSpec['graphOrgans'], agentHome: string, nowMs: number, maxAgeMin: number,
  seen: Readonly<Record<string, string>> = {}): { acted: Record<string, string>; declined: Record<string, string>; seen: Record<string, string>;
    facts: string[]; choices: GraphOrganChoice[]; pickResults: Record<string, { ok: boolean; line: string }> } {
  const acted: Record<string, string> = {}; const declined: Record<string, string> = {}; const next: Record<string, string> = { ...seen };
  const facts: string[] = []; const choices: GraphOrganChoice[] = []; const seenChoices = new Set<string>();
  const pickResults: Record<string, { ok: boolean; line: string }> = {};
  for (const [organ, g] of Object.entries(spec ?? {})) {
    let f: GraphOrganFile | null = null;
    try { f = JSON.parse(readFileSync(join(agentHome, g.file), 'utf8')) as GraphOrganFile; } catch { f = null; }
    if (!f || typeof f.at !== 'string') { declined[organ] = `graph ${g.graph} has not written ${g.file} yet`; continue; }
    const ageMin = (nowMs - Date.parse(f.at)) / 60_000;
    if (!(ageMin <= maxAgeMin)) { declined[organ] = `graph ${g.graph} last ran ${Math.round(ageMin)}m ago > ${maxAgeMin}m`; continue; }
    // One graph run is one act: a run the previous pulse already read (`seen[organ] === f.at`) is not reported again.
    if (seen[organ] !== f.at) {
      for (const a of f.acted ?? []) if (a.ok) acted[`${organ}:${a.target}`] = f.at;
      if (f.pickResults) Object.assign(pickResults, f.pickResults);
    }
    for (const line of f.facts ?? []) if (typeof line === 'string' && line.trim()) facts.push(line);
    for (const c of f.choices ?? []) {
      if (!c || typeof c.action !== 'string' || typeof c.target !== 'string') continue;
      const key = `${c.action}:${c.target}`;
      if (!seenChoices.has(key)) { seenChoices.add(key); choices.push({ action: c.action, target: c.target, why: typeof c.why === 'string' ? c.why : '' }); }
    }
    next[organ] = f.at;
    if (f.declined) declined[organ] = f.declined;
  }
  return { acted, declined, seen: next, facts, choices, pickResults };
}

// ── files ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const elanContractPath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'elan-contract.json');
export const missingOrgansPath = (stateRoot: string): string => join(stateRoot, 'elan', 'missing-organs.jsonl');
export const pickOutcomesPath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'elan-outcomes.jsonl');

export interface ElanContractFile {
  readonly at: string; readonly agent: string; readonly build: string;
  /** the contract KPI file (agent.yaml kpis `from: { file: elan-contract.json, path: kpi.defects }`). */
  readonly kpi: { readonly defects: number; readonly silence: number; readonly blind: number; readonly missing_organs: number; readonly actions: number; readonly unobservable: number; readonly observation_defects?: number };
  readonly records: readonly ContractRecord[];
  /** Aggregate over the resident components in this state root. */
  readonly versionDrift?: VersionDriftMetric;
  /** The current component's own row, retained for per-resident audit detail. */
  readonly versionDriftComponent?: VersionDriftMetric;
}
export function writeContractFile(stateRoot: string, f: ElanContractFile): void {
  const p = elanContractPath(stateRoot, f.agent); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(f)); renameSync(t, p);
}
export function appendJsonl(path: string, row: unknown): void { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); }

export interface MissingOrganRow { readonly at: string; readonly agent: string; readonly kpi: string; readonly organ: string; readonly why: string; readonly source: string }
export interface MissingOrganItem { readonly agent: string; readonly organ: string; readonly kpis: readonly string[]; readonly count: number; readonly firstAt: string; readonly lastAt: string; readonly why: string; readonly sources: readonly string[] }

/** Pure: the list OP turns into cells — one item per (agent, organ) · newest why · most frequent first. */
export function aggregateMissingOrgans(rows: readonly MissingOrganRow[], sinceMs = 0): MissingOrganItem[] {
  const m = new Map<string, { agent: string; organ: string; kpis: Set<string>; count: number; firstAt: string; lastAt: string; why: string; sources: Set<string> }>();
  for (const r of rows) {
    if (Date.parse(r.at) < sinceMs) continue;
    const k = `${r.agent}\u0000${r.organ}`;
    const e = m.get(k) ?? { agent: r.agent, organ: r.organ, kpis: new Set<string>(), count: 0, firstAt: r.at, lastAt: r.at, why: r.why, sources: new Set<string>() };
    e.kpis.add(r.kpi); e.sources.add(r.source); e.count += 1;
    if (r.at < e.firstAt) e.firstAt = r.at;
    if (r.at >= e.lastAt) { e.lastAt = r.at; e.why = r.why; }
    m.set(k, e);
  }
  return [...m.values()].map(e => ({ agent: e.agent, organ: e.organ, kpis: [...e.kpis].sort(), count: e.count, firstAt: e.firstAt, lastAt: e.lastAt, why: e.why, sources: [...e.sources].sort() }))
    .sort((a, b) => b.count - a.count || a.agent.localeCompare(b.agent) || a.organ.localeCompare(b.organ));
}
export function readMissingOrgans(stateRoot: string): MissingOrganRow[] {
  const p = missingOrgansPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').flatMap(l => { try { const j = JSON.parse(l) as MissingOrganRow; return j && typeof j.organ === 'string' ? [j] : []; } catch { return []; } });
}
