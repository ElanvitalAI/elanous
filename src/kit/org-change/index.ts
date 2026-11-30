// kit/org-change — 보직·배치 변경은 OP 가 무조건 안다 (ORG-CHANGE-ALWAYS-TO-OP · 대표 11-30 11:0x «주요 보직 변경 등은 OP 가 무조건
// 알게» · «배치도 그렇고요 els»).
//
// S: 11-30 하루에 COS·BRD·DSP·AUD·ADMIN 루프 전환 · TC 공간 이동 · 공간 원칙이 착지했고, OP 는 Claude OP 가 손으로 보낸 우편과
//    손으로 만든 고정 기억 카드(org-current-1130)로만 알았다 — 손이 빠지면 OP 는 모른다.
// C: 보직의 정본은 이미 파일이다(seat-roles.yaml · org-map.ts DEFAULT_ORG · agent.yaml · 주소록 · ✋ 사다리) ⊕ 운영 명령이 쓰는
//    원장(seat-registry.json · 주소 덮어쓰기 · els journal). 바뀐 것은 문장이 아니라 키다.
// Q: 손 없이, 정규식 그라운딩 없이, 노이즈 없이 «누가 · 무엇이 전→후 · 근거 · 영향» 한 장을 OP 에 닿게 하려면?
// A: 이 kit(순수 판단 · 시계·우편·git 없음) — graphs/policies/org-change.yaml 의 sources/ops 키 경로로 문서를 펼쳐(flattenKeys)
//    키 단위로 비교(diffDocs) → 착지 커밋 1건 = 카드 1(repoCards) · 운영 원장 = 원천별 카드 1(opsCards) · els 배치 = 명령 주체별
//    batch 창 안 묶음 카드 1(layoutEvents → batchLayout) · 손 탭 = DSP 원장 한 줄 · OP 고정 기억 카드 = 정본에서 재생성
//    (renderOrgCurrent). 실행기 kind org-change.observe(src/loop-agent/v3/org-change-kind.ts)가 문(우편·버스·기억·git)을 잇는다.
//
// 세 얼굴: 관측 = git first-parent 커밋의 before/after ⊕ 운영 원장 스냅숏 ⊕ els journal ⊕ layout-audit.jsonl (읽기 실패 = «모름»,
//          0 이 아님) / 판단 근거 = org-change.yaml(키 경로 · 영향 · 묶음 대상) ⊕ graph body.policies(숫자) / 수복과 인계 = 카드
//          seen 없음 → 재알림 1회 → 사건(주인 AUD) — 실행기가 kit/incident readback 으로 닫는다.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

// ── pack (graphs/policies/org-change.yaml) ──────────────────────────────────────────────────────────────────────────

export type SourceRead = 'yaml' | 'json' | 'org-map';
export interface OrgSource {
  readonly id: string; readonly label: string; readonly path: string; readonly read: SourceRead; readonly keys: readonly string[];
  /** index into the key path that names the seat / agent · `dir` = the matched file's directory name */
  readonly who: number | 'dir';
  readonly impact: string;
  /** ops only: the command family that writes this ledger */
  readonly command?: string;
  /** ops only: an array (at) indexed by a field (id) before the keys apply */
  readonly rows?: { readonly at: string; readonly id: string };
}
export interface OrgChangePack {
  readonly cardTo: string; readonly cardKind: string; readonly incidentOwner: string; readonly incidentSeverity: string;
  readonly busSpace: string; readonly busOwner: string; readonly ref: string;
  readonly sources: readonly OrgSource[]; readonly ops: readonly OrgSource[];
  readonly layout: { readonly dspLedger: string; readonly handKinds: readonly string[] };
  readonly memory: { readonly seat: string; readonly name: string; readonly replaces: readonly string[]; readonly type: string; readonly kind: string; readonly scope: string };
}

/** The numbers the kind reads from the graph body.policies (pn) — lint refuses a graph that lacks one. */
export const ORG_CHANGE_POLICY_NAMES: readonly string[] = ['layout_batch_min', 'renotify_after_min', 'cards_per_tick', 'lines_per_card', 'commits_per_tick', 'state_keep_h'];
export interface OrgChangeNumbers { readonly layoutBatchMin: number; readonly renotifyAfterMin: number; readonly cardsPerTick: number; readonly linesPerCard: number; readonly commitsPerTick: number; readonly stateKeepH: number }
export function orgChangeNumbers(pn: (name: string) => number): OrgChangeNumbers {
  return { layoutBatchMin: pn('layout_batch_min'), renotifyAfterMin: pn('renotify_after_min'), cardsPerTick: pn('cards_per_tick'), linesPerCard: pn('lines_per_card'), commitsPerTick: pn('commits_per_tick'), stateKeepH: pn('state_keep_h') };
}

export const orgChangePackPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'org-change.yaml');

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const ID = /^[a-z][a-z0-9-]{0,62}$/u;

function parseSource(raw: unknown, at: string, ops: boolean): OrgSource | string {
  if (!isObj(raw)) return `${at} must be a mapping`;
  const id = str(raw.id); const label = str(raw.label); const path = str(raw.path); const read = str(raw.read); const impact = str(raw.impact);
  if (!ID.test(id)) return `${at}.id must be a slug`;
  if (!label || !path || !impact) return `${at}: label · path · impact required`;
  if (!['yaml', 'json', 'org-map'].includes(read)) return `${at}.read must be yaml | json | org-map`;
  const keys = Array.isArray(raw.keys) ? raw.keys.filter((k): k is string => typeof k === 'string' && k.trim() !== '').map(k => k.trim()) : [];
  if (!keys.length) return `${at}.keys must be a non-empty list`;
  const who = raw.who === 'dir' ? 'dir' : typeof raw.who === 'number' && Number.isInteger(raw.who) && raw.who >= 0 ? raw.who : null;
  if (who === null) return `${at}.who must be a key index or dir`;
  const rows = isObj(raw.rows) && str(raw.rows.at) && str(raw.rows.id) ? { at: str(raw.rows.at), id: str(raw.rows.id) } : undefined;
  const command = str(raw.command);
  if (ops && !command) return `${at}.command required (the command family that writes this ledger)`;
  return { id, label, path, read: read as SourceRead, keys, who, impact, ...(command ? { command } : {}), ...(rows ? { rows } : {}) };
}

/** Parse the pack. Every field is required — a bad pack is an error, never a silent default (fail-closed). Pure. */
export function parseOrgChangePack(raw: unknown): { pack: OrgChangePack | null; error: string | null } {
  const bad = (e: string) => ({ pack: null, error: `org-change pack: ${e}` });
  if (!isObj(raw) || raw.version !== 1) return bad('version must be 1');
  const cardTo = str(raw.card_to).toUpperCase(); const incidentOwner = str(raw.incident_owner).toUpperCase(); const busOwner = str(raw.bus_owner).toUpperCase();
  if (!SEAT.test(cardTo) || !SEAT.test(incidentOwner) || !SEAT.test(busOwner)) return bad('card_to · incident_owner · bus_owner must be seat ids');
  const cardKind = str(raw.card_kind); const incidentSeverity = str(raw.incident_severity); const busSpace = str(raw.bus_space); const ref = str(raw.ref);
  if (!cardKind || !incidentSeverity || !busSpace || !ref) return bad('card_kind · incident_severity · bus_space · ref required');
  const sources: OrgSource[] = []; const ops: OrgSource[] = [];
  for (const [list, out, name] of [[raw.sources, sources, 'sources'], [raw.ops, ops, 'ops']] as const) {
    if (!Array.isArray(list) || !list.length) return bad(`${name} must be a non-empty list`);
    for (const [i, s] of list.entries()) {
      const r = parseSource(s, `${name}[${i}]`, name === 'ops');
      if (typeof r === 'string') return bad(r);
      if ([...sources, ...ops].some(x => x.id === r.id)) return bad(`${name}[${i}].id ${r.id} twice`);
      out.push(r);
    }
  }
  const lay = isObj(raw.layout) ? raw.layout : {};
  const dspLedger = str(lay.dsp_ledger);
  const handKinds = Array.isArray(lay.hand_kinds) ? lay.hand_kinds.filter((k): k is string => typeof k === 'string' && k.trim() !== '') : [];
  if (!dspLedger || !handKinds.length) return bad('layout.dsp_ledger · layout.hand_kinds required');
  const m = isObj(raw.memory) ? raw.memory : {};
  const memory = { seat: str(m.seat).toUpperCase(), name: str(m.name), replaces: Array.isArray(m.replaces) ? m.replaces.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [],
    type: str(m.type), kind: str(m.kind), scope: str(m.scope) };
  if (!SEAT.test(memory.seat) || !memory.name || !memory.type || !memory.kind || !memory.scope) return bad('memory.seat · name · type · kind · scope required');
  return { pack: { cardTo, cardKind, incidentOwner, incidentSeverity, busSpace, busOwner, ref, sources, ops, layout: { dspLedger, handKinds }, memory }, error: null };
}

export function loadOrgChangePack(path = orgChangePackPath()): { pack: OrgChangePack | null; error: string | null } {
  try { return existsSync(path) ? parseOrgChangePack(parseYaml(readFileSync(path, 'utf8'))) : { pack: null, error: `org-change pack: ${path} missing` }; }
  catch (e) { return { pack: null, error: `org-change pack: ${e instanceof Error ? e.message : String(e)}` }; }
}

// ── structure: flatten → diff (YAML key comparison · no text matching) ──────────────────────────────────────────────

/** JSON with sorted object keys — the comparison value of one key (order in the file never makes a change). */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Index an array (at) by a field (id) — seat-registry `seats: [{address …}]` → `seats: {ADDR: {…}}`. */
export function indexRows(doc: unknown, rows: { readonly at: string; readonly id: string } | undefined): unknown {
  if (!rows || !isObj(doc) || !Array.isArray(doc[rows.at])) return doc;
  const map: Record<string, unknown> = {};
  for (const r of doc[rows.at] as unknown[]) if (isObj(r) && typeof r[rows.id] === 'string') map[String(r[rows.id])] = r;
  return { ...doc, [rows.at]: map };
}

/** The YAML key paths of `keys` (dot path · `*` = every key at that level) → flat `path → stableJson(value)`. Pure. */
export function flattenKeys(doc: unknown, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (node: unknown, segs: readonly string[], at: readonly string[]): void => {
    if (!segs.length) { if (node !== undefined) out[at.join('.')] = stableJson(node); return; }
    if (!isObj(node)) return;
    const [head, ...rest] = segs;
    if (head === '*') { for (const k of Object.keys(node).sort()) walk(node[k], rest, [...at, k]); return; }
    if (Object.hasOwn(node, head!)) walk(node[head!], rest, [...at, head!]);
  };
  for (const k of keys) walk(doc, k.split('.'), []);
  return out;
}

export interface OrgChange {
  readonly source: string; readonly label: string; readonly file: string; readonly key: string;
  /** the seat / agent / root the change is about */
  readonly who: string;
  /** null = absent on that side */
  readonly from: string | null; readonly to: string | null;
  readonly impact: string;
}

const dirOf = (file: string): string => { const parts = file.split('/'); return parts.length >= 2 ? parts[parts.length - 2]! : file; };
export const whoOf = (src: Pick<OrgSource, 'who'>, file: string, key: string): string => (src.who === 'dir' ? dirOf(file) : key.split('.')[src.who] ?? key);

/** Key-by-key diff of two flattened maps. Pure. */
export function diffFlat(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): Array<{ key: string; from: string | null; to: string | null }> {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter(k => before[k] !== after[k]).map(k => ({ key: k, from: before[k] ?? null, to: after[k] ?? null }));
}

/** One file's changes under a source (before/after = parsed docs · undefined = the file is absent on that side). Pure. */
export function diffDocs(src: OrgSource, file: string, before: unknown, after: unknown): OrgChange[] {
  const b = flattenKeys(indexRows(before, src.rows), src.keys); const a = flattenKeys(indexRows(after, src.rows), src.keys);
  return diffFlat(b, a).map(d => ({ source: src.id, label: src.label, file, key: d.key, who: whoOf(src, file, d.key), from: d.from, to: d.to, impact: src.impact }));
}

const escapeRe = (s: string): string => s.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
/** A source path glob (`*` = one path segment · `**` = any depth) — a path match, never a text match. */
export function pathMatches(glob: string, path: string): boolean {
  const re = glob.split('**').map(part => part.split('*').map(escapeRe).join('[^/]*')).join('.*');
  return new RegExp(`^${re}$`, 'u').test(path);
}
export const sourceOf = (pack: Pick<OrgChangePack, 'sources'>, path: string): OrgSource | null => pack.sources.find(s => pathMatches(s.path, path)) ?? null;

// ── cards ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type CardOrigin = 'repo' | 'ops' | 'layout';
export interface OrgCard {
  /** dedupe key (pr:<n> · commit:<sha12> · ops:<source>:<at> · layout:<actor>:<first at>) */
  readonly key: string;
  readonly origin: CardOrigin;
  /** the seats / agents the card is about (first seen order) */
  readonly who: readonly string[];
  readonly evidence: string;
  readonly impacts: readonly string[];
  readonly lines: readonly string[];
  readonly at: string;
  readonly actor?: string;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);
const show = (v: string | null): string => (v === null ? '없음' : clip(v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v, 90));
export const changeLine = (c: OrgChange): string => `${c.label} ${c.who}: ${c.key} ${show(c.from)} → ${show(c.to)}`;
const uniq = (xs: readonly string[]): string[] => [...new Set(xs)];

/** The squash-merge subject's PR trailer `(#N)` — commit metadata, not prose. */
export function prOfSubject(subject: string): number | null {
  const m = /\(#(\d+)\)\s*$/u.exec(subject.trim());
  return m ? Number(m[1]) : null;
}

export interface RepoFile {
  readonly path: string;
  /** parsed docs (yaml/json → value · org-map → the DEFAULT_ORG object) · undefined = absent on that side */
  readonly before: unknown; readonly after: unknown;
  /** the file changed but could not be read as structure (the card still names it — never silent) */
  readonly unreadable?: string;
}
export interface RepoCommit { readonly sha: string; readonly subject: string; readonly at: string; readonly files: readonly RepoFile[] }

/** One card per landed commit that changed a 보직 key (a PR's changes are one card). Pure. */
export function repoCards(commits: readonly RepoCommit[], pack: Pick<OrgChangePack, 'sources'>, landed: (pr: number) => boolean | null = () => null): OrgCard[] {
  const out: OrgCard[] = [];
  for (const c of commits) {
    const changes: OrgChange[] = []; const unread: string[] = [];
    for (const f of c.files) {
      const src = sourceOf(pack, f.path);
      if (!src) continue;
      if (f.unreadable) { unread.push(`${src.label} ${f.path} — 구조로 못 읽음(${clip(f.unreadable, 80)})`); continue; }
      changes.push(...diffDocs(src, f.path, f.before, f.after));
    }
    if (!changes.length && !unread.length) continue;
    const pr = prOfSubject(c.subject);
    const l = pr === null ? null : landed(pr);
    const evidence = `${pr === null ? `커밋 ${c.sha.slice(0, 12)}` : `PR #${pr} (${c.sha.slice(0, 12)})${l === true ? ' · 착지 원장 landed' : ''}`} «${clip(c.subject, 120)}»`;
    out.push({ key: pr === null ? `commit:${c.sha.slice(0, 12)}` : `pr:${pr}`, origin: 'repo', who: uniq(changes.map(x => x.who)), evidence,
      impacts: uniq(changes.map(x => x.impact)), lines: [...changes.map(changeLine), ...unread], at: c.at });
  }
  return out;
}

/** Operations ledgers: the flat snapshot of each ops source (undefined doc = the file is absent → an empty map). Pure. */
export function opsSnapshot(pack: Pick<OrgChangePack, 'ops'>, docs: Readonly<Record<string, unknown>>): Record<string, Record<string, string>> {
  return Object.fromEntries(pack.ops.map(s => [s.id, flattenKeys(indexRows(docs[s.id], s.rows), s.keys)]));
}

/** Ops changes tick to tick → one card per source (OP) ⊕ the hand rows (DSP). A source missing on either side is skipped. Pure. */
export function opsCards(pack: Pick<OrgChangePack, 'ops'>, prev: Readonly<Record<string, Record<string, string>>>, next: Readonly<Record<string, Record<string, string>>>, isHand: (seat: string) => boolean, now: Date): { cards: OrgCard[]; dsp: OrgChange[] } {
  const cards: OrgCard[] = []; const dsp: OrgChange[] = [];
  for (const s of pack.ops) {
    if (!prev[s.id] || !next[s.id]) continue;
    const all = diffFlat(prev[s.id]!, next[s.id]!).map(d => ({ source: s.id, label: s.label, file: s.path, key: d.key, who: whoOf(s, s.path, d.key), from: d.from, to: d.to, impact: s.impact }));
    const hands = all.filter(c => isHand(c.who)); const mine = all.filter(c => !isHand(c.who));
    dsp.push(...hands);
    if (!mine.length) continue;
    cards.push({ key: `ops:${s.id}:${now.toISOString()}`, origin: 'ops', who: uniq(mine.map(c => c.who)), evidence: `운영 명령(${s.command}) · 원장 ${s.path}`,
      impacts: [s.impact], lines: mine.map(changeLine), at: now.toISOString() });
  }
  return { cards, dsp };
}

// ── els 배치 ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface JournalLike {
  readonly workspaces: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly tabs: ReadonlyArray<{ readonly id: string; readonly workspaceId: string }>;
  readonly panes: ReadonlyArray<{ readonly id: string; readonly tabId: string; readonly seatIdentity?: string; readonly parentPane?: string; readonly command?: readonly string[] }>;
}
export interface LayoutTab { readonly ws: string; readonly wsName: string; readonly tab: string; readonly hand: boolean }
export interface LayoutSnap { readonly ws: Readonly<Record<string, string>>; readonly tabs: Readonly<Record<string, LayoutTab>> }

/** The layout facts OP is told about: every space (id → name) ⊕ the tab of every seat / loop view (subject → space). Worker
 *  children (parentPane) are not subjects. `loopAgentOf` = the loop-view pane's agent (loop-view.ts loopViewPaneAgent). Pure. */
export function layoutSnap(j: JournalLike, isHand: (seat: string) => boolean, loopAgentOf: (command: readonly string[] | undefined) => string | undefined): LayoutSnap {
  const ws: Record<string, string> = {}; const tabs: Record<string, LayoutTab> = {};
  for (const w of j.workspaces) ws[w.id] = w.name;
  const tabWs = new Map(j.tabs.map(t => [t.id, t.workspaceId]));
  for (const p of [...j.panes].sort((a, b) => a.tabId.localeCompare(b.tabId) || a.id.localeCompare(b.id))) {
    if (p.parentPane) continue;
    const agent = loopAgentOf(p.command);
    const subject = p.seatIdentity ? p.seatIdentity.toUpperCase() : agent ? `loop:${agent}` : null;
    if (!subject || tabs[subject]) continue;
    const wsId = tabWs.get(p.tabId) ?? '';
    tabs[subject] = { ws: wsId, wsName: ws[wsId] ?? wsId, tab: p.tabId, hand: !subject.startsWith('loop:') && isHand(subject) };
  }
  return { ws, tabs };
}

export type LayoutWhat = 'ws-open' | 'ws-close' | 'ws-rename' | 'tab-open' | 'tab-close' | 'tab-move';
export interface LayoutEvent {
  readonly what: LayoutWhat; readonly subject: string; readonly from: string | null; readonly to: string | null; readonly hand: boolean;
  readonly tab?: string; readonly ws?: string;
  readonly at: string; readonly actor: string;
}
/** One row of the els server's layout audit (src/els/layout-audit.ts). */
export interface LayoutAuditRow { readonly at: string; readonly op: string; readonly actor: string; readonly ws?: string; readonly tab?: string; readonly pane?: string; readonly id?: string; readonly name?: string; readonly seat?: string; readonly title?: string }

/** Snapshot → snapshot: what moved (subject · from → to). The actor and time come from attribute(). Pure. */
export function layoutEvents(prev: LayoutSnap, next: LayoutSnap, now: Date): LayoutEvent[] {
  const at = now.toISOString(); const out: LayoutEvent[] = [];
  for (const id of uniq([...Object.keys(prev.ws), ...Object.keys(next.ws)]).sort()) {
    const a = prev.ws[id]; const b = next.ws[id];
    if (a === b) continue;
    out.push({ what: a === undefined ? 'ws-open' : b === undefined ? 'ws-close' : 'ws-rename', subject: b ?? a!, from: a ?? null, to: b ?? null, hand: false, ws: id, at, actor: 'unknown' });
  }
  for (const s of uniq([...Object.keys(prev.tabs), ...Object.keys(next.tabs)]).sort()) {
    const a = prev.tabs[s]; const b = next.tabs[s];
    if (a && b && a.ws === b.ws) continue;
    const hand = (b ?? a)!.hand;
    // a space rename alone moves no tab (same ws id)
    if (!a) out.push({ what: 'tab-open', subject: s, from: null, to: b!.wsName, hand, tab: b!.tab, ws: b!.ws, at, actor: 'unknown' });
    else if (!b) out.push({ what: 'tab-close', subject: s, from: a.wsName, to: null, hand, tab: a.tab, ws: a.ws, at, actor: 'unknown' });
    else out.push({ what: 'tab-move', subject: s, from: a.wsName, to: b.wsName, hand, tab: b.tab, ws: b.ws, at, actor: 'unknown' });
  }
  return out;
}

/** The command behind an event: the newest audit row on the same tab / space / seat (structured ids only). Pure. */
export function attribute(ev: LayoutEvent, rows: readonly LayoutAuditRow[]): LayoutEvent {
  const seat = ev.subject.startsWith('loop:') ? null : ev.subject;
  const hit = [...rows].reverse().find(r =>
    (ev.tab !== undefined && r.tab === ev.tab)
    || (ev.what.startsWith('ws-') && ev.ws !== undefined && (r.ws === ev.ws || (r.op === 'rename' && r.id === ev.ws) || (ev.from !== null && r.ws === ev.from) || (ev.to !== null && r.ws === ev.to)))
    || (ev.what === 'tab-open' && seat !== null && (r.seat === seat || r.title === seat))
    || (ev.what === 'tab-open' && seat === null && r.title === ev.subject));
  return hit ? { ...ev, actor: hit.actor || 'unknown', at: hit.at } : ev;
}

const WHAT_KO: Readonly<Record<LayoutWhat, string>> = { 'ws-open': '공간 생성', 'ws-close': '공간 닫힘', 'ws-rename': '공간 이름', 'tab-open': '탭 열림', 'tab-close': '탭 닫힘', 'tab-move': '탭 이동' };
export const layoutLine = (e: LayoutEvent): string =>
  e.what === 'tab-open' ? `${e.subject} ${WHAT_KO[e.what]} → ${e.to}` : e.what === 'tab-close' ? `${e.subject} ${WHAT_KO[e.what]} (${e.from})`
    : e.what === 'ws-open' ? `${WHAT_KO[e.what]} ${e.to}` : e.what === 'ws-close' ? `${WHAT_KO[e.what]} ${e.from}` : `${e.what === 'tab-move' ? `${e.subject} ` : ''}${WHAT_KO[e.what]} ${e.from} → ${e.to}`;

/** OP's pending layout events by actor → one card per actor once the actor has been quiet `batchMin` (a tidy-up burst is one
 *  card). Hand events never reach here (DSP). Pure. */
export function batchLayout(pending: readonly LayoutEvent[], now: Date, batchMin: number): { ready: OrgCard[]; keep: LayoutEvent[] } {
  const by = new Map<string, LayoutEvent[]>();
  for (const e of pending) by.set(e.actor, [...(by.get(e.actor) ?? []), e]);
  const ready: OrgCard[] = []; const keep: LayoutEvent[] = [];
  for (const [actor, evs] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    const times = evs.map(e => Date.parse(e.at)).filter(Number.isFinite);
    const last = times.length ? Math.max(...times) : now.getTime();
    if (now.getTime() - last < batchMin * 60_000) { keep.push(...evs); continue; }
    const first = times.length ? new Date(Math.min(...times)).toISOString() : now.toISOString();
    const spanMin = times.length ? Math.round((last - Math.min(...times)) / 60_000) : 0;
    ready.push({ key: `layout:${actor}:${first}`, origin: 'layout', who: uniq(evs.map(e => e.subject)), actor, at: first,
      evidence: `els 배치 명령 ${evs.length}건 · 명령 주체 ${actor === 'unknown' ? '모름(서버 감사 줄 없음)' : actor} · ${spanMin}분 안 묶음 · 원장 els journal ⊕ layout-audit`,
      impacts: ['자리 탭이 사는 공간(깨움·배정 범위)'], lines: evs.map(layoutLine) });
  }
  return { ready, keep };
}

// ── card text · bus line ────────────────────────────────────────────────────────────────────────────────────────────

const TITLE: Readonly<Record<CardOrigin, string>> = { repo: '보직 변경', ops: '보직 변경', layout: '배치 변경' };
export function cardTitle(c: OrgCard, from: string): string {
  return `[${TITLE[c.origin]} · ${from}] ${clip(c.who.join(' · ') || '?', 80)} — ${c.lines.length}건`;
}
/** OP card body: who · what (before → after) · evidence · impact. Pure. */
export function cardBody(c: OrgCard, from: string, linesMax: number, memoryName: string): string {
  const shown = c.lines.slice(0, linesMax);
  return [cardTitle(c, from), ...shown.map(l => `· ${l}`), ...(c.lines.length > shown.length ? [`· … 외 ${c.lines.length - shown.length}건`] : []),
    `근거: ${c.evidence}`, `영향: ${c.impacts.join(' · ')}`,
    `기억: OP 고정 카드 ${memoryName} 는 정본에서 다시 만들어진다 · 원장 eln loop body org-change-notify status`].join('\n');
}
export const busLine = (c: OrgCard, from: string): string => `${cardTitle(c, from)} · ${clip(c.lines.slice(0, 3).join(' / '), 300)} · 근거 ${clip(c.evidence, 160)}`;

// ── ③ OP 고정 기억 카드 (정본에서 재생성) ─────────────────────────────────────────────────────────────────────────────

/** The memory card from the canon docs at the ref (source id → [file, doc]) — one line per seat / agent, never a hand copy. Pure. */
export function renderOrgCurrent(pack: Pick<OrgChangePack, 'sources'>, canon: ReadonlyArray<{ readonly path: string; readonly doc: unknown }>, ref: string, at: string): { description: string; body: string; hash: string } {
  const lines: string[] = [];
  const headline: string[] = [];
  for (const s of pack.sources) {
    const by = new Map<string, string[]>();
    for (const f of canon.filter(x => pathMatches(s.path, x.path)).sort((a, b) => a.path.localeCompare(b.path))) {
      const flat = flattenKeys(indexRows(f.doc, s.rows), s.keys);
      for (const [k, v] of Object.entries(flat)) {
        const who = whoOf(s, f.path, k);
        const rest = s.who === 'dir' ? k : k.split('.').filter((_, i) => i !== s.who).join('.');
        by.set(who, [...(by.get(who) ?? []), `${rest}=${show(v)}`]);
        // the headline: every org-map seat with its role (DEFAULT_ORG seats.<ID> = { role })
        if (s.read === 'org-map' && rest === 'seats') { try { const r = (JSON.parse(v) as { role?: unknown }).role; if (typeof r === 'string') headline.push(`${who}=${r}`); } catch { /* not a seat row */ } }
      }
    }
    if (!by.size) continue;
    lines.push(`## ${s.label} (${s.path})`);
    for (const [who, kv] of by) lines.push(`- ${who}: ${kv.join(' · ')}`);
  }
  const body = [`조직 현재 — 자동 생성(${ref.slice(0, 12)} · ${at}) · 정본(아래 파일)에서 매 보직 변경마다 다시 만든다 · 손 사본 아님`, ...lines].join('\n');
  const description = clip(`조직 현재(자동 · 정본 ${ref.slice(0, 12)}) — ${headline.join(' · ') || '정본 읽기 실패'} · 바뀌면 OP 카드(COS ①)와 함께 갱신`, 1000);
  return { description, body: clip(body, 15_000), hash: createHash('sha256').update(body.replace(/^.*\n/u, '')).digest('hex').slice(0, 16) };
}

// ── org-map.ts (TS) as structure: the DEFAULT_ORG object literal through the TypeScript AST (no eval · no text match) ──

type TsNode = import('typescript').Node;
/** DEFAULT_ORG of an org-map.ts text → the plain object · null = not found / not a literal. Pure (TypeScript parser only). */
export function orgMapLiteral(text: string): unknown {
  const ts = require('typescript') as typeof import('typescript');
  const sf = ts.createSourceFile('org-map.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const value = (n: TsNode): unknown => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isNumericLiteral(n)) return Number(n.text);
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isArrayLiteralExpression(n)) return n.elements.map(value);
    if (ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n)) return value(n.expression);
    if (ts.isObjectLiteralExpression(n)) {
      const o: Record<string, unknown> = {};
      for (const p of n.properties) {
        if (!ts.isPropertyAssignment(p)) return undefined;
        const k = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : null;
        if (k === null) return undefined;
        const v = value(p.initializer);
        if (v === undefined) return undefined;
        o[k] = v;
      }
      return o;
    }
    return undefined;
  };
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === 'DEFAULT_ORG' && d.initializer) { const v = value(d.initializer); return v === undefined ? null : v; }
    }
  }
  return null;
}

/** Parse one canon file's text by its source's read kind · throws on an unreadable structure (the caller names it). */
export function readSourceText(read: SourceRead, text: string): unknown {
  if (read === 'json') return JSON.parse(text) as unknown;
  if (read === 'yaml') return parseYaml(text) as unknown;
  const o = orgMapLiteral(text);
  if (o === null) throw new Error('DEFAULT_ORG object literal not found');
  return o;
}
