// KIT agent-rights — a loop agent's action rights declared in policy YAML (JUDGE-BUTLER-RIGHTS · 대표 12-01 10:3x «빠르게 판정 집사에
// 행동권을 주세요» · 원칙: 루프 에이전트 행동권은 조율자급으로 넓게 · 거부 목록 방식(OP/대표 카드는 돈·보안·비가역만) · 플러그인 YAML 정의 ·
// 에이전트 전용 TS 0).
//
// S: 12-01 JUD 인계(#254633 · #254786 → #255065)를 판정 집사가 «허용된 명령에 없어 수락할 수 없다»(#255082)로 거절했다. 목소리의 명령은
//    TS 에 박힌 닫힌 여섯(sign · explain · propose-narrow · expire-due · escalate · demote)뿐이라, 인계 접수·칸 주인 이관·HOLD·재리뷰
//    요청·반송 같은 조율자 일은 «권한 밖» 이었다 → JUD 탭 0 인데 JUD 앞 막힘이 남았다.
// C: 그 일들은 이미 있는 문(우편 · 영수 · 사건 원장 · eln CLI)으로 다 할 수 있다 — 빠진 것은 «무엇을 해도 되나» 의 선언뿐이었다.
// Q: 새 행동을 TS 없이 YAML 한 줄로 늘리고, 돈·보안·비가역만 위(L0)로 올리려면?
// A: 정책 YAML 의 `rights:` 절(graphs/policies/<file>#rights) = 행동 표(id · 설명 · 인자 꼴 · 단계 = 범용 포트) ⊕ 거부 목록(deny).
//    이 kit 은 표를 읽고(parseRights) · 목소리 프롬프트에 «할 수 있는 명령» 으로 펼치고(rightsPrompt) · 목소리가 고른 명령을 인자 꼴 검사 →
//    거부 목록 · 가드 → 포트 실행(runRight)한다. 포트는 넷 뿐: record(에이전트 사건 원장 = 접수 id) · receipt(우편 영수) · mail(우편) ·
//    eln(CLI argv · 셸 없음). 거부 목록 꼴 = {status:'denied'} — 부르는 쪽이 L0 카드 1장으로 올린다.
//
// 세 얼굴: 관측 = record 포트의 사건(kind rights) ⊕ 각 단계의 ref(msg:/case:/eln:) · 판단 근거 = 그 YAML 표 하나 ·
//   수복과 인계 = 단계 실패 = 그 줄로 멈춤(앞 단계 ref 는 남는다) · 거부 = L0 카드 · 모르는 명령 = null(부르는 쪽의 옛 «권한 밖» 길).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

/** Argument kinds — each a closed pattern (a value that does not match is refused before any port runs). */
export const ARG_PATTERNS = {
  msg: /^\d{1,10}$/u,
  pr: /^\d{1,7}$/u,
  cell: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/u,
  cells: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}(,[A-Za-z0-9][A-Za-z0-9_.-]{0,95}){0,19}$/u,
  hold: /^H-\d{1,6}$/u,
  seat: /^[A-Z][A-Z0-9_-]{0,63}$/u,
  head: /^[0-9a-f]{7,40}$/u,
  text: /^[^\0]{1,600}$/u,
} as const;
export type ArgKind = keyof typeof ARG_PATTERNS;
export const PORTS = ['record', 'receipt', 'mail', 'eln'] as const;
export type PortName = typeof PORTS[number];

export interface RightStep {
  readonly port: PortName;
  /** record: the case kind · mail: the message kind (default request) */
  readonly kind?: string;
  /** record: subject template · mail: body template */
  readonly subject?: string;
  readonly why?: string;
  readonly body?: string;
  /** mail: target (template · must resolve to a seat address) */
  readonly to?: string;
  /** receipt: msg template ⊕ the state */
  readonly msg?: string;
  readonly state?: 'accepted' | 'done' | 'rejected';
  /** eln: argv templates (no shell) */
  readonly argv?: readonly string[];
}
export interface RightDenyIf { readonly guard: string; readonly arg: string; readonly as: string }
export interface RightAction { readonly id: string; readonly describe: string; readonly args: Readonly<Record<string, ArgKind>>; readonly steps: readonly RightStep[]; readonly denyIf?: RightDenyIf }
export interface DenyRow { readonly id: string; readonly why: string }
export interface RightsTable { readonly agent: string; readonly actions: readonly RightAction[]; readonly deny: readonly DenyRow[] }

const ID_RE = /^[a-z][a-z0-9-]{1,40}$/u;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '').trim();

/** Pure: parse one `rights:` section. Errors returned, never thrown; a table with errors is not usable (null). */
export function parseRights(raw: unknown): { table: RightsTable | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { table: null, errors: ['rights: must be an object { agent, actions, deny }'] };
  const agent = str(raw.agent).toUpperCase();
  if (!ARG_PATTERNS.seat.test(agent)) errors.push('rights.agent must be the agent address');
  const deny: DenyRow[] = [];
  (Array.isArray(raw.deny) ? raw.deny : []).forEach((d, i) => {
    const id = str(isObj(d) ? d.id : ''); const why = str(isObj(d) ? d.why : '');
    if (!ID_RE.test(id) || !why) errors.push(`rights.deny[${i}] needs id and why`);
    else deny.push({ id, why });
  });
  const actions: RightAction[] = [];
  (Array.isArray(raw.actions) ? raw.actions : []).forEach((a, i) => {
    const at = `rights.actions[${i}]`;
    if (!isObj(a)) { errors.push(`${at} must be an object`); return; }
    const id = str(a.id); const describe = str(a.describe);
    if (!ID_RE.test(id)) errors.push(`${at}.id must be a lowercase action id`);
    if (actions.some(x => x.id === id) || deny.some(x => x.id === id)) errors.push(`${at}: duplicate id ${id} (an action and a deny row never share an id)`);
    if (!describe) errors.push(`${at}.describe is required (the voice reads it)`);
    const args: Record<string, ArgKind> = {};
    for (const [k, v] of Object.entries(isObj(a.args) ? a.args : {})) {
      if (!/^[a-z][a-z0-9_]{0,30}$/u.test(k) || !Object.hasOwn(ARG_PATTERNS, str(v))) errors.push(`${at}.args.${k}: kind must be ${Object.keys(ARG_PATTERNS).join('|')}`);
      else args[k] = str(v) as ArgKind;
    }
    const steps: RightStep[] = [];
    (Array.isArray(a.steps) ? a.steps : []).forEach((s, j) => {
      const sat = `${at}.steps[${j}]`;
      if (!isObj(s) || !(PORTS as readonly string[]).includes(str(s.port))) { errors.push(`${sat}.port must be ${PORTS.join('|')}`); return; }
      const port = str(s.port) as PortName;
      if (port === 'eln' && (!Array.isArray(s.argv) || !s.argv.length)) errors.push(`${sat}: eln needs argv`);
      if (port === 'mail' && (!str(s.to) || !str(s.body))) errors.push(`${sat}: mail needs to and body`);
      if (port === 'receipt' && (!str(s.msg) || !['accepted', 'done', 'rejected'].includes(str(s.state)))) errors.push(`${sat}: receipt needs msg and state accepted|done|rejected`);
      if (port === 'record' && (!str(s.kind) || !str(s.subject))) errors.push(`${sat}: record needs kind and subject`);
      for (const t of [s.subject, s.why, s.body, s.to, s.msg, ...(Array.isArray(s.argv) ? s.argv : [])]) for (const m of str(t).matchAll(/\{(?:evidence:)?([a-z][a-z0-9_]*)\}/gu))
        if (m[1] !== 'agent' && !Object.hasOwn(args, m[1]!)) errors.push(`${sat}: {${m[1]}} is not one of args`);
      steps.push({ port, ...(str(s.kind) ? { kind: str(s.kind) } : {}), ...(str(s.subject) ? { subject: str(s.subject) } : {}), ...(str(s.why) ? { why: str(s.why) } : {}),
        ...(str(s.body) ? { body: str(s.body) } : {}), ...(str(s.to) ? { to: str(s.to) } : {}), ...(str(s.msg) ? { msg: str(s.msg) } : {}),
        ...(str(s.state) ? { state: str(s.state) as RightStep['state'] } : {}), ...(Array.isArray(s.argv) ? { argv: s.argv.map(x => String(x)) } : {}) });
    });
    if (!steps.length) errors.push(`${at}.steps needs at least one port step`);
    let denyIf: RightDenyIf | undefined;
    if (isObj(a.deny_if)) {
      denyIf = { guard: str(a.deny_if.guard), arg: str(a.deny_if.arg), as: str(a.deny_if.as) };
      if (!denyIf.guard || !Object.hasOwn(args, denyIf.arg)) errors.push(`${at}.deny_if needs guard and an arg of this action`);
      if (!deny.some(d => d.id === denyIf!.as)) errors.push(`${at}.deny_if.as ${denyIf.as} is not a deny row`);
    }
    actions.push({ id, describe, args, steps, ...(denyIf ? { denyIf } : {}) });
  });
  if (!actions.length) errors.push('rights.actions needs at least one action');
  return { table: errors.length ? null : { agent, actions, deny }, errors };
}

/** `graphs/policies/<file>#<key>` → the parsed table (repo root default = this checkout). Throws on a missing / broken table. */
export function loadRights(ref: string, repoRoot = resolve(import.meta.dir, '../../..')): RightsTable {
  const [file, key = 'rights'] = ref.split('#');
  const path = join(repoRoot, file!);
  if (!existsSync(path)) throw new Error(`agent-rights: no ${ref}`);
  const doc = parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const section = doc?.[key];
  // Expand sibling lists once, in place. Validate the combined IDs and guards in parseRights.
  if (isObj(section) && Array.isArray(section.actions)) {
    section.actions = section.actions.flatMap((row: unknown) => {
      if (!isObj(row) || !Object.hasOwn(row, 'include')) return [row];
      const name = row.include;
      if (Object.keys(row).length !== 1 || typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*\.yaml$/u.test(name))
        throw new Error(`agent-rights ${ref}: invalid include`);
      const dir = dirname(realpathSync(path));
      const sibling = realpathSync(join(dir, name));
      if (dirname(sibling) !== dir) throw new Error(`agent-rights ${ref}: invalid include ${name}`);
      const rows: unknown = parse(readFileSync(sibling, 'utf8'));
      if (!Array.isArray(rows) || !rows.length || rows.some(r => !isObj(r) || Object.hasOwn(r, 'include')))
        throw new Error(`agent-rights ${ref}: ${name} must be a non-empty leaf action list`);
      return rows;
    });
  }
  const r = parseRights(section);
  if (!r.table) throw new Error(`agent-rights ${ref}: ${r.errors.join(' · ')}`);
  return r.table;
}

const cache = new Map<string, RightsTable | null>();
/** Cached `loadRights` for a live door — fail-open: a missing / broken table = null (the caller keeps its closed commands only). */
export function cachedRights(ref: string): RightsTable | null {
  if (!cache.has(ref)) { try { cache.set(ref, loadRights(ref)); } catch { cache.set(ref, null); } }
  return cache.get(ref) ?? null;
}

/** The voice's «할 수 있는 명령» lines for the table (each a JSON command) ⊕ the deny list. Pure. */
export function rightsPrompt(t: RightsTable): string {
  const argsOf = (a: RightAction) => Object.entries(a.args).map(([k, v]) => `"${k}":"<${v}>"`).join(',');
  return [`선언된 행동(정책 YAML · 이 JSON 명령으로 · 조율자급 — 인계 접수·이관·HOLD·재리뷰·반송은 거절하지 말고 여기서 고른다):`,
    ...t.actions.map(a => `- {"cmd":"${a.id}"${Object.keys(a.args).length ? `,${argsOf(a)}` : ''}} — ${a.describe}`),
    `거부 목록(이 꼴은 실행하지 않고 L0 카드 1장으로 올린다 · 명령으로 넣으면 자동으로 올라간다): ${t.deny.map(d => `${d.id}(${d.why})`).join(' · ')}`].join('\n');
}

export interface RightsPorts {
  /** One case in the agent's own ledger — returns its ref (the «접수 id»). */
  record(kind: string, subject: string, why: string, refs: readonly string[]): string;
  receipt(msgId: number, state: 'accepted' | 'done' | 'rejected'): boolean;
  mail(to: string, body: string, kind: string): number | null;
  /** `eln <argv>` (no shell) as the agent. */
  eln(argv: readonly string[]): { ok: boolean; out: string };
  /** Current evidence of a cell (the `{evidence:<arg>}` template — --evidence overwrites, so the agent appends). */
  evidence?(cell: string): string | null;
  /** Named guards (deny_if): true = the target is in the deny class. */
  guard?(name: string, value: string): boolean;
}
export interface RightNotice {
  readonly to: string;
  readonly title: string;
  readonly detail: string;
}
export type RightOutcome =
  | { readonly status: 'done'; readonly id: string; readonly line: string; readonly refs: readonly string[]; /** Non-blocking notice/warning cards emitted by a passing guard (e.g. 80% VM budget warning to OP). */ readonly notices?: readonly RightNotice[] }
  | { readonly status: 'denied'; readonly id: string; readonly why: string; readonly line: string; readonly refs: readonly string[]; /** the decider of the deny category (profile) · absent = the caller's L0 */ readonly to?: string }
  | { readonly status: 'refused'; readonly id: string; readonly line: string; readonly refs: readonly string[] };

const fill = (tpl: string, args: Readonly<Record<string, string>>, agent: string, evidence: (k: string) => string): string =>
  tpl.replace(/\{evidence:([a-z][a-z0-9_]*)\}/gu, (_m, k: string) => evidence(k)).replace(/\{([a-z][a-z0-9_]*)\}/gu, (_m, k: string) => (k === 'agent' ? agent : args[k] ?? ''));

/** One command from the voice → denied / refused / done (null = not this table's command). Never throws. */
export async function runRight(t: RightsTable, cmd: Record<string, unknown>, ports: RightsPorts): Promise<RightOutcome | null> {
  const id = str(cmd.cmd);
  const deny = t.deny.find(d => d.id === id);
  if (deny) return { status: 'denied', id, why: deny.why, line: `${id}: 거부 목록 — ${deny.why} → L0 카드`, refs: [] };
  const a = t.actions.find(x => x.id === id);
  if (!a) return null;
  const args: Record<string, string> = {};
  for (const [k, kind] of Object.entries(a.args)) {
    const raw = kind === 'text' ? str(cmd[k]) : str(cmd[k]).replace(/^#/u, '');
    const v = kind === 'seat' || kind === 'hold' ? raw.toUpperCase() : raw;
    if (!ARG_PATTERNS[kind].test(v)) return { status: 'refused', id, line: `${id}: 인자 ${k} 가 ${kind} 꼴이 아니다(${v.slice(0, 40) || '없음'})`, refs: [] };
    args[k] = v;
  }
  if (a.denyIf) {
    let hit = false;
    try { hit = !!ports.guard?.(a.denyIf.guard, args[a.denyIf.arg]!); } catch { hit = true; } // a guard that cannot answer = deny (fail-closed)
    if (hit) { const d = t.deny.find(x => x.id === a.denyIf!.as)!; return { status: 'denied', id: d.id, why: d.why, line: `${id} ${args[a.denyIf.arg]}: 거부 목록 ${d.id} — ${d.why} → L0 카드`, refs: [] }; }
  }
  const evidence = (k: string): string => { try { return ports.evidence?.(args[k] ?? '') ?? ''; } catch { return ''; } };
  const refs: string[] = []; const lines: string[] = [];
  for (const s of a.steps) {
    try {
      if (s.port === 'record') {
        const ref = ports.record(s.kind!, fill(s.subject!, args, t.agent, evidence), fill(s.why ?? '', args, t.agent, evidence), refs);
        refs.push(ref); lines.push(`기록 ${ref}`);
      } else if (s.port === 'receipt') {
        const m = Number(fill(s.msg!, args, t.agent, evidence));
        const ok = Number.isInteger(m) && m > 0 && ports.receipt(m, s.state!);
        if (!ok) return { status: 'refused', id, line: `${id}: msg:${m} ${s.state} 영수 실패(받는 이가 ${t.agent} 가 아님?) · ${lines.join(' · ')}`, refs };
        refs.push(`msg:${m}`); lines.push(`msg:${m} ${s.state}`);
      } else if (s.port === 'mail') {
        const to = fill(s.to!, args, t.agent, evidence).toUpperCase();
        if (!ARG_PATTERNS.seat.test(to) || to === t.agent) return { status: 'refused', id, line: `${id}: 우편 받는 이 ${to} 가 주소가 아니다`, refs };
        const mid = ports.mail(to, fill(s.body!, args, t.agent, evidence), s.kind ?? 'request');
        if (mid) { refs.push(`msg:${mid}`); lines.push(`→ ${to} #${mid}`); } else lines.push(`→ ${to} (이미 보냄)`);
      } else {
        const argv = s.argv!.map(x => fill(x, args, t.agent, evidence));
        // a template that is a whole argv element and starts with «-» would read as an option — refused (no option injection)
        if (argv.some((x, k) => /^\{[a-z_:]+\}$/u.test(s.argv![k]!) && x.startsWith('-'))) return { status: 'refused', id, line: `${id}: 인자가 «-» 로 시작한다`, refs };
        const r = ports.eln(argv);
        if (!r.ok) return { status: 'refused', id, line: `${id}: eln ${argv.slice(0, 3).join(' ')} 실패 — ${r.out.trim().split('\n').pop()?.slice(0, 160) ?? ''} · ${lines.join(' · ')}`, refs };
        refs.push(`eln:${argv.slice(0, 2).join('-')}`); lines.push(`eln ${argv.slice(0, 3).join(' ')} ok`);
      }
    } catch (e) { return { status: 'refused', id, line: `${id}: ${s.port} 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`, refs }; }
  }
  return { status: 'done', id, line: `${id} ${Object.values(args).map(v => v.slice(0, 40)).join(' ')} — ${lines.join(' · ')}`.trim(), refs };
}
