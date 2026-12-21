// kit/liaison/rnr — RNR-MAP-ONE-SOURCE · R&R 지도 = 책임 지도 (대표 11-30 21:2x «R&R 지도를 바탕으로 KPI 정렬 · 연락체계 정비 · 조직 정비까지
// 한 번에 · 책임은 누가 지는가» · 앞서 «칸보다 R&R 먼저»).
//
// S: 단계마다 «누가 책임지나» 가 KPI 나무 주인 · 사건 구독 표 · federation.yaml duties · org-map 기본값에 따로 적혀 서로 달랐다(착지 = KPI
//    주인 LAND-STEWARD(답하지 않는 루프) · duty landing = TRAIN-MANAGER · org 기본값 = JUD).
// C: «착지가 멈췄다 → 누가 진다» 의 답이 읽는 곳마다 달랐고, 사건 구독 표는 손으로 써서 R&R 과 어긋나도 아무도 몰랐다.
// Q: 책임(A) 하나를 뿌리로 KPI·연락·조직을 파생·검증하려면?
// A: graphs/policies/liaison-map.yaml 의 `rnr:` 절(새 파일 아님 — 연락 지도가 읽는 그 한 장) ⊕ 이 순수 모듈:
//    parseRnr(구조) · lintRnr(A 정확히 하나 · 답하는 A · 비가역 결정 = OP/CROWN · KPI 주인 = A · 사건 구독 = R·C·I 파생 · duty/space = A)
//    · rnrCard(`eln rnr show` 한 장) · decisionRoute(결정 카드가 갈 자리). 파생(사건 구독자 · KPI 단계 주인)은 parseLiaisonMap 이 한다.
//
// 세 얼굴: 관측 = `eln rnr show [영역|자리]` · `eln federation lint` 의 rnr-* 줄 / 판단 근거 = liaison-map.yaml rnr ⊕ org(federation.yaml ⊕
//          org-map 기본값) ⊕ graphs/loop-agents kpis / 수복과 인계 = lint 빨강 → 그 YAML 한 줄을 고친다 · 비가역 결정은 decisionRoute 의 자리로.
import { resolveOrganAlias } from '../../loop-agent/organ-id.js';
import { stageLabel } from '../../org/stage-label.js';
import type { Actor, LiaisonMap } from './index.js';

export type RnrKind = 'stage' | 'resource' | 'ops';
export interface RnrDecision { readonly decision: string; readonly by: readonly string[]; readonly irreversible: boolean }
/**
 * RNR-ACTION-RIGHTS: declarative inventory of an accountable actor's (A) means of action in a domain.
 * Strictly declarative — never grants, elevates, or widens existing approval/security boundaries.
 */
export interface RnrActionRights {
  readonly declared: boolean;
  readonly commands: readonly string[];
  readonly ledgers: readonly string[];
  readonly policies: readonly string[];
  readonly nonExecuting: boolean;
  readonly nonExecutingReason: string | null;
}
export const EMPTY_ACTION_RIGHTS: RnrActionRights = {
  declared: false,
  commands: [],
  ledgers: [],
  policies: [],
  nonExecuting: false,
  nonExecutingReason: null,
};
export interface RnrDomain {
  readonly id: string; readonly kind: RnrKind;
  /** As written (lint wants exactly one). */
  readonly A: readonly string[];
  /** Executors — A when absent. */
  readonly R: readonly string[];
  readonly D: readonly RnrDecision[];
  /** `irreversible:` items that no D row decides (lint red). */
  readonly undecided: readonly string[];
  readonly C: readonly string[]; readonly I: readonly string[];
  readonly duty: string | null; readonly space: string | null; readonly kpis: readonly string[]; readonly note: string;
  /** Declared action rights for A (declarative only — never grants or widens permissions). */
  readonly actionRights: RnrActionRights;
  /** RNR-ACTION-RIGHTS: the policy keys the A acts through (a pack path · `file#key`) — its 행동권. Empty = none declared. */
  readonly rights: readonly string[];
}
export interface Rnr { readonly groups: ReadonlyMap<string, string>; readonly domains: ReadonlyMap<string, RnrDomain> }
export const EMPTY_RNR: Rnr = { groups: new Map(), domains: new Map() };

const up = (s: unknown): string => (typeof s === 'string' ? s.trim().toUpperCase() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const parties = (v: unknown): string[] => (typeof v === 'string' ? [up(v)].filter(Boolean) : Array.isArray(v) ? v.map(up).filter(Boolean) : []);
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
/** The deciders who may take an irreversible decision (대표 «D 결정 — 되돌리기 어려운 것만 OP/대표»). */
export const IRREVERSIBLE_DECIDERS: readonly string[] = ['OP', 'CROWN'];

/** Keys forbidden inside action_rights because action_rights is declarative only and must never grant/bypass permissions. */
const FORBIDDEN_ACTION_RIGHTS_KEYS: readonly string[] = [
  'grant', 'grants', 'grant_permission', 'grant_permissions',
  'bypass_approval', 'bypass_security', 'override_approval', 'override_security',
  'elevate', 'escalate_rights', 'allow_merge', 'skip_review',
];

/** Command patterns that would expand approval/security boundaries if declared as an actor's action right. */
const FORBIDDEN_COMMAND_PATTERNS: readonly { readonly re: RegExp; readonly label: string }[] = [
  { re: /\bgh\s+pr\s+merge\b/i, label: 'gh pr merge (direct merge bypasses land gate)' },
  { re: /\bgit\s+push\b.*(?:--force(?:-with-lease)?\b|-f\b)/i, label: 'git push --force' },
  { re: /--no-verify\b/i, label: '--no-verify (hook/gate bypass)' },
  { re: /\b(?:pkill|killall|sudo)\b/i, label: 'privileged process/system command' },
  { re: /\b(?:bypass|override)[-_]?(?:approval|security|gate|review|veto)\b/i, label: 'approval/security boundary override' },
  { re: /\bself[-_]?green\b/i, label: 'self-green (maker ≠ judge violation)' },
];

function parseStringList(raw: unknown, fieldPath: string, errors: string[]): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) { errors.push(`${fieldPath}: must be a list of strings`); return []; }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) { errors.push(`${fieldPath}: every entry must be a non-empty string`); continue; }
    out.push(item.trim());
  }
  return uniq(out);
}

function parseActionRights(raw: unknown, domainId: string, errors: string[]): RnrActionRights {
  if (raw === undefined || raw === null) return EMPTY_ACTION_RIGHTS;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`rnr.domains.${domainId}.action_rights: must be an object`);
    return EMPTY_ACTION_RIGHTS;
  }
  const ar = raw as Record<string, unknown>;
  for (const key of Object.keys(ar)) {
    if (FORBIDDEN_ACTION_RIGHTS_KEYS.includes(key.toLowerCase())) {
      errors.push(`rnr.domains.${domainId}.action_rights: declarative only — forbidden key «${key}» cannot grant permissions or widen approval/security boundaries`);
    }
  }
  if ('non_executing' in ar && typeof ar.non_executing !== 'boolean') {
    errors.push(`rnr.domains.${domainId}.action_rights.non_executing: must be a boolean`);
  }
  const nonExecuting = ar.non_executing === true;
  const rawReason = 'reason' in ar ? ar.reason : ar.non_executing_reason;
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string') {
    errors.push(`rnr.domains.${domainId}.action_rights.reason: must be a string`);
  }
  const nonExecutingReason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  const commands = parseStringList(ar.commands, `rnr.domains.${domainId}.action_rights.commands`, errors);
  const ledgers = parseStringList(ar.ledgers, `rnr.domains.${domainId}.action_rights.ledgers`, errors);
  const policies = parseStringList(ar.policies, `rnr.domains.${domainId}.action_rights.policies`, errors);
  return { declared: true, commands, ledgers, policies, nonExecuting, nonExecutingReason };
}

/** Parse the `rnr:` section. Structural errors go to `errors` (the map is refused) · meaning errors are lintRnr's. */
export function parseRnr(raw: unknown, errors: string[]): Rnr {
  const r = obj(raw);
  const groups = new Map<string, string>(Object.entries(obj(r.groups)).map(([k, v]) => [up(k), String(v ?? '')]));
  const domains = new Map<string, RnrDomain>();
  for (const [id, v] of Object.entries(obj(r.domains))) {
    const d = obj(v);
    const kind = d.kind === 'stage' || d.kind === 'resource' || d.kind === 'ops' ? d.kind : null;
    if (!kind) { errors.push(`rnr.domains.${id}: kind must be stage | resource | ops`); continue; }
    const irreversible = Array.isArray(d.irreversible) ? d.irreversible.map(String) : [];
    const D = Object.entries(obj(d.D)).map(([decision, by]) => ({ decision, by: parties(by), irreversible: irreversible.includes(decision) }));
    const A = parties(d.A);
    const actionRights = parseActionRights(d.action_rights, id, errors);
    domains.set(id, { id, kind, A, R: 'R' in d ? parties(d.R) : A, D, undecided: irreversible.filter(x => !D.some(r => r.decision === x)),
      C: parties(d.C), I: parties(d.I), duty: typeof d.duty === 'string' ? d.duty : null, space: typeof d.space === 'string' ? d.space : null,
      kpis: Array.isArray(d.kpis) ? d.kpis.map(String) : [], note: typeof d.note === 'string' ? d.note : '', actionRights,
      rights: Array.isArray(d.rights) ? d.rights.map(String) : typeof d.rights === 'string' ? [d.rights] : [] });
  }
  return { groups, domains };
}

/** The one A of a domain (null when it has none or more than one — lint red). */
export const accountableOf = (rnr: Rnr, domain: string): string | null => { const d = rnr.domains.get(domain); return d && d.A.length === 1 ? d.A[0]! : null; };

/** Who hears an incident of `domain`: R (but the owner) ⊕ C ⊕ I — actors only (groups hear by their own cell/PR mail) ⊕ `also`. */
export function derivedSubscribers(rnr: Rnr, actors: ReadonlyMap<string, Actor>, domain: string, owner: string, also: readonly string[] = []): string[] {
  const d = rnr.domains.get(domain);
  const base = d ? [...d.R, ...d.C, ...d.I].filter(p => actors.has(p)) : [];
  return uniq([...base, ...also]).filter(p => p !== owner);
}

/** DECISION-CARD route: who takes `decision` in `domain` (a card goes there) · irreversible → only OP/CROWN may hold it. */
export function decisionRoute(rnr: Rnr, domain: string, decision: string): { by: readonly string[]; irreversible: boolean } | null {
  const row = rnr.domains.get(domain)?.D.find(r => r.decision === decision);
  return row ? { by: row.by, irreversible: row.irreversible } : null;
}

// ── lint ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RnrOrg { readonly duties: Readonly<Record<string, string>>; readonly spaces: Readonly<Record<string, { readonly leader: string }>> }
export interface RnrLintInput {
  readonly map: LiaisonMap;
  /** graphs/loop-agents KPIs by address (agent.yaml) — the actor `kpis` of the map join them. */
  readonly loopKpis: ReadonlyMap<string, readonly string[]>;
  /** The effective org (federation.yaml org over the defaults) — duty/space must equal the A. */
  readonly org?: RnrOrg | null;
  /** org-map DEFAULT_ORG — a duty the default maps elsewhere is a warning (the default drifted from the R&R). */
  readonly defaultOrg?: RnrOrg | null;
}
export interface RnrFinding { readonly level: 'error' | 'warning'; readonly code: string; readonly message: string }

export function lintRnr(i: RnrLintInput): RnrFinding[] {
  const out: RnrFinding[] = [];
  const err = (code: string, message: string) => out.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => out.push({ level: 'warning', code, message });
  const { map } = i;
  // Keep role lookups and subsequent ownership checks on the same actor IDs.
  const domains = new Map([...map.rnr.domains].map(([id, d]) => [id, {
    ...d, A: d.A.map(resolveOrganAlias), R: d.R.map(resolveOrganAlias),
    C: d.C.map(resolveOrganAlias), I: d.I.map(resolveOrganAlias),
    D: d.D.map(r => ({ ...r, by: r.by.map(resolveOrganAlias) })),
  }] as const));
  const rnr = { ...map.rnr, domains };
  const isParty = (p: string) => map.actors.has(p) || rnr.groups.has(p);
  const kpisOf = (addr: string): string[] => uniq([...Object.keys(map.actors.get(addr)?.kpis ?? {}), ...(i.loopKpis.get(addr) ?? [])]);
  if (!rnr.domains.size) { err('rnr-empty', 'liaison-map.yaml has no rnr.domains — the R&R map is the root of KPI · liaison · org'); return out; }
  for (const d of rnr.domains.values()) {
    const at = `rnr.${d.id}`;
    if (d.A.length === 0) err('rnr-a-none', `${at}: no A — 책임(A)은 정확히 하나`);
    else if (d.A.length > 1) err('rnr-a-many', `${at}: A ${d.A.join(' · ')} — 책임(A)은 정확히 하나(둘이면 아무도 지지 않는다)`);
    for (const a of d.A) {
      const actor = map.actors.get(a);
      if (!actor) err('rnr-a-unknown', `${at}: A ${a} is not an actor (groups cannot be accountable)`);
      else if (actor.answerable === false) err('rnr-a-unanswerable', `${at}: A ${a} answers nobody (answerable=false) — 책임자는 답해야 한다`);
    }
    for (const [role, ps] of [['R', d.R], ['C', d.C], ['I', d.I]] as const) for (const p of ps) if (!isParty(p)) err('rnr-unknown-party', `${at}.${role}: ${p} is neither an actor nor a group`);
    for (const r of d.D) {
      if (!r.by.length) err('rnr-d-none', `${at}.D.${r.decision}: no decider`);
      for (const p of r.by) if (!map.actors.has(p)) err('rnr-unknown-party', `${at}.D.${r.decision}: ${p} is not an actor`);
      if (r.irreversible && r.by.some(p => !IRREVERSIBLE_DECIDERS.includes(p))) err('rnr-irreversible-d', `${at}.D.${r.decision}: irreversible but decided by ${r.by.join(' · ')} — 되돌리기 어려운 결정은 ${IRREVERSIBLE_DECIDERS.join('/')} 만`);
    }
    for (const x of d.undecided) err('rnr-irreversible-no-d', `${at}: irreversible «${x}» has no D — 비가역 일에 결정자가 없다`);
    const a = d.A.length === 1 ? d.A[0]! : null;
    if (a && d.duty) {
      const holder = i.org?.duties[d.duty];
      if (i.org && up(holder) !== a) err('rnr-duty', `${at}: org duty ${d.duty} → ${holder ?? '(none)'} (federation.yaml) but A is ${a}`);
      const def = i.defaultOrg?.duties[d.duty];
      if (i.defaultOrg && up(def) !== a) warn('rnr-duty-default', `${at}: org-map default duty ${d.duty} → ${def ?? '(none)'} but A is ${a} — the default drifted from the R&R`);
    }
    if (a && d.space && i.org) {
      const leader = i.org.spaces[d.space]?.leader;
      if (up(leader) !== a) err('rnr-space', `${at}: org space ${d.space} leader ${leader ?? '(none)'} but A is ${a}`);
    }
    // STATE-CONVERGE (대표 12-01 10:1x «플러그인 내의 정의로써»): a right may also be a file inside the A's own plugin (graphs/loop-agents/<id>/…)
    for (const r of d.rights) if (!/^graphs\/policies\/[\w./-]+(#[\w.-]+)?$/u.test(r) && !/^graphs\/loop-agents\/[\w-]+\/[\w.-]+\.ya?ml(#[\w.-]+)?$/u.test(r)) err('rnr-rights-path', `${at}.rights: ${r} is not a policy key (graphs/policies/<file or pack>[#key] · graphs/loop-agents/<id>/<file>.yaml)`);
    if (a) for (const k of d.kpis) if (!kpisOf(a).includes(k)) err('rnr-domain-kpi', `${at}: KPI ${k} is not ${a}'s (agent.yaml kpis / actors.${a}.kpis)`);
    // RNR-ACTION-RIGHTS: every domain with an A must declare A's action_rights (commands·ledgers·policies) or explicit non_executing + reason.
    // Declarative only — never grants permissions or widens existing approval/security boundaries.
    if (d.A.length >= 1) {
      const ar = d.actionRights;
      const aLabel = d.A.join(' · ');
      if (!ar.declared) {
        err('rnr-action-rights-missing', `${at}: A ${aLabel} has no action_rights (commands·ledgers·policies) — 행동권 없는 A 는 병목이다(비실행 역할은 non_executing: true + reason 명시)`);
      } else if (ar.nonExecuting) {
        if (!ar.nonExecutingReason) {
          err('rnr-action-rights-non-executing-reason', `${at}: action_rights.non_executing=true requires reason — 명시적 비실행 역할은 이유를 표시해야 한다`);
        }
      } else if (ar.commands.length === 0 && ar.ledgers.length === 0 && ar.policies.length === 0) {
        err('rnr-action-rights-missing', `${at}: A ${aLabel} has empty action_rights — 허용 명령·원장·정책키를 선언하거나 non_executing: true + reason 을 명시하라`);
      } else {
        const missingKinds: string[] = [];
        if (ar.commands.length === 0) missingKinds.push('commands');
        if (ar.ledgers.length === 0) missingKinds.push('ledgers');
        if (ar.policies.length === 0) missingKinds.push('policies');
        if (missingKinds.length) {
          warn('rnr-action-rights-partial', `${at}: A ${aLabel} action_rights missing ${missingKinds.join(' · ')} — 빠진 실행 수단 확인`);
        }
      }
      for (const cmd of ar.commands) {
        for (const pat of FORBIDDEN_COMMAND_PATTERNS) {
          if (pat.re.test(cmd)) {
            err('rnr-action-rights-boundary', `${at}: action_rights.commands «${cmd}» violates approval/security boundary (${pat.label}) — 선언은 기존 승인·보안 경계를 확장하거나 권한을 부여할 수 없다`);
          }
        }
      }
      for (const pol of ar.policies) {
        if (pol === '*' || pol === '**' || pol.toLowerCase() === 'all' || pol.startsWith('/etc/') || pol.startsWith('~/')) {
          err('rnr-action-rights-boundary', `${at}: action_rights.policies «${pol}» is outside repo policy boundary — 구체적 정책 파일·키만 선언`);
        }
      }
    }
  }
  // KPI tree — the stage owner is the stage's A · only A (or R, measuring for A) may hold the stage KPI
  for (const st of map.kpiTree.stages) {
    const d = rnr.domains.get(st.stage);
    if (!d || d.kind !== 'stage') { err('rnr-stage-missing', `kpi_tree ${st.stage}: no rnr stage domain ${st.stage} — the stage has no A`); continue; }
    const a = d.A.length === 1 ? d.A[0]! : null;
    if (!a) continue;
    if (st.ownerDeclared && st.ownerDeclared !== a) err('rnr-kpi-owner', `kpi_tree ${st.stage}: owner ${st.ownerDeclared} but the R&R A is ${a} — 책임은 A 가 진다`);
    if (!st.kpi) continue;
    for (const x of map.actors.keys()) {
      if (x === a || !kpisOf(x).includes(st.kpi)) continue;
      if (d.R.includes(x)) warn('rnr-kpi-measurer', `kpi_tree ${st.stage}: ${x} (R) also holds ${st.kpi} — it measures for ${a}, the A answers for it`);
      else err('rnr-kpi-holder', `kpi_tree ${st.stage}: ${x} holds the stage KPI ${st.kpi} but is not its A (${a}) — 책임은 A 가 진다`);
    }
  }
  // events — subscribers come from R·C·I · a hand-written table must equal it
  for (const e of map.events) {
    if (e.domain === undefined) { warn('rnr-event-no-domain', `events.${e.kind}: no domain — subscribers are hand-written (domain: ~ marks an ops meta event)`); continue; }
    if (e.domain === null) continue;
    const d = rnr.domains.get(e.domain);
    if (!d) { err('rnr-event-domain', `events.${e.kind}: domain ${e.domain} is not an rnr domain`); continue; }
    const a = d.A.length === 1 ? d.A[0]! : null;
    if (e.ownerDeclared && a && e.ownerDeclared !== a) err('rnr-event-owner', `events.${e.kind}: owner ${e.ownerDeclared} but ${e.domain}'s A is ${a}`);
    const derived = derivedSubscribers(rnr, map.actors, e.domain, e.owner);
    if (e.declaredSubscribers && JSON.stringify([...e.declaredSubscribers].sort()) !== JSON.stringify([...e.subscribers].sort()))
      err('rnr-event-drift', `events.${e.kind}: hand-written subscribers ${e.declaredSubscribers.join(' · ')} ≠ R&R ${e.domain} R·C·I ⊕ also ${e.subscribers.join(' · ')} — drop the table (derived)`);
    const redundant = e.also.filter(x => derived.includes(x));
    if (redundant.length) warn('rnr-event-also-redundant', `events.${e.kind}: also ${redundant.join(' · ')} already hear it by the R&R`);
  }
  // loops the R&R gives no role (조직 정비 — a supervisor with nothing to answer for)
  const placed = new Set([...rnr.domains.values()].flatMap(d => [...d.A, ...d.R, ...d.C, ...d.I, ...d.D.flatMap(r => r.by)]));
  for (const x of map.actors.values()) if (x.kind === 'loop' && !placed.has(x.address)) warn('rnr-actor-unplaced', `${x.address}: a loop agent with no R&R role (A·R·D·C·I) — give it a domain or retire its duty`);
  return out;
}

// ── 책임 지도 한 장 (eln rnr show) ───────────────────────────────────────────────────────────────────────────────────

const ROLE_KO = { A: 'A(책임)', R: 'R(실행)', D: 'D(결정)', C: 'C(협의)', I: 'I(알림)' } as const;
const actorNames = (ids: readonly string[]) => ids.map(id => stageLabel(id));
const dash = (xs: readonly string[]): string => (xs.length ? xs.join(' · ') : '—');

function stageKpi(map: LiaisonMap, domain: string): string | null { return map.kpiTree.stages.find(s => s.stage === domain)?.kpi || null; }
function domainKpis(map: LiaisonMap, d: RnrDomain): string[] { const k = stageKpi(map, d.id); return [...(k ? [k] : []), ...d.kpis]; }

/** Render one domain's declared action rights (declarative only — never grants permissions). */
export function formatActionRights(ar: RnrActionRights): string {
  if (!ar.declared) return '결손(미선언 · lint 빨강)';
  if (ar.nonExecuting) {
    const reason = ar.nonExecutingReason ?? '사유 미기재 · lint 빨강';
    const extra: string[] = [];
    if (ar.commands.length) extra.push(`명령 ${ar.commands.join(' · ')}`);
    if (ar.ledgers.length) extra.push(`원장 ${ar.ledgers.join(' · ')}`);
    if (ar.policies.length) extra.push(`정책 ${ar.policies.join(' · ')}`);
    return extra.length ? `비실행(${reason}) · 참고 ${extra.join(' · ')}` : `비실행(${reason})`;
  }
  if (ar.commands.length === 0 && ar.ledgers.length === 0 && ar.policies.length === 0) return '결손(빈 선언 · lint 빨강)';
  return `명령 ${dash(ar.commands)} · 원장 ${dash(ar.ledgers)} · 정책 ${dash(ar.policies)}`;
}

function isActionRightsMissing(ar: RnrActionRights): boolean {
  if (!ar.declared) return true;
  if (ar.nonExecuting) return !ar.nonExecutingReason;
  return ar.commands.length === 0 && ar.ledgers.length === 0 && ar.policies.length === 0;
}

function actorActionRightsLine(aOf: readonly RnrDomain[]): string {
  if (!aOf.length) return '행동권(선언) —';
  const cmds: string[] = [];
  const ledgers: string[] = [];
  const policies: string[] = [];
  const nonExecs: string[] = [];
  const deficits: string[] = [];
  for (const d of aOf) {
    const ar = d.actionRights;
    if (!ar.declared) { deficits.push(`${d.id}(미선언)`); continue; }
    if (ar.nonExecuting) {
      if (!ar.nonExecutingReason) deficits.push(`${d.id}(비실행 사유 미기재)`);
      else nonExecs.push(`${d.id}(${ar.nonExecutingReason})`);
      continue;
    }
    if (ar.commands.length === 0 && ar.ledgers.length === 0 && ar.policies.length === 0) {
      deficits.push(`${d.id}(빈 선언)`);
      continue;
    }
    cmds.push(...ar.commands);
    ledgers.push(...ar.ledgers);
    policies.push(...ar.policies);
  }
  const parts: string[] = [];
  if (cmds.length || ledgers.length || policies.length) {
    parts.push(`명령 ${dash(uniq(cmds))} · 원장 ${dash(uniq(ledgers))} · 정책 ${dash(uniq(policies))}`);
  }
  if (nonExecs.length) parts.push(`비실행 ${nonExecs.join(' · ')}`);
  if (deficits.length) parts.push(`결손 ${deficits.join(' · ')} (lint 빨강)`);
  return `행동권(선언) ${parts.length ? parts.join(' | ') : '—'}`;
}

/** One domain's card lines. */
export function domainCard(map: LiaisonMap, id: string): string[] | null {
  const d = map.rnr.domains.get(id);
  if (!d) return null;
  const evs = map.events.filter(e => e.domain === id).map(e => `${e.kind} → ${dash(actorNames(e.subscribers))}`);
  return [
    `R&R · ${d.id} (${d.kind === 'stage' ? '단계' : d.kind === 'ops' ? '운영' : '자원'})${d.note ? ` · ${d.note}` : ''}`,
    `${ROLE_KO.A} ${dash(actorNames(d.A))}${domainKpis(map, d).length ? ` · KPI ${domainKpis(map, d).join(' · ')}` : ''}`,
    `행동권(선언) ${formatActionRights(d.actionRights)}`,
    `${ROLE_KO.R} ${dash(actorNames(d.R))}`,
    `${ROLE_KO.D} ${d.D.length ? d.D.map(r => `${r.decision} = ${actorNames(r.by).join('/')}${r.irreversible ? '(비가역)' : ''}`).join(' · ') : '—'}`,
    `${ROLE_KO.C} ${dash(actorNames(d.C))}`,
    `${ROLE_KO.I} ${dash(actorNames(d.I))}`,
    ...(d.rights.length ? [`행동권 ${d.rights.join(' · ')} (A 가 이 정책 키로 행동)`] : []),
    `사건 ${evs.length ? evs.join(' · ') : '—'}`,
  ];
}

/** One actor's card: A 인 영역 ⊕ 행동권(선언) ⊕ KPI · R · D 권한 · C · I · 받는 사건. */
export function actorCard(map: LiaisonMap, address: string): string[] | null {
  const me = up(address);
  const actor = map.actors.get(me); const group = map.rnr.groups.get(me);
  if (!actor && group === undefined) return null;
  const ds = [...map.rnr.domains.values()];
  const aOf = ds.filter(d => d.A.includes(me));
  const head = actor
    ? `책임 지도 · ${stageLabel(me)} (${actor.kind} · ${actor.area.replace(/^판정 집사 · /u, '').replace(' · 착지 몸(옛 착지 집사)', '')}) · ${actor.answerable === false ? '답하지 않음' : `답함 SLA ${actor.slaMin}분`}${actor.up ? ` · 위 ${stageLabel(actor.up)}` : ''}`
    : `책임 지도 · ${me} (묶음 · ${group})`;
  const kpi = aOf.flatMap(d => domainKpis(map, d).map(k => `${k}(${d.id})`));
  const recv = map.events.filter(e => e.owner === me || e.subscribers.includes(me)).map(e => `${e.kind}${e.owner === me ? '(주인)' : ''}`);
  return [
    head,
    `${ROLE_KO.A} ${dash(aOf.map(d => d.id))}`,
    actorActionRightsLine(aOf),
    `KPI ${dash(kpi)}`,
    `${ROLE_KO.R} ${dash(ds.filter(d => d.R.includes(me) && !d.A.includes(me)).map(d => d.id))}`,
    `${ROLE_KO.D} ${dash(ds.flatMap(d => d.D.filter(r => r.by.includes(me)).map(r => `${r.decision}(${d.id}${r.irreversible ? ' · 비가역' : ''})`)))}`,
    `${ROLE_KO.C} ${dash(ds.filter(d => d.C.includes(me)).map(d => d.id))}`,
    `${ROLE_KO.I} ${dash(ds.filter(d => d.I.includes(me)).map(d => d.id))}`,
    ...(aOf.some(d => d.rights.length) ? [`행동권 ${aOf.filter(d => d.rights.length).map(d => `${d.rights.join(' · ')}(${d.id})`).join(' · ')}`] : []),
    `받는 사건 ${dash(recv)}`,
  ];
}

/** `eln rnr show [영역|자리]` — no target = every domain on one line (A · R · D · 행동권) · a domain id · an actor/group address. */
export function rnrCard(map: LiaisonMap, target?: string | null): string[] | null {
  if (!target) {
    return [...map.rnr.domains.values()].map(d => {
      const arTag = isActionRightsMissing(d.actionRights)
        ? '결손!'
        : d.actionRights.nonExecuting
          ? `비실행(${d.actionRights.nonExecutingReason})`
          : `명령 ${d.actionRights.commands.length}·원장 ${d.actionRights.ledgers.length}·정책 ${d.actionRights.policies.length}`;
      return `${d.id} — A ${dash(actorNames(d.A))} · R ${dash(actorNames(d.R))} · D ${d.D.length ? d.D.map(r => `${r.decision}=${actorNames(r.by).join('/')}${r.irreversible ? '!' : ''}`).join(' ') : '—'} · 행동권 ${arTag}`;
    });
  }
  return domainCard(map, target) ?? actorCard(map, target);
}
