// KIT mail-act-door — a loop agent's «act on a structured request, answer with the receipt» door (GUARDIAN-CAPACITY-DOOR · 0.4.3 P0 ·
// 대표 12-01 «요구사항을 던지면 늘려줘야 합니다 · 머신 현황도 알고 있어야» · «수호자가 자원 관리 책임을 지고 답을 할 수 있도록»).
//
// S: a loop agent's own inbox is answered by its voice (one LLM turn · own-inbox.ts). For a request the agent must simply carry out
//    (start a lease, give one back, print the status sheet) that turn is the slow, uncertain path, and nothing bounded the money.
// C: the rights to run the commands already exist (kit/agent-rights coordinator profile · ledger · deny list) — no new rights here.
// Q: how does a mail become an executed command and a receipt reply inside the same tick, declared in YAML?
// A: a door policy (graphs/policies/doors/<id>.yaml) maps a mail REF (structured field — never the prose) to an intent = argv steps
//    with {from} {id} {reason} {line} {arg} {units} slots. Steps run through the caller's port (live = the agent's rights profile).
//    `budget: true` intents first run the budget step; spend ≥ cap or unmeasurable → no step runs, ONE card to `over_to`.
//    The agent declares it in agent.yaml `doors: [graphs/policies/doors/<id>.yaml]`; own-inbox.ts tries the doors before the voice.
//
// 세 얼굴: 관측 = the reply (근거 msg:<id> · each step's rc ⊕ output) ⊕ the rights ledger row per step / 판단 근거 = the door YAML ⊕
//   the budget step's JSON / 수복과 인계 = a failed step stops the intent (its rc and last line are in the reply) · over budget or
//   unknown spend → no execution ⊕ one decision card · a mail with no door ref → null (the voice answers as before).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dir, '../../..');

export interface DoorStep { readonly label: string; readonly argv: readonly string[] }
export interface DoorIntent {
  readonly id: string; readonly ref: string; readonly describe: string;
  /** ref ends with ':' → the rest of the ref is the argument */
  readonly arg: string | null; readonly per: number; readonly budget: boolean; readonly run: readonly DoorStep[];
  /** budget intents: at most this many machines per mail (over → no run ⊕ card) · the worst-case estimate uses it with ttlH */
  readonly maxUnits: number | null; readonly ttlH: number | null;
}
export interface DoorBudget { readonly spend: readonly string[]; readonly field: string; readonly capField: string; readonly fxField: string; readonly unitUsdPerH: number; readonly overTo: string }
export interface DoorPolicy { readonly id: string; readonly owner: string; readonly slaMin: number; readonly budget: DoorBudget | null; readonly intents: readonly DoorIntent[];
  /** GUARDIAN-ACT-BODY: a ref with this prefix that no intent takes is answered «no act door» (never handed to the voice) · null = none */
  readonly namespace?: string | null }

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const argvOf = (v: unknown): string[] | null => Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.length) ? v.map(String) : null;

/** Pure: the YAML document → policy (errors returned). */
export function parseDoor(raw: unknown): { door: DoorPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const d = raw && typeof raw === 'object' ? (raw as { door?: unknown }).door : null;
  if (!d || typeof d !== 'object') return { door: null, errors: ['door: must be an object'] };
  const o = d as Record<string, unknown>;
  const id = str(o.id); const owner = str(o.owner).toUpperCase(); const slaMin = Number(o.sla_min);
  const namespace = o.ref_namespace === undefined ? null : str(o.ref_namespace);
  if (namespace !== null && !/^[a-z][a-z0-9-]*:$/u.test(namespace)) errors.push('door.ref_namespace must be a kebab-case prefix ending in ":"');
  if (!/^[a-z][a-z0-9-]*$/u.test(id)) errors.push('door.id must be kebab-case');
  if (!owner) errors.push('door.owner is required');
  if (!(slaMin > 0)) errors.push('door.sla_min must be > 0');
  let budget: DoorBudget | null = null;
  if (o.budget !== undefined) {
    const b = o.budget as Record<string, unknown>;
    const spend = argvOf(b?.spend); const unit = Number(b?.unit_usd_per_h);
    if (!spend || !str(b.field) || !str(b.cap_field) || !str(b.fx_field) || !(unit > 0) || !str(b.over_to)) errors.push('door.budget needs spend argv · field · cap_field · fx_field · unit_usd_per_h > 0 · over_to');
    else budget = { spend, field: str(b.field), capField: str(b.cap_field), fxField: str(b.fx_field), unitUsdPerH: unit, overTo: str(b.over_to).toUpperCase() };
  }
  const intents: DoorIntent[] = [];
  const raws = o.intents && typeof o.intents === 'object' && !Array.isArray(o.intents) ? o.intents as Record<string, unknown> : {};
  for (const [iid, v] of Object.entries(raws)) {
    const x = (v ?? {}) as Record<string, unknown>;
    const ref = str(x.ref);
    const run = Array.isArray(x.run) ? x.run.map(s => ({ label: str((s as Record<string, unknown>)?.label), argv: argvOf((s as Record<string, unknown>)?.argv) })) : [];
    if (!ref) errors.push(`door.intents.${iid}.ref is required`);
    if (!run.length || run.some(s => !s.label || !s.argv)) errors.push(`door.intents.${iid}.run needs steps { label, argv }`);
    if (ref.endsWith(':') && !str(x.arg)) errors.push(`door.intents.${iid}: a ref ending in ':' needs arg`);
    if (namespace && !ref.startsWith(namespace)) errors.push(`door.intents.${iid}.ref must start with the door's ref_namespace ${namespace}`);
    if (x.budget === true && !budget) errors.push(`door.intents.${iid}: budget: true needs door.budget`);
    const per = x.per === undefined ? 1 : Number(x.per);
    if (!(Number.isInteger(per) && per > 0)) errors.push(`door.intents.${iid}.per must be a positive integer`);
    const maxUnits = x.max_units === undefined ? null : Number(x.max_units); const ttlH = x.ttl_h === undefined ? null : Number(x.ttl_h);
    if (x.budget === true && !(Number.isInteger(maxUnits) && maxUnits! > 0 && ttlH! > 0)) errors.push(`door.intents.${iid}: budget: true needs max_units (positive integer) and ttl_h > 0 — the worst-case estimate`);
    intents.push({ id: iid, ref, describe: str(x.describe), arg: str(x.arg) || null, per: per > 0 ? per : 1, budget: x.budget === true,
      run: run.map(s => ({ label: s.label, argv: s.argv ?? [] })), maxUnits: maxUnits && maxUnits > 0 ? maxUnits : null, ttlH: ttlH && ttlH > 0 ? ttlH : null });
  }
  if (!intents.length) errors.push('door.intents must name at least one intent');
  return { door: errors.length ? null : { id, owner, slaMin, budget, intents, ...(namespace ? { namespace } : {}) }, errors };
}

/** graphs/policies/doors/<id>.yaml → policy · throws when refused. */
export function loadDoor(ref: string, repoRoot = REPO): DoorPolicy {
  if (!/^graphs\/policies\/doors\/[a-z0-9][a-z0-9-]*\.yaml$/u.test(ref)) throw new Error(`door ${ref}: must be graphs/policies/doors/<id>.yaml`);
  const r = parseDoor((require('yaml') as typeof import('yaml')).parse(readFileSync(join(repoRoot, ref), 'utf8')));
  if (!r.door) throw new Error(`door ${ref} refused: ${r.errors.join(' · ')}`);
  return r.door;
}

/** The doors agent `id` declares (agent.yaml `doors:`) · [] = none / unreadable (fail-open: the voice answers). */
export function agentDoors(id: string, repoRoot = REPO): DoorPolicy[] {
  try {
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', id, 'agent.yaml'), 'utf8')) as { doors?: unknown } | null;
    return (Array.isArray(doc?.doors) ? doc!.doors : []).map(r => loadDoor(String(r), repoRoot));
  } catch { return []; }
}

export interface DoorMail { readonly id: number; readonly from: string; readonly body: string; readonly refs: readonly string[] }
export interface DoorMatch { readonly door: DoorPolicy; readonly intent: DoorIntent; readonly arg: string | null }

/** Pure: the first intent whose ref the mail carries (exact, or prefix for `…:` refs with a non-empty rest). */
export function matchDoor(doors: readonly DoorPolicy[], m: Pick<DoorMail, 'refs'>): DoorMatch | null {
  for (const door of doors) for (const intent of door.intents) for (const r of m.refs) {
    if (!intent.ref.endsWith(':') && r === intent.ref) return { door, intent, arg: null };
    if (intent.ref.endsWith(':') && r.startsWith(intent.ref) && r.length > intent.ref.length) return { door, intent, arg: r.slice(intent.ref.length) };
  }
  return null;
}

/** GUARDIAN-ACT-BODY — Pure: a ref in a door's namespace that no intent takes (the first such) ⊕ the reply naming the levers there are.
 *  null = the mail carries no such ref (the voice answers as before). Never a keyword read of the body. */
export function unmappedRef(doors: readonly DoorPolicy[], m: Pick<DoorMail, 'refs'>): { readonly door: DoorPolicy; readonly ref: string; readonly reply: string } | null {
  if (matchDoor(doors, m)) return null;
  for (const door of doors) {
    if (!door.namespace) continue;
    const ref = m.refs.find(r => r.startsWith(door.namespace!));
    if (!ref) continue;
    const have = door.intents.map(i => `${i.ref}${i.arg ? `<${i.arg}>` : ''}`).join(' · ');
    return { door, ref, reply: `[${door.owner} · ${door.id} 문] 행동 문 없음 — ref «${ref}» 에 붙은 지렛대가 없다 · 집행 0 · 있는 지렛대: ${have} · 새 지렛대는 coordinator-authority.yaml organs.${door.owner.toLowerCase()} ⊕ 이 문 YAML 에 계약으로 추가` };
  }
  return null;
}

/** The argument must be a plain token (a host, an id, a count) — it lands in an argv slot. */
const ARG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
/** Shell metacharacters never reach a positional slot (the profile refuses them anyway — strip, so a request still runs). */
const plain = (s: string): string => s.replace(/[\n\r]+/gu, ' ').replace(/[;&|`$<>\\]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 300);

/** A count argument: 1–3 digits (res:gate:200 reads, the max_units check refuses it; 64 digits never reach a number). */
const COUNT_RE = /^[1-9]\d{0,2}$/u;

/** Pure: the machines a matched mail asks for (count ÷ per, rounded up · 1 when the intent takes no count) · null = bad argument. */
export function unitsOf(match: DoorMatch): number | null {
  const arg = match.arg;
  if (match.intent.arg && (!arg || !ARG_RE.test(arg))) return null;
  if (match.intent.per > 1) return arg && COUNT_RE.test(arg) ? Math.max(1, Math.ceil(Number(arg) / match.intent.per)) : null;
  return 1;
}

/** Pure: one step's argv with its slots filled · null = a slot that cannot be filled (bad argument). `extra` = run-time slots (room_usd). */
export function fillStep(step: DoorStep, m: DoorMail, match: DoorMatch, extra: Readonly<Record<string, string>> = {}): string[] | null {
  const units = unitsOf(match);
  if (units === null) return null;
  const vars: Record<string, string> = { from: m.from.toUpperCase(), id: String(m.id), arg: match.arg ?? '', units: String(units),
    reason: plain(`msg:${m.id} ${m.from}: ${m.body}`), line: plain(m.body), room_usd: '0', ...extra };
  return step.argv.map(a => a.replace(/\{([a-z_]+)\}/gu, (_x, k: string) => vars[k] ?? ''));
}

export interface StepRun { readonly status: 'done' | 'denied' | 'refused'; readonly rc: number | null; readonly out: string; readonly line: string }
export interface DoorPorts {
  /** One argv through the agent's rights (profile check · ledger) — `out` = the masked full output. */
  run(argv: readonly string[]): Promise<StepRun>;
  /** One card (decision) to `to` · returns the message id or null. */
  card(to: string, body: string): number | null;
}
export interface DoorAnswer { readonly reply: string; readonly refs: readonly string[]; readonly executed: number; readonly carded: number | null; readonly ok: boolean }

const tailLines = (s: string, n: number): string => s.trim().split('\n').filter(l => l.trim()).slice(-n).join('\n');

/** Run the matched intent: budget gate → steps in order (stop at the first that is not done) → one reply. Never throws. */
export async function runDoor(match: DoorMatch, m: DoorMail, ports: DoorPorts): Promise<DoorAnswer> {
  const head = `[${match.door.owner} · ${match.door.id} 문 · ${match.intent.id}]`;
  const lines: string[] = []; const refs: string[] = [`msg:${m.id}`, `door:${match.door.id}:${match.intent.id}`];
  const units = unitsOf(match);
  if (units === null || match.intent.run.some(s => !fillStep(s, m, match))) {
    return { reply: `${head} 인자 «${match.arg ?? ''}» 를 못 읽었다 — ref ${match.intent.ref}${match.intent.arg ? `<${match.intent.arg}>` : ''} 꼴로 다시 · 집행 0`, refs, executed: 0, carded: null, ok: false };
  }
  const extra: Record<string, string> = {};
  const card = (what: string): DoorAnswer => {
    const to = match.door.budget?.overTo ?? match.door.owner;
    const id = ports.card(to, `[${match.door.owner} → ${to} · 결정] 자원 요구 msg:${m.id}(${m.from} · ${match.intent.id}${match.arg ? ` ${match.arg}` : ''}) — ${what} · 집행 안 함 · 승인하면 ${match.door.owner} 에 같은 ref 로 다시(또는 직접 eln res lease request --budget)`);
    return { reply: `${head} 집행 0 — ${what} · ${to} 결정 카드${id ? ` msg:${id}` : ''}`, refs: [...refs, ...(id ? [`msg:${id}`] : [])], executed: 0, carded: id, ok: false };
  };
  if (match.intent.budget && match.door.budget) {
    const b = match.door.budget;
    if (match.intent.maxUnits !== null && units > match.intent.maxUnits) return card(`${units}대 요청 > 한 우편 상한 ${match.intent.maxUnits}대`);
    let spend: number | null = null; let cap: number | null = null; let fx: number | null = null; let why = '';
    try {
      const r = await ports.run(b.spend);
      if (r.status === 'done') {
        const j = JSON.parse(r.out.trim().split('\n').filter(l => l.trim().startsWith('{')).pop() ?? '{}') as Record<string, unknown>;
        const num = (k: string): number | null => (typeof j[k] === 'number' && Number.isFinite(j[k] as number) ? j[k] as number : null);
        spend = num(b.field); cap = num(b.capField); fx = num(b.fxField);
      } else why = r.line;
    } catch (e) { why = e instanceof Error ? e.message : String(e); }
    if (spend === null || cap === null || fx === null || !(fx > 0)) return card(`이번 달 지출을 못 쟀다(${why.slice(0, 120) || '숫자 없음'})`);
    const worstKrw = Math.round(units * b.unitUsdPerH * (match.intent.ttlH ?? 0) * fx);
    if (spend + worstKrw >= cap) return card(`이번 달 추정 ₩${spend.toLocaleString('en-US')} + 이 요청 최악 ₩${worstKrw.toLocaleString('en-US')} ≥ 상한 ₩${cap.toLocaleString('en-US')}`);
    extra.room_usd = String(Math.max(0, Math.floor((cap - spend) / fx)));
    lines.push(`예산 ₩${spend.toLocaleString('en-US')} + 최악 ₩${worstKrw.toLocaleString('en-US')} < ₩${cap.toLocaleString('en-US')} · 플래너 상한 $${extra.room_usd}`);
  }
  const steps = match.intent.run.map(s => ({ s, argv: fillStep(s, m, match, extra) }));
  let executed = 0; let ok = true;
  for (const { s, argv } of steps) {
    let r: StepRun;
    try { r = await ports.run(argv!); } catch (e) { r = { status: 'refused', rc: null, out: '', line: e instanceof Error ? e.message : String(e) }; }
    executed += 1;
    if (r.status !== 'done') {
      // the planner's own budget refusal (needs-ceo · rc 3) on a money intent → the same OP card (nothing was leased)
      if (match.intent.budget && r.rc === 3) return { ...card(`플래너가 남은 여유 $${extra.room_usd ?? '?'} 안에서 못 고름(needs-ceo) — ${r.line.slice(0, 160)}`), executed };
      ok = false; lines.push(`✗ ${s.label}: ${r.line.slice(0, 240)}`); break;
    }
    const body = tailLines(r.out, match.intent.id === 'status' ? 12 : 3);
    lines.push(`■ ${s.label}${body ? `\n${body}` : ' — (출력 없음)'}`);
  }
  return { reply: `${head} ${ok ? '완료' : '멈춤'} · 단계 ${executed}/${steps.length}\n${lines.join('\n')}`, refs, executed, carded: null, ok };
}
