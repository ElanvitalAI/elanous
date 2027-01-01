// KIT ops-work — 운영 작업 원장 꼴 (OPS-SCRIPTS-TO-GRAPHS · 대표 12-01 12:5x «스크립트는 그래프 러너로» · «누가 관리하고 소속은 어떻게»).
// 설계 = 내부 문서 `OPS-SCRIPTS-TO-GRAPHS` · 정책 = graphs/policies/ops-work.yaml · 이 파일은 모양만 안다(숫자·꼴은 YAML).
//
// S: 레일·직권 착지·미러가 셸 스크립트라 관측·재개·행동권·이사가 안 됐고, 주인·대체 관계·만료가 머리 주석에만 있었다.
// C: 원장(트리거 레지스트리)은 «무엇이 언제 도나» 만 알고 «누가 주인 · 무엇을 대체 · 언제 지우나» 를 몰랐다.
// Q: 그래프 하나하나가 원장에서 영역 주인별로 보이고, 주인 아닌 손·감독 없는 그래프의 구조 변경을 막으려면?
// A: 그래프 머리 `ops:` 블록 — owner(연락 지도 actor · 필수) · purpose(언제 쓰나 · 필수) · replaces(옛 스크립트) · effect(Bloom 5 평가 문장) ·
//    expires · supervisor?(동적 대응이 필요할 때만 · 루프 에이전트) · arg?(구조 변경 상한 · supervisor 가 있을 때만).
//    이 kit 이 읽고(readOpsHeader) · 검사하고(lintOpsHeader) · 목록을 내고(listOpsWork · opsWorkLine) · ARG 변경을 판정한다(opsArgDecision).
//
// 세 얼굴: 관측 = `eln loop trigger list --owner <A>`(등록분 ⊕ 선언·미등록분) ⊕ 루프 에이전트 상황 꼬리 «너의 운영 작업» 한 줄 /
//   판단 근거 = 머리 블록 ⊕ ops-work.yaml ⊕ liaison-map actors / 수복과 인계 = lint 빨강(주인 없음 · 감독 없는 상한) · 만료 경고 = 정리 대상.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';

export const OPS_WORK_REPO = join(import.meta.dir, '../../..');
export const OPS_WORK_POLICY_PATH = join(OPS_WORK_REPO, 'graphs', 'policies', 'ops-work.yaml');
/** Where ops graphs are declared (repo). Trigger graphs under graphs/triggers may carry the same header. */
export const OPS_GRAPH_DIRS = ['graphs/ops', 'graphs/triggers'] as const;

export type ArgChangeKind = 'retry-edge' | 'bypass-edge' | 'param' | 'add-node' | 'remove-node' | 'replan';
export interface ArgChangeRule { readonly level: 0 | 1 | 2 | 3; readonly disposition: 'apply' | 'propose' }
export interface OpsWorkPolicy {
  readonly header: { readonly required: readonly string[]; readonly supervisorKinds: readonly string[] };
  readonly step: {
    readonly ledgerDir: string; readonly outputTailBytes: number; readonly defaultTimeoutMs: number;
    readonly lockDir: string; readonly lockStaleMin: number; readonly inputPatterns: Readonly<Record<string, RegExp>>;
    /** DIRECT-LAND-GRAPH-UNIFY: a node's `lock: <name>` waits this long for a busy lock (polling every lockPollMs) before it fails. */
    readonly lockWaitMs: number; readonly lockPollMs: number;
    /** Run-scoped scratch directory root (OPS_RUN_DIR = <runDir>/<runId>) — a node hands a value to a later node of the same run. */
    readonly runDir: string;
    /** Process lane names → the liaison actor whose rights they carry (land-train → TRAIN-MANAGER) — rights are checked on the actor. */
    readonly actorAliases: Readonly<Record<string, string>>;
  };
  readonly arg: { readonly changes: Readonly<Record<ArgChangeKind, ArgChangeRule>>; readonly paramKeys: readonly string[]; readonly effectWindowRuns: number; readonly ledger: string };
  readonly census: {
    readonly scriptPattern: RegExp; readonly extraRoots: readonly string[]; readonly allow: readonly string[];
    readonly incident: { readonly keyPrefix: string; readonly owner: string; readonly severity: string; readonly maxPerTick: number };
    readonly owners: readonly { readonly match: RegExp; readonly owner: string }[]; readonly ownerDefault: string;
  };
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const num = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`ops-work policy: ${what} must be a number ≥ 0`);
  return v;
};

/** Parse the policy text (throws on a malformed file — callers fail closed: no policy, no step). */
export function parseOpsWorkPolicy(text: string): OpsWorkPolicy {
  const doc = rec(parse(text));
  if (doc.schema !== 'ops-work/1') throw new Error('ops-work policy: schema must be ops-work/1');
  const h = rec(doc.header); const s = rec(doc.step); const a = rec(doc.arg); const c = rec(doc.census); const inc = rec(c.incident);
  const patterns: Record<string, RegExp> = {};
  for (const [k, v] of Object.entries(rec(s.input_patterns))) if (typeof v === 'string') patterns[k] = new RegExp(v, 'u');
  const changes = {} as Record<ArgChangeKind, ArgChangeRule>;
  for (const kind of ['retry-edge', 'bypass-edge', 'param', 'add-node', 'remove-node', 'replan'] as const) {
    const r = rec(rec(a.changes)[kind]);
    const level = r.level; const disposition = r.disposition;
    if (![0, 1, 2, 3].includes(level as number) || (disposition !== 'apply' && disposition !== 'propose')) throw new Error(`ops-work policy: arg.changes.${kind} needs level 0–3 and disposition apply|propose`);
    changes[kind] = { level: level as ArgChangeRule['level'], disposition };
  }
  return {
    header: { required: strs(h.required), supervisorKinds: strs(h.supervisor_kinds) },
    step: { ledgerDir: String(s.ledger_dir), outputTailBytes: num(s.output_tail_bytes, 'step.output_tail_bytes'), defaultTimeoutMs: num(s.default_timeout_ms, 'step.default_timeout_ms'),
      lockDir: String(s.lock_dir), lockStaleMin: num(s.lock_stale_min, 'step.lock_stale_min'), inputPatterns: patterns,
      lockWaitMs: num(s.lock_wait_ms, 'step.lock_wait_ms'), lockPollMs: num(s.lock_poll_ms, 'step.lock_poll_ms'), runDir: String(s.run_dir),
      actorAliases: Object.fromEntries(Object.entries(rec(s.actor_aliases)).filter((e): e is [string, string] => typeof e[1] === 'string')
        .map(([k, v]) => [k.toUpperCase(), v.toUpperCase()])) },
    arg: { changes, paramKeys: strs(a.param_keys), effectWindowRuns: num(a.effect_window_runs, 'arg.effect_window_runs'), ledger: String(a.ledger) },
    census: { scriptPattern: new RegExp(String(c.script_pattern), 'gu'), extraRoots: strs(c.extra_roots), allow: strs(c.allow),
      incident: { keyPrefix: String(inc.key_prefix), owner: String(inc.owner), severity: String(inc.severity), maxPerTick: num(inc.max_per_tick, 'census.incident.max_per_tick') },
      owners: (Array.isArray(c.owners) ? c.owners : []).map(rec).map(o => ({ match: new RegExp(String(o.match), 'u'), owner: String(o.owner) })),
      ownerDefault: String(c.owner_default) },
  };
}

let policyCache: { path: string; policy: OpsWorkPolicy } | null = null;
export function loadOpsWorkPolicy(path = OPS_WORK_POLICY_PATH): OpsWorkPolicy {
  if (policyCache?.path === path) return policyCache.policy;
  const policy = parseOpsWorkPolicy(readFileSync(path, 'utf8'));
  policyCache = { path, policy };
  return policy;
}

/** The `ops:` header of one ops graph / trigger. */
export interface OpsHeader {
  readonly owner: string;
  readonly purpose: string;
  readonly replaces: readonly string[];
  readonly effect?: string;
  readonly expires?: string;
  /** The loop agent that may change this graph while it runs (ARG) — absent = a fixed graph (run only). */
  readonly supervisor?: string;
  /** Structure-change ceiling (L0–L3) for the whole graph · per node · nodes that never change shape. Only with a supervisor. */
  readonly arg?: { readonly cap: number; readonly nodes: Readonly<Record<string, number>>; readonly frozen: readonly string[] };
  /** Graph-run rights: who may launch it (actor ids) · nodes whose execution is limited further (irreversible). */
  readonly rights?: { readonly run: readonly string[]; readonly nodes: Readonly<Record<string, readonly string[]>> };
}

const capOf = (v: unknown): number | undefined => {
  const m = typeof v === 'string' ? /^L([0-3])$/u.exec(v.trim()) : null;
  return m ? Number(m[1]) : undefined;
};

/** Read `doc.ops` (raw YAML object). Returns null when the graph has no header; problems are collected, never thrown. */
export function readOpsHeader(doc: Record<string, unknown>): { header: OpsHeader | null; problems: string[] } {
  if (doc.ops === undefined) return { header: null, problems: [] };
  const o = rec(doc.ops); const problems: string[] = [];
  const owner = typeof o.owner === 'string' ? o.owner.trim().toUpperCase() : '';
  const purpose = typeof o.purpose === 'string' ? o.purpose.trim() : '';
  if (!owner) problems.push('ops.owner 가 없다(연락 지도 actor 하나)');
  if (!purpose) problems.push('ops.purpose 가 없다(«언제 쓰나» 한 줄)');
  if (o.replaces !== undefined && !Array.isArray(o.replaces)) problems.push('ops.replaces 는 경로 목록이어야 한다');
  if (o.expires !== undefined && (typeof o.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(o.expires))) problems.push('ops.expires 는 YYYY-MM-DD 여야 한다');
  const supervisor = typeof o.supervisor === 'string' && o.supervisor.trim() ? o.supervisor.trim().toUpperCase() : undefined;
  let arg: OpsHeader['arg'];
  if (o.arg !== undefined) {
    const a = rec(o.arg); const cap = capOf(a.cap);
    if (cap === undefined) problems.push('ops.arg.cap 은 L0–L3 이어야 한다');
    const nodes: Record<string, number> = {};
    for (const [k, v] of Object.entries(rec(a.nodes))) { const c = capOf(v); if (c === undefined) problems.push(`ops.arg.nodes.${k} 은 L0–L3 이어야 한다`); else nodes[k] = c; }
    arg = { cap: cap ?? 0, nodes, frozen: strs(a.frozen) };
  }
  let rights: OpsHeader['rights'];
  if (o.rights !== undefined) {
    const r = rec(o.rights);
    const nodes: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(rec(r.nodes))) nodes[k] = strs(v).map(x => x.toUpperCase());
    rights = { run: strs(r.run).map(x => x.toUpperCase()), nodes };
  }
  const header: OpsHeader = { owner, purpose, replaces: strs(o.replaces),
    ...(typeof o.effect === 'string' ? { effect: o.effect } : {}), ...(typeof o.expires === 'string' ? { expires: o.expires } : {}),
    ...(supervisor ? { supervisor } : {}), ...(arg ? { arg } : {}), ...(rights ? { rights } : {}) };
  return { header, problems };
}

export interface OpsLintFinding { readonly file: string; readonly level: 'red' | 'warn'; readonly message: string }
/** Actor kinds by address (liaison-map actors) — the lint's only external input. */
export type ActorKinds = ReadonlyMap<string, string>;

/** Lint one graph document's `ops:` header against the liaison map (owner ∈ actors · supervisor = a loop actor · arg only with a
 *  supervisor · frozen/capped nodes exist · rights nodes exist · expiry passed = warn). */
export function lintOpsHeader(file: string, doc: Record<string, unknown>, actors: ActorKinds, policy: OpsWorkPolicy, today: string): OpsLintFinding[] {
  const out: OpsLintFinding[] = [];
  const { header, problems } = readOpsHeader(doc);
  for (const p of problems) out.push({ file, level: 'red', message: p });
  if (!header) return out;
  const red = (message: string) => out.push({ file, level: 'red', message });
  if (header.owner && !actors.has(header.owner)) red(`ops.owner ${header.owner} 는 연락 지도 actor 가 아니다`);
  const nodeIds = new Set((Array.isArray(doc.nodes) ? doc.nodes : []).map(n => String(rec(n).node_id ?? '')));
  if (header.supervisor) {
    const kind = actors.get(header.supervisor);
    if (!kind) red(`ops.supervisor ${header.supervisor} 는 연락 지도 actor 가 아니다`);
    else if (!policy.header.supervisorKinds.includes(kind)) red(`ops.supervisor ${header.supervisor} 는 ${kind} — 감독은 ${policy.header.supervisorKinds.join('|')} 만`);
    const sups = Array.isArray(doc.supervisors) ? doc.supervisors.map(rec) : [];
    const primary = sups.find(s => s.role === 'primary');
    const ref = typeof primary?.ref === 'string' ? /^loop:([a-z][a-z0-9-]*)@/u.exec(primary.ref)?.[1]?.toUpperCase() : undefined;
    if (ref !== header.supervisor) red(`ops.supervisor ${header.supervisor} 와 supervisors primary(${String(primary?.ref ?? '없음')}) 가 다르다`);
  } else if (header.arg) red('ops.arg 가 있는데 ops.supervisor 가 없다 — 감독 없는 그래프는 구조 변경 0(상한 선언도 두지 않는다)');
  if (header.arg) {
    const a = rec(rec(doc.ops).arg);
    const reentry = rec(a.reentry); const onFail = rec(a.on_fail);
    for (const n of [...Object.keys(header.arg.nodes), ...header.arg.frozen, ...Object.keys(reentry), ...Object.values(reentry).map(String), ...Object.keys(onFail)])
      if (!nodeIds.has(n)) red(`ops.arg 가 없는 노드 ${n} 를 가리킨다`);
    for (const n of Object.keys(onFail)) if (header.arg.frozen.includes(n)) red(`ops.arg.on_fail 이 비가역(frozen) 노드 ${n} 에 규칙을 건다`);
  }
  if (header.rights) {
    for (const n of Object.keys(header.rights.nodes)) if (!nodeIds.has(n)) red(`ops.rights.nodes 가 없는 노드 ${n} 를 가리킨다`);
    for (const a of [...header.rights.run, ...Object.values(header.rights.nodes).flat()]) if (!actors.has(a)) red(`ops.rights 의 ${a} 는 연락 지도 actor 가 아니다`);
  }
  for (const k of policy.header.required) if (!(k in rec(doc.ops))) red(`ops.${k} 필수`);
  if (header.expires && header.expires < today) out.push({ file, level: 'warn', message: `ops.expires ${header.expires} 지남 — 정리 대상` });
  return out;
}

/** `uses` = the seat-state tools the graph's own nodes call (`$OPS_SEAT_STATE/…` · `{seatState}/…` in a node input) — as `{seatState}/…`.
 *  A registered graph's tools are part of the ledger (the census never calls them «unregistered» · review #41316 MF2). */
export interface OpsWorkEntry { readonly graphId: string; readonly file: string; readonly header: OpsHeader; readonly uses: readonly string[] }

/** The seat-state paths a graph's node inputs reference (run · cwd), normalized to `{seatState}/…`. */
export function graphUses(doc: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const node of Array.isArray(doc.nodes) ? doc.nodes : []) {
    const input = rec(rec(node).input);
    for (const v of [input.run, input.cwd]) {
      if (typeof v !== 'string') continue;
      for (const m of v.matchAll(/(?:\$\{?OPS_SEAT_STATE\}?|\{seatState\})\/([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:sh|py|ts|mjs))/gu)) out.add(`{seatState}/${m[1]}`);
    }
  }
  return [...out].sort();
}

/** Every ops header declared under the repo's ops/trigger graph dirs ⊕ extra roots (e.g. the seat-state ops trigger folder). */
export function listOpsWork(repo = OPS_WORK_REPO, extraRoots: readonly string[] = []): OpsWorkEntry[] {
  const out: OpsWorkEntry[] = [];
  const dirs = [...OPS_GRAPH_DIRS.map(d => join(repo, d)), ...extraRoots];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(x => /\.ya?ml$/u.test(x) && x !== 'recipes.yaml').sort()) {
      try {
        const { readGraphFile } = require('../../graph-v2/graph-document.js') as typeof import('../../graph-v2/graph-document.js');
        const doc = rec(readGraphFile(join(dir, f)));
        const { header } = readOpsHeader(doc);
        if (header && typeof doc.graph_id === 'string') out.push({ graphId: doc.graph_id, file: dir.startsWith(repo) ? relative(repo, join(dir, f)) : join(dir, f), header, uses: graphUses(doc) });
      } catch { /* one unreadable file does not hide the others */ }
    }
  }
  return out;
}

/** «너(X)의 운영 작업» — one line for the loop agent situation tail ('' when X owns none). */
let workCache: { key: string; entries: OpsWorkEntry[] } | null = null;
/** listOpsWork of the repo, re-read only when a graph dir changed (dir mtimes) — the situation tail calls it every agent turn. */
export function cachedOpsWork(repo = OPS_WORK_REPO): OpsWorkEntry[] {
  const { statSync } = require('node:fs') as typeof import('node:fs');
  const key = OPS_GRAPH_DIRS.map(d => { try { return statSync(join(repo, d)).mtimeMs; } catch { return 0; } }).join(':') + repo;
  if (workCache?.key !== key) workCache = { key, entries: listOpsWork(repo) };
  return workCache.entries;
}

export function opsWorkLine(address: string, entries: readonly OpsWorkEntry[] = cachedOpsWork()): string {
  const me = address.trim().toUpperCase();
  const mine = entries.filter(e => e.header.owner === me);
  if (!mine.length) return '';
  const ids = mine.map(e => `${e.graphId}${e.header.supervisor === me ? '(감독)' : ''}`);
  return `너(${me})의 운영 작업 ${mine.length}: ${ids.slice(0, 8).join(' · ')}${ids.length > 8 ? ` 외 ${ids.length - 8}` : ''} · 자세히 eln loop trigger list --owner ${me}`;
}

/** The actor kinds of the live liaison map (address → kind) · null when the map does not load. */
export function liaisonActorKinds(): ActorKinds | null {
  try {
    const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const map = loadLiaisonMap();
    return map ? new Map([...map.actors.entries()].map(([k, a]) => [k, a.kind])) : null;
  } catch { return null; }
}

// ── ARG change gate ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface ArgChange {
  readonly kind: ArgChangeKind;
  /** The node the change touches (retry/bypass = the failed node · param = the node · add/remove = the anchor node). */
  readonly node: string;
  /** retry-edge: = node · bypass-edge: an existing node to route the failure to. */
  readonly to?: string;
  readonly param?: { readonly key: string; readonly value: number };
  /** add-node: the node to add after `node` — its recipe decides «in the vocabulary» (a recipe the graph already uses) or not. */
  readonly newNode?: { readonly id: string; readonly kind: string; readonly recipe: string };
  readonly by: string;
  readonly reason: string;
}
export type ArgVerdict =
  | { readonly disposition: 'apply'; readonly effectiveCap: number; readonly required: number }
  | { readonly disposition: 'propose'; readonly effectiveCap: number; readonly required: number; readonly why: string }
  | { readonly disposition: 'refuse'; readonly why: string };

/** Decide one supervisor change against the header: effectiveCap = min(parent, graph cap, node cap) · frozen nodes and graphs
 *  without a supervisor change nothing · only the declared supervisor may change it · L3 kinds are proposals (owner approves). */
export function opsArgDecision(header: OpsHeader | null, change: ArgChange, policy: OpsWorkPolicy, parentCap = 3, vocabulary: readonly string[] | null = null): ArgVerdict {
  // an add-node whose recipe the graph does not use yet is outside the vocabulary — a replan (L3 · proposal), not an L2 change
  if (change.kind === 'add-node' && change.newNode && vocabulary && !vocabulary.includes(change.newNode.recipe))
    return opsArgDecision(header, { ...change, kind: 'replan' }, policy, parentCap, null);
  if (!header?.supervisor || !header.arg) return { disposition: 'refuse', why: '감독자 선언이 없는 고정 그래프 — 구조 변경 0(실행만)' };
  if (change.by.trim().toUpperCase() !== header.supervisor) return { disposition: 'refuse', why: `${change.by} 는 이 그래프의 감독자(${header.supervisor})가 아니다` };
  const touched = [change.node, ...(change.to ? [change.to] : [])];
  const frozen = touched.find(n => header.arg!.frozen.includes(n));
  if (frozen) return { disposition: 'refuse', why: `${frozen} 는 비가역 노드 — 구조 변경 금지` };
  if (change.kind === 'param' && (!change.param || !policy.arg.paramKeys.includes(change.param.key)))
    return { disposition: 'refuse', why: `파라미터 ${change.param?.key ?? '?'} 는 조정 허용 키(${policy.arg.paramKeys.join(',')})가 아니다` };
  if (!change.reason.trim()) return { disposition: 'refuse', why: '변경 사유가 비었다' };
  const rule = policy.arg.changes[change.kind];
  const nodeCap = Math.min(...touched.map(n => header.arg!.nodes[n] ?? 3));
  const effectiveCap = Math.min(parentCap, header.arg.cap, nodeCap);
  if (effectiveCap < rule.level) return { disposition: 'refuse', why: `cap L${effectiveCap} 은 ${change.kind}(L${rule.level}) 를 허용하지 않는다` };
  if (rule.disposition === 'propose') return { disposition: 'propose', effectiveCap, required: rule.level, why: `${change.kind} 는 제안 후 주인(${header.owner}) 승인` };
  return { disposition: 'apply', effectiveCap, required: rule.level };
}
