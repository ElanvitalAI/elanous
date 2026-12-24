// kit/res-organs/situation-board — GUARDIAN-SITUATION-BOARD-HEAL (대표 12-19 08:5x «전체 상황 조망을 수호자가 못 보고 있다 · 리터럴로
// 박혀 있는 상황도 모르고 · 상황별로 수리해서 레인에 넣을 줄도 모른다»).
//
// One board — a DERIVED VIEW over the ledgers that already exist (host registry health · world actor meta · stage-slots lane
// open/closed · knob freezes · the spot fleet · the brain door · the mail store). No new ledger (대표 12-19 «중복 원장 금지»).
// Every resource row = lifecycle state (seat-state/OP/RESOURCE-ADMISSION-LIFECYCLE.md) · age · reason · the rule that blocks it
// (source:key = value · in the world ledger or not) · the ladder its reason class names (door → remeasure → back / hand over).
// The pulse puts the block first in the brain turn's facts and runs the ladder (ladderStep) on rows past act_after_min.
//
// 세 얼굴: 관측 = the block (renderBoard) / 판단 근거 = graphs/policies/guardian-situation-board.yaml classes (first match) /
//   수복과 인계 = ladderStep: the class door once → remeasure → still blocked or no door = one OP line (the pulse posts it).
import { parse } from 'yaml';

export type Lifecycle = 'requested' | 'provisioning' | 'probing' | 'ready-checked' | 'canary' | 'live' | 'draining' | 'quarantined' | 'retired';
export type Axis = 'host' | 'lane' | 'spot' | 'fleet' | 'knob' | 'llm' | 'mail' | 'dr';

export interface RuleRef { readonly source: string; readonly key: string; readonly ledger: boolean }
export interface BoardClass {
  readonly id: string; readonly match: RegExp; readonly expected: boolean; readonly state: Lifecycle | null;
  readonly rule: RuleRef | null; readonly door: string | null; readonly escalate: string | null;
  readonly remeasure: string; readonly back: string;
}
/** One DR readiness item: a local ledger (tsv · newest matching row) or a remote probe. */
export interface DrItem {
  readonly repairGraph?: string | null;
  readonly id: string; readonly label: string;
  readonly tsv: string | null; readonly time: string | null; readonly where: { readonly col: string; readonly eq: string } | null;
  readonly ok: { readonly col: string; readonly prefix: string } | null; readonly version: string | null;
  readonly maxAgeMin: number | null; readonly ladder: string | null; readonly remote: string | null;
}
export interface BoardPolicy {
  readonly drDailyCap: number; readonly drCardAfter: number; readonly backupReceipt: string;
  readonly remoteTimeoutMs: number; readonly backupRpoKey: string; readonly brokenDays: number;
  readonly historyRows: number; readonly maxNameClaims: number;
  readonly actAfterMin: number; readonly remeasureMin: number; readonly mailUnansweredAfterMin: number; readonly mailWindowH: number; readonly spotRecentH: number; readonly linesMax: number;
  readonly states: readonly Lifecycle[]; readonly classes: readonly BoardClass[]; readonly dr: readonly DrItem[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseBoardPolicy(text: string): { policy: BoardPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let j: Obj;
  try { const v = parse(text) as unknown; if (!isObj(v)) return { policy: null, errors: ['not a mapping'] }; j = v; } catch (e) { return { policy: null, errors: [`bad yaml ${String(e).slice(0, 120)}`] }; }
  const num = (k: string): number => { const v = j[k]; if (typeof v !== 'number' || !(v >= 0)) { errors.push(`${k}: number required`); return 0; } return v; };
  const bounded = (v: number, max: number) => Math.max(1, Math.min(max, Math.floor(v)));
  const states = (Array.isArray(j.states) ? j.states : []).filter((s): s is Lifecycle => typeof s === 'string') as Lifecycle[];
  if (!states.length) errors.push('states: list required');
  const classes: BoardClass[] = [];
  for (const [i, c] of (Array.isArray(j.classes) ? j.classes : []).entries()) {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.match !== 'string') { errors.push(`classes[${i}]: id · match required`); continue; }
    let match: RegExp; try { match = new RegExp(c.match, 'iu'); } catch { errors.push(`classes[${i}].match: bad regex`); continue; }
    const st = typeof c.state === 'string' ? c.state as Lifecycle : null;
    if (st && !states.includes(st)) errors.push(`classes[${i}].state: ${st} not in states`);
    const r = isObj(c.rule) && typeof c.rule.source === 'string' && typeof c.rule.key === 'string' ? { source: c.rule.source, key: c.rule.key, ledger: c.rule.ledger === true } : null;
    classes.push({ id: c.id, match, expected: c.expected === true, state: st, rule: r, door: typeof c.door === 'string' ? c.door : null,
      escalate: typeof c.escalate === 'string' ? c.escalate : null, remeasure: typeof c.remeasure === 'string' ? c.remeasure : '', back: typeof c.back === 'string' ? c.back : '' });
  }
  if (!classes.length) errors.push('classes: list required');
  const sOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const dr: DrItem[] = (Array.isArray(j.dr) ? j.dr : []).flatMap(d => (isObj(d) && typeof d.id === 'string' && typeof d.label === 'string'
    ? [{ repairGraph: sOrNull(d.repair_graph), id: d.id, label: d.label, tsv: sOrNull(d.tsv), time: sOrNull(d.time),
      where: isObj(d.where) && typeof d.where.col === 'string' && typeof d.where.eq === 'string' ? { col: d.where.col, eq: d.where.eq } : null,
      ok: isObj(d.ok) && typeof d.ok.col === 'string' && typeof d.ok.prefix === 'string' ? { col: d.ok.col, prefix: d.ok.prefix } : null,
      version: sOrNull(d.version), maxAgeMin: typeof d.max_age_min === 'number' ? bounded(d.max_age_min, 525600) : null, ladder: sOrNull(d.ladder), remote: sOrNull(d.remote) }] : []));
  if (typeof j.backup_rpo_key !== 'string') errors.push('backup_rpo_key required');
  const historyRows = bounded(num('liveness_history_rows'), 512);
  if (!sOrNull(j.backup_receipt)) errors.push('backup_receipt required');
  const policy: BoardPolicy = {
    drDailyCap: bounded(num('dr_daily_cap'), 24), drCardAfter: bounded(num('dr_card_after'), 24), backupReceipt: String(j.backup_receipt),
    remoteTimeoutMs: bounded(num('remote_timeout_ms'), 10000), backupRpoKey: String(j.backup_rpo_key),
    historyRows, brokenDays: bounded(num('broken_days'), historyRows), maxNameClaims: bounded(num('max_name_claims'), 100),
    actAfterMin: num('act_after_min'), remeasureMin: num('remeasure_min'), mailUnansweredAfterMin: num('mail_unanswered_after_min'), mailWindowH: num('mail_window_h'),
    spotRecentH: num('spot_recent_h'), linesMax: num('lines_max'), states, classes, dr };
  return errors.length ? { policy: null, errors } : { policy, errors };
}

/** Pure: the value at a dotted key of a parsed YAML/JSON document (undefined = absent). */
export function valueAt(doc: unknown, key: string): unknown {
  let v: unknown = doc;
  for (const k of key.split('.')) { if (!isObj(v)) return undefined; v = v[k]; }
  return v;
}

// ── input: what the live reader (situation-board-live.ts) hands over — every field is read from an existing ledger ──────────
export interface HostIn {
  readonly host: string; readonly kind: 'local' | 'spot' | 'hq' | 'vm';
  /** registry health (ready · degraded · reserved · down · unhealthy · retired …) */
  readonly health: string;
  /** the registry state (active · retired …) */
  readonly state: string;
  /** meta.healthNote / meta.diskHold.why / readiness reason · null = none */
  readonly note: string | null;
  /** since when the note / hold holds (meta.diskHold.since · readiness.at) · null = unknown (the board's first sight is used) */
  readonly since: string | null;
  /** newest failing transport observation (push / ssh) in the observation window · null = none */
  readonly transport?: { readonly signal: string; readonly rc: number | null; readonly at: string; readonly detail: string } | null;
}
export interface LaneIn { readonly stage: string; readonly host: string; readonly why: string }
export interface FreezeIn { readonly stage: string; readonly knob: string; readonly at: string; readonly queue: number | null; readonly why: string }
export interface SpotIn { readonly host: string; readonly state: string; readonly stateAt: string; readonly launchedAt: string; readonly why: string | null; readonly instance: boolean }
export interface LlmIn { readonly host: string; readonly provider: string; readonly account: string; readonly canThink: boolean; readonly why: string | null; readonly since: string | null }
export interface MailIn { readonly id: number; readonly from: string; readonly at: string; readonly body: string }
export interface DrIn {
  readonly receiptAt?: string | null;
  readonly status?: 'measured' | 'unreachable'; readonly since?: string | null;
  readonly id: string; readonly at: string | null; readonly ok: boolean | null; readonly version?: string | null; readonly why?: string }
export interface BoardInput {
  readonly nowMs: number;
  readonly hosts: readonly HostIn[] | null;
  readonly lanes: readonly LaneIn[] | null;
  readonly freezes: readonly FreezeIn[] | null;
  readonly spots: readonly SpotIn[] | null;
  readonly llm: readonly LlmIn[] | null;
  readonly mail: readonly MailIn[] | null;
  readonly dr: readonly DrIn[];
  /** the installed eln version of this HQ (DR: image version = installed version) · null = unknown */
  readonly installed?: string | null;
  /** the rule values read from their sources (`source:key` → value · absent = unread) */
  readonly ruleValues: Readonly<Record<string, unknown>>;
  /** first sight of each blocked row (`axis:id:class`) from the previous pulse — the age when no ledger carries a since */
  readonly seen: Readonly<Record<string, string>>;
  /** hosts measured OPEN in at least one stage lane this reading (a positive measurement — the only «returned») */
  readonly openHosts?: readonly string[] | null;
  /** the unreadable families (one line each · never a silent zero) */
  readonly unreadable?: readonly string[];
}

export interface BoardRow {
  readonly axis: Axis; readonly id: string; readonly target: string; readonly state: Lifecycle;
  readonly reason: string | null; readonly cls: string | null; readonly expected: boolean;
  readonly since: string | null; readonly ageMin: number | null;
  readonly rule: (RuleRef & { readonly value: string }) | null;
  /** extra detail shown on the line (e.g. lanes it is closed in) */
  readonly detail?: string;
  /** the repair a row names when no reason class carries it (DR items) */
  readonly hint?: string;
}
export interface Board {
  readonly rows: readonly BoardRow[];
  /** blocked rows past act_after_min whose class is not expected — the ladder's input */
  readonly due: readonly BoardRow[];
  /** the board's first-sight memory for the next pulse (rows still blocked only) */
  readonly seen: Record<string, string>;
  /** a resource family (hosts · lanes) was not read — a row that left the board is NOT healed (no return · no outcome · no lesson) */
  readonly blind: boolean;
  /** targets with a POSITIVE measurement this reading (open in a lane · a live spot · a host row live with no reason) */
  readonly positive: ReadonlySet<string>;
  /** rule values with no world-ledger key — cell candidates (never changed by this board) */
  readonly literals: readonly string[];
  readonly lines: readonly string[];
}

const ageOf = (iso: string | null, now: number): number | null => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60_000)) : null; };
const short = (s: string, n: number): string => s.replace(/\s+/gu, ' ').trim().slice(0, n);
export const classOf = (p: BoardPolicy, reason: string): BoardClass | null => p.classes.find(c => c.match.test(reason)) ?? null;
const ruleKey = (r: RuleRef): string => `${r.source}:${r.key}`;
const showValue = (v: unknown): string => v === undefined ? '못 읽음' : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : short(JSON.stringify(v), 40);

/** Pure: a release version as semver (major.minor.patch[-pre]) · null = not a version (never «same»). */
export function parseSemver(v: string): { readonly core: readonly [number, number, number]; readonly pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+\S*)?$/u.exec((v.trim().split(/\s/u)[0] ?? ''));
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' } : null;
}
/** Pure: two versions are the same release (semver equality · a prefix is never a match: 0.4.1 ≠ 0.4.17). */
export function sameVersion(a: string, b: string): boolean {
  const x = parseSemver(a); const y = parseSemver(b);
  return !!x && !!y && x.core.every((n, i) => n === y.core[i]) && x.pre === y.pre;
}

/** Pure: the spot fleet state → the lifecycle. */
export function spotLifecycle(state: string): Lifecycle {
  switch (state) {
    case 'requested': return 'requested';
    case 'launching': case 'joining': return 'provisioning';
    case 'onboarding': case 'verifying': return 'probing';
    case 'ready': case 'busy': return 'live';
    case 'draining': case 'retiring': return 'draining';
    case 'failed': case 'quarantined': return 'quarantined';
    default: return 'retired';   // retired · gone · terminated
  }
}
/** Pure: the registry health → the lifecycle (a host with no fault note). */
export function hostLifecycle(h: Pick<HostIn, 'health' | 'state'>): Lifecycle {
  if (h.state === 'retired' || h.health === 'retired') return 'retired';
  if (['down', 'unhealthy', 'reserved', 'quarantined'].includes(h.health)) return 'quarantined';
  if (h.health === 'draining') return 'draining';
  if (h.health === 'probing') return 'probing';
  return 'live';
}

/** Pure: the board over one reading. */
export function situationBoard(input: BoardInput, p: BoardPolicy): Board {
  const now = input.nowMs; const rows: BoardRow[] = []; const seen: Record<string, string> = {}; const nowIso = new Date(now).toISOString();
  // mail ⊕ DR rows carry their own class (a mail body naming «ssh» is not an unreachable host)
  const FIXED: Partial<Record<Axis, string>> = { mail: 'mail-unanswered' };
  const mk = (axis: Axis, id: string, target: string, base: Lifecycle, reason: string | null, since: string | null, detail?: string, hint?: string): void => {
    const fixed = FIXED[axis];
    const c = axis === 'dr' ? null : !reason ? null : fixed ? p.classes.find(k => k.id === fixed) ?? null : classOf(p, reason);
    const key = `${axis}:${id}:${c?.id ?? '-'}`;
    const first = reason && !c?.expected ? (since ?? input.seen[key] ?? nowIso) : since;
    if (reason && !c?.expected) seen[key] = first!;
    const rule = c?.rule ? { ...c.rule, value: showValue(input.ruleValues[ruleKey(c.rule)]) } : null;
    rows.push({ axis, id, target, state: reason && c?.state ? c.state : base, reason, cls: c?.id ?? (reason ? (axis === 'dr' ? 'dr' : 'unclassified') : null), expected: c?.expected ?? false,
      since: first, ageMin: ageOf(first, now), rule, ...(detail ? { detail } : {}), ...(hint ? { hint } : {}) });
  };
  // ① hosts ⊕ their closed lanes (one row per host × reason · the stages it is closed in on the line)
  const closedBy = new Map<string, Map<string, string[]>>();
  for (const l of input.lanes ?? []) {
    const m = closedBy.get(l.host) ?? new Map<string, string[]>(); const k = short(l.why, 140);
    m.set(k, [...(m.get(k) ?? []), l.stage]); closedBy.set(l.host, m);
  }
  const hostSet = new Set<string>();
  for (const h of input.hosts ?? []) {
    hostSet.add(h.host);
    if (h.state === 'retired') continue;
    const base = hostLifecycle(h);
    const lanes = closedBy.get(h.host);
    if (lanes?.size) for (const [why, stages] of lanes) mk('lane', `${h.host}:${why.slice(0, 24)}`, h.host, base, why, h.note && classOf(p, why)?.id === classOf(p, h.note)?.id ? h.since : null, `레인 ${stages.join(',')} closed`);
    else if (h.note) mk('host', h.host, h.host, base, h.note, h.since);
    if (h.transport) mk('host', `${h.host}:transport`, h.host, base, `${h.transport.signal}-failed rc=${h.transport.rc ?? '?'} ${h.transport.detail}`, h.transport.at);
    if (!lanes?.size && !h.note && !h.transport) mk('host', h.host, h.host, base, null, null);
  }
  for (const [host, m] of closedBy) if (!hostSet.has(host)) for (const [why, stages] of m) mk('lane', `${host}:${why.slice(0, 24)}`, host, 'live', why, null, `레인 ${stages.join(',')} closed`);
  // ② freezes (a knob frozen while its stage still has a queue)
  // a freeze with an empty queue (demand 0 · e.g. the release window) harms nothing — shown, never laddered (CHECKLIST 10)
  for (const f of input.freezes ?? []) mk('knob', f.knob, f.knob, 'draining', f.queue === 0 ? null : `손잡이 동결 ${f.stage} · 대기 ${f.queue ?? '?'} · ${short(f.why, 60)}`, f.at);
  // ③ spots: live ones by state · recent failures with their reason · the runaway count (failed launches inside the hour)
  const spots = input.spots ?? [];
  const recentMs = p.spotRecentH * 3_600_000; const failedSpots: string[] = [];
  for (const s of spots) {
    const life = spotLifecycle(s.state);
    if (life === 'retired') continue;
    const at = Date.parse(s.stateAt);
    if (life === 'quarantined' && !(Number.isFinite(at) && now - at <= recentMs)) continue;
    // a failed spot is already out of the lanes (the fleet's own state) — counted with its cause, never laddered again
    if (life === 'quarantined') failedSpots.push(short((s.why ?? 'failed').replace(/:.*$/su, m => m.slice(0, 40)), 60));
    mk('spot', s.host, s.host, life, null, null);
  }
  const hour = spots.filter(s => { const t = Date.parse(s.launchedAt); return Number.isFinite(t) && t <= now && now - t < 3_600_000 && (s.instance || s.state === 'launching'); });
  const failedHour = hour.filter(s => s.state === 'failed').length;
  if (failedHour) mk('fleet', 'spot-launches', 'spot-fleet', 'requested', `runaway count: launches last hour ${hour.length} (failed ${failedHour} counted)`, hour.map(s => s.launchedAt).sort()[0] ?? null);
  // ④ LLM credentials (the brain door status · held / signed out)
  // one row per provider/account (the hosts it is held on counted) · a window at its cap is rotation (shown live, not a fault)
  const llm = new Map<string, { hosts: string[]; why: string; since: string | null; fault: boolean }>();
  const known = input.hosts ? new Set(input.hosts.filter(h => h.state !== 'retired').map(h => h.host)) : null;
  for (const l of input.llm ?? []) {
    if (l.canThink || (known && !known.has(l.host))) continue;   // a host outside the federation's live rows is not a supply
    const k = `${l.provider}/${l.account}`; const fault = !/^cap /u.test(l.why ?? '');
    const e = llm.get(k) ?? { hosts: [], why: short(l.why ?? 'held', 90), since: l.since, fault };
    if (!e.hosts.includes(l.host)) e.hosts.push(l.host); if (fault && !e.fault) { e.fault = true; e.why = short(l.why ?? 'held', 90); }
    if (l.since && (!e.since || l.since < e.since)) e.since = l.since;
    llm.set(k, e);
  }
  for (const [k, e] of llm) mk('llm', k, k, e.fault ? 'quarantined' : 'live', e.fault ? e.why : null, e.fault ? e.since : null, `호스트 ${e.hosts.length}: ${e.hosts.slice(0, 4).join(',')}${e.hosts.length > 4 ? '…' : ''}`);
  // ⑤ unanswered requests to GUARDIAN — one row (the oldest's age · the ids) · the inbox pass answers them, the board only shows the debt
  const unanswered = (input.mail ?? []).filter(m => { const a = ageOf(m.at, now); return a !== null && a >= p.mailUnansweredAfterMin; }).sort((a, b) => a.at.localeCompare(b.at));
  if (unanswered.length) {
    const fromOp = unanswered.filter(m => m.from === 'OP');
    const head = [...fromOp, ...unanswered.filter(m => m.from !== 'OP')].slice(0, 5);
    mk('mail', 'GUARDIAN', 'GUARDIAN-inbox', 'live', `unanswered mail ${unanswered.length} (OP ${fromOp.length}): ${head.map(m => `#${m.id} ${m.from}`).join(' · ')}`, unanswered[0]!.at);
  }
  // ⑥ DR readiness (the guardian keeps the standby ready · it cannot fail over itself): an item past its bound / failed / an image
  //    version behind the installed one = one blocked row (its ladder = the item's repair → OP) · no local source = «미측정» (line only)
  for (const d of p.dr) {
    const v = input.dr.find(x => x.id === d.id);
    if (d.id === 'tailnet-name' && v?.status === 'unreachable' && input.seen['dr:tailnet-name:-']) seen['dr:tailnet-name:-'] = input.seen['dr:tailnet-name:-']!;
    if (!v || !v.at) continue;
    const a = ageOf(v.at, now);
    if (v.status === 'measured') {
      if (v.ok === false) mk('dr', d.id, d.id, 'draining', `${d.label} RED ${v.why}`, v.since ?? null, undefined, d.ladder ?? undefined);
      continue;
    }
    if (d.maxAgeMin !== null && a !== null && a > d.maxAgeMin) mk('dr', d.id, d.id, 'draining', `${d.label} ${Math.round(a / 60)}h 전 > 한계 ${Math.round(d.maxAgeMin / 60)}h`, new Date(Date.parse(v.at) + d.maxAgeMin * 60_000).toISOString(), undefined, d.ladder ?? undefined);
    else if (v.ok === false) mk('dr', d.id, d.id, 'draining', `${d.label} 마지막 결과 실패${v.why ? ` (${short(v.why, 60)})` : ''}`, v.at, undefined, d.ladder ?? undefined);
    if (d.version && v.version && input.installed && !sameVersion(input.installed, v.version)) mk('dr', `${d.id}:version`, `${d.id}:version`, 'draining', `${d.label} 판 ${v.version} ≠ 설치본 ${input.installed}`, v.at, undefined, d.ladder ?? undefined);
  }
  const due = rows.filter(r => r.reason && !r.expected && r.ageMin !== null && r.ageMin >= p.actAfterMin);
  const literals = [...new Set(rows.flatMap(r => (r.rule && !r.rule.ledger && r.reason && !r.expected ? [`${r.rule.source}:${r.rule.key}=${r.rule.value}`] : [])))];
  const causes = new Map<string, number>(); for (const c of failedSpots) causes.set(c, (causes.get(c) ?? 0) + 1);
  const spotLine = failedSpots.length ? `실패 스팟(최근 ${p.spotRecentH}h · 레인 밖) ${failedSpots.length} — 사유 ${[...causes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ×${n}`).join(' · ')}` : null;
  const blind = input.hosts === null || input.lanes === null;
  const positive = new Set<string>([...(input.openHosts ?? []), ...spots.filter(x => spotLifecycle(x.state) === 'live').map(x => x.host)]);
  return { rows, due, seen, literals, blind, positive, lines: renderBoard(rows, input, p, literals, spotLine) };
}

const AXIS_KO: Readonly<Record<Axis, string>> = { host: '호스트', lane: '레인', spot: '스팟', fleet: '스팟 함대', knob: '손잡이', llm: 'LLM 자격', mail: '우편', dr: '비상 전환' };

/** Pure: the board block — counts per lifecycle state, then every blocked row (oldest first) with its rule and ladder, then DR. */
export function renderBoard(rows: readonly BoardRow[], input: BoardInput, p: BoardPolicy, literals: readonly string[], spotLine: string | null = null): string[] {
  const out: string[] = ['## 수호자 상황판 (상태 = requested→probing→ready-checked→canary→live→draining→quarantined→retired · 기존 원장 파생)'];
  const count = new Map<Lifecycle, number>(); for (const r of rows) count.set(r.state, (count.get(r.state) ?? 0) + 1);
  out.push(`- 상태 수: ${p.states.map(s => `${s} ${count.get(s) ?? 0}`).join(' · ')} (canary 원천 미측정)`);
  // lanes first (what blocks work now), then the fleet · knobs · DR · LLM · mail — oldest first inside an axis
  const order: readonly Axis[] = ['lane', 'host', 'fleet', 'knob', 'spot', 'dr', 'llm', 'mail'];
  const blocked = rows.filter(r => r.reason && !r.expected).sort((a, b) => order.indexOf(a.axis) - order.indexOf(b.axis) || (b.ageMin ?? -1) - (a.ageMin ?? -1));
  const room = Math.max(1, p.linesMax - 4);
  for (const r of blocked.slice(0, room)) {
    const c = r.cls ? p.classes.find(x => x.id === r.cls) ?? null : null;
    const graph = drDoor(r, p)?.repairGraph;
    const ladder = graph ? `Guardian → ${graph} → verify ledger` : r.hint ? `수호자 문 없음 → OP (${r.hint})` : c ? (c.door ? `사다리 ${c.door} → 재측정(${c.remeasure}) → ${c.back}` : `수호자 문 없음 → OP${c.escalate ? ` (${c.escalate.replace('{target}', r.target)})` : ''}`) : '분류 없음 → OP';
    out.push(`- ${AXIS_KO[r.axis]} ${r.target} ${r.state} ${r.ageMin === null ? '?' : `${r.ageMin}분`} — ${short(r.reason!, 110)}${r.detail ? ` [${r.detail}]` : ''} · 규칙 ${r.rule ? `${r.rule.source}:${r.rule.key}=${r.rule.value}${r.rule.ledger ? '' : '(원장 키 없음)'}` : '없음'} · ${ladder}`);
  }
  if (blocked.length > room) out.push(`- 외 막힘 ${blocked.length - room}`);
  if (spotLine) out.push(`- ${spotLine}`);
  const by = rows.filter(r => r.expected && r.reason);
  if (by.length) out.push(`- 설계상 닫힘(사다리 없음): ${[...new Set(by.map(r => `${r.target}(${r.cls})`))].join(' · ').slice(0, 200)}`);
  if (input.unreadable?.length) out.push(`- 못 읽은 원천: ${input.unreadable.join(' · ').slice(0, 200)}`);
  const ago = (a: number): string => (a >= 1440 ? `${Math.round(a / 144) / 10}일` : a >= 120 ? `${Math.round(a / 60)}h` : `${a}분`);
  out.push(`- 비상 전환 준비도: ${p.dr.map(d => {
    const v = input.dr.find(x => x.id === d.id); const a = v ? ageOf(v.at, input.nowMs) : null;
    if (v?.status === 'unreachable') return `${d.label} unmeasured (${v.why})`;
    if (v?.status === 'measured') return `${d.label} ${v.ok ? 'OK' : 'RED'} ${a}m old · ${v.why}`;
    if (!v || a === null) return `${d.label} 미측정${d.remote ? '(원격)' : ''}`;
    const over = d.maxAgeMin !== null && a > d.maxAgeMin;
    return `${d.label} ${ago(a)} 전${over ? ` ✗>${ago(d.maxAgeMin!)}` : ''}${v.ok === false ? ' ✗실패' : ''}${v.version ? ` 판 ${v.version}${input.installed && !sameVersion(input.installed, v.version) ? `≠설치본 ${input.installed.split(' ')[0]}` : ''}` : ''}`;
  }).join(' · ')}`);
  if (literals.length) out.push(`- 리터럴(원장 키 없음 · 칸 후보): ${literals.join(' · ').slice(0, 300)}`);
  return out;
}

// ── the ladder: door once → remeasure → still blocked / no door = OP ───────────────────────────────────────────────────────
export interface LadderAct { readonly at: string; readonly action: string; readonly target: string; readonly ok: boolean; readonly line: string }
export type LadderStep =
  | { readonly kind: 'dr'; readonly item: DrItem }
  | { readonly kind: 'door'; readonly door: string; readonly target: string; readonly why: string }
  | { readonly kind: 'wait'; readonly door: string; readonly target: string; readonly leftMin: number }
  | { readonly kind: 'escalate'; readonly target: string; readonly line: string; readonly key: string };
export const LADDER_MARK = '[ladder]';

export function drDoor(r: BoardRow, p: BoardPolicy): DrItem | undefined {
  return r.axis === 'dr' ? p.dr.find(d => d.repairGraph && (r.id === d.id || r.id === d.id + ':version')) : undefined;
}

/** Pure: the next ladder step for one due row, given the guardian's act rows (world-actions.jsonl). */
export function ladderStep(r: BoardRow, p: BoardPolicy, acts: readonly LadderAct[], nowMs: number): LadderStep {
  const c = r.cls ? p.classes.find(x => x.id === r.cls) ?? null : null;
  const item = drDoor(r, p);
  if (item) return { kind: 'dr', item };
  const hourKey = new Date(nowMs).toISOString().slice(0, 13);
  const key = `guardian-board:${r.cls ?? 'unclassified'}:${r.target}:${hourKey}`;
  const rule = r.rule ? ` · 규칙 ${r.rule.source}:${r.rule.key}=${r.rule.value}` : '';
  if (!c || !c.door) {
    const hint = r.hint ?? c?.escalate?.replace('{target}', r.target) ?? null;
    return { kind: 'escalate', target: r.target, key, line: `[수호자 상황판] ${AXIS_KO[r.axis]} ${r.target} ${r.state} ${r.ageMin}분 — ${short(r.reason ?? '', 120)}${rule} · 수호자 문 없음${hint ? ` → ${hint}` : ''}` };
  }
  const since = Date.parse(r.since ?? '');
  const mine = acts.filter(a => a.action === c.door && a.target === r.target && a.line.startsWith(LADDER_MARK) && (!Number.isFinite(since) || Date.parse(a.at) >= since)).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!mine) return { kind: 'door', door: c.door, target: r.target, why: `${LADDER_MARK} ${c.id}: ${short(r.reason ?? '', 100)} (${r.ageMin}분)` };
  const left = p.remeasureMin - (nowMs - Date.parse(mine.at)) / 60_000;
  if (mine.ok && left > 0) return { kind: 'wait', door: c.door, target: r.target, leftMin: Math.ceil(left) };
  return { kind: 'escalate', target: r.target, key, line: `[수호자 상황판] ${AXIS_KO[r.axis]} ${r.target} — ${c.door} ${mine.ok ? `뒤 ${p.remeasureMin}분 재측정에도 막힘` : `실패(${short(mine.line, 80)})`} · ${short(r.reason ?? '', 100)}${rule} · 사다리 소진 → OP 판단` };
}

/** Pure: rows that left the blocked set since the guardian's ladder acted on them — «복귀» lines (the act row is the receipt). */
export function returnedLines(board: Board, acts: readonly LadderAct[], nowMs: number, windowMin: number): string[] {
  // unread is unread (CHECKLIST 6 · 11): a row missing because its family was not read has not returned
  // (no time window while blind — the same rule as the judgement: unobserved stays pending until it is read)
  if (board.blind) return acts.some(a => a.line.startsWith(LADDER_MARK) && a.ok) ? ['복귀 판정 보류 — 호스트·레인 원천을 못 읽음'] : [];
  const blocked = new Set(board.rows.filter(r => r.reason && !r.expected).map(r => r.target));
  const out: string[] = [];
  for (const a of acts) {
    if (!a.line.startsWith(LADDER_MARK) || !a.ok || blocked.has(a.target) || nowMs - Date.parse(a.at) > windowMin * 60_000) continue;
    // a row that left the board is not a return — only a positive measurement (open in a lane · a live spot) is
    if (!board.positive.has(a.target)) { out.push(`복귀 판정 보류 ${a.target} — 막힘 행은 없지만 레인 open 측정 없음`); continue; }
    const r = board.rows.find(x => x.target === a.target);
    out.push(`복귀 ${a.target} — ${a.action} ${a.at.slice(11, 16)}Z 뒤 레인 open 측정${r ? ` (지금 ${r.state})` : ''}`);
  }
  return [...new Set(out)];
}

/** The hour key of the board's one L0 line (the live post port is append-once by key). */
export const boardDigestKey = (nowMs: number): string => `guardian-board:${new Date(nowMs).toISOString().slice(0, 13)}`;
/** Pure: the one L0 line — every row the guardian could not repair itself this hour (the step lines · at most 12 shown). */
export function boardDigest(lines: readonly string[]): string {
  const shown = lines.slice(0, 12).map(l => `- ${l.replace(/^\[수호자 상황판\] /u, '')}`);
  return [`[수호자 상황판] 수호자 문으로 못 고친 막힘 ${lines.length}건 — 판단 필요`, ...shown, ...(lines.length > 12 ? [`- 외 ${lines.length - 12}건 (eln loop guardian pulse --json · elan.situation)`] : [])].join('\n');
}

/** Pure: the ladder acts whose outcome must wait — while the board is blind (or unreadable) EVERY «[ladder]» target is neither healed
 *  nor no-effect, whatever its age (no time window: an unobserved act is judged only once its source is read again · no lesson). */
export function deferredLadderKeys(acts: readonly LadderAct[]): Set<string> {
  return new Set(acts.filter(a => a.line.startsWith(LADDER_MARK)).map(a => `${a.action}:${a.target}`));
}
/** Pure: the board block when the board itself could not be read (policy · reader) — the first fact still says so. */
export function unreadableBoardLines(error: string): string[] {
  return [`## 수호자 상황판 — 못 읽음: ${error.replace(/\s+/gu, ' ').slice(0, 160)}`, '- 사다리 보류(관측 없음) · 지난 사다리 대상의 복귀·판정·학습 보류'];
}
