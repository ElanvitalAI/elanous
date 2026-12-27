// kit/block-heal — RUN-DOCTOR-BLOCKS-SELF-HEAL (0.4.5 P0 · owner TC · 대표 12-05 08:09). Policy: graphs/policies/block-heal.yaml.
//
// S: open cell blocks had a clock (fed-state/block-clock), so a block was noticed, climbed and released, but nobody acted on
//    what it waited for. On 12-05, 64 blocks sat on JUDGE-BUTLER and the ENOSPC blocks sat on GUARDIAN/UX, unanswered.
// C: most blocks already have a healer. Full disk → the macrophage pass (hand-wt-age). Judge wait → JUDGE-BUTLER. Author
//    handover → the cell's owner. A party nobody answers → the liaison owner. Money / security / irreversible → one human decision.
// Q: which block gets which healer, run only once, and what happens when the healer stays silent?
// A: this kit. The pure plan is below (classify → act once → escalate one step → top). The live ports are in ./live.ts.
//    The run doctor calls it every tick (src/loop-agent/bodies/run-doctor.ts · its `blockHeal` lane).
// 세 얼굴:
//   관측 = block-heal.jsonl (one row per action) ⊕ the run doctor's fact line «막힌 칸 자가 치유 …».
//   판단 근거 = the class that matched (its regex and the block's own words) ⊕ minutes since the last action.
//   수복과 인계 = the healer's mail / the re-pointed block → the ladder parent → escalate.top.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type HealAction = 'disk' | 'nudge' | 'assign-owner' | 'repoint' | 'decision';
export interface HealClass { readonly cls: string; readonly match: RegExp | null; readonly missingParty: boolean; readonly action: HealAction; readonly to: string | null }
export interface BlockHealPolicy {
  readonly sender: string;
  readonly minAgeMin: number;
  readonly maxPerTick: number;
  readonly escalate: { readonly afterMin: number; readonly top: string };
  readonly decision: { readonly to: string };
  readonly classes: readonly HealClass[];
}

const ACTIONS: readonly HealAction[] = ['disk', 'nudge', 'assign-owner', 'repoint', 'decision'];
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
function need<T>(ok: boolean, v: T, what: string): T { if (!ok) throw new Error(`block-heal policy: ${what}`); return v; }
const pos = (v: unknown, at: string): number => need(typeof v === 'number' && Number.isFinite(v) && v > 0, v as number, `${at} must be a positive number`);
const word = (v: unknown, at: string): string => need(typeof v === 'string' && v.trim().length > 0, String(v).trim(), `${at} must be text`);
function rx(v: unknown, at: string): RegExp {
  const s = word(v, at);
  const ci = s.startsWith('(?i)');
  try { return new RegExp(ci ? s.slice(4) : s, ci ? 'iu' : 'u'); } catch (e) { throw new Error(`block-heal policy: ${at}: ${(e as Error).message}`); }
}

/** Fail-closed parse: a bad file throws (the lane reports «unknown», it never runs on guesses). */
export function parseBlockHealPolicy(doc: unknown): BlockHealPolicy {
  const d = need(isRec(doc), doc as Rec, 'root must be a mapping');
  need(d.schema === 1, 0, 'schema must be 1');
  const e = need(isRec(d.escalate), d.escalate as Rec, 'escalate must be a mapping');
  const dc = need(isRec(d.decision), d.decision as Rec, 'decision must be a mapping');
  const classes = need(Array.isArray(d.classes) && d.classes.length > 0, d.classes as unknown[], 'classes must be a non-empty list').map((x, i): HealClass => {
    const at = `classes[${i}]`;
    const c = need(isRec(x), x as Rec, `${at} must be a mapping`);
    const action = need(ACTIONS.includes(c.action as HealAction), c.action as HealAction, `${at}.action must be one of ${ACTIONS.join('|')}`);
    const missingParty = c.missing_party === true;
    need(missingParty || c.match !== undefined, 0, `${at} needs match or missing_party`);
    const to = c.to === undefined ? null : word(c.to, `${at}.to`).toUpperCase();
    need(!((action === 'disk' || action === 'nudge') && !to), 0, `${at}.to is required for ${action}`);
    return { cls: word(c.class, `${at}.class`), match: c.match === undefined ? null : rx(c.match, `${at}.match`), missingParty, action, to };
  });
  return {
    sender: word(d.sender, 'sender').toUpperCase(), minAgeMin: pos(d.min_age_min, 'min_age_min'), maxPerTick: pos(d.max_per_tick, 'max_per_tick'),
    escalate: { afterMin: pos(e.after_min, 'escalate.after_min'), top: word(e.top, 'escalate.top').toUpperCase() },
    decision: { to: word(dc.to, 'decision.to').toUpperCase() },
    classes,
  };
}
export const BLOCK_HEAL_POLICY_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'block-heal.yaml');
export const loadBlockHealPolicy = (path = BLOCK_HEAL_POLICY_PATH): BlockHealPolicy => parseBlockHealPolicy(parseYaml(readFileSync(path, 'utf8')));

/** One open block as the lane sees it (cell-blocks.jsonl row). */
export interface HealBlock {
  readonly version: string; readonly cell: string; readonly by: string; readonly on: string; readonly at: string;
  readonly kind?: string; readonly about?: string; readonly cause?: string; readonly reason?: string; readonly decisionOwner?: string;
}
/** One ledger row (block-heal.jsonl): what was done for a block, and to whom. */
export interface HealRow { readonly key: string; readonly at: string; readonly cls: string; readonly action: HealAction | 'escalate'; readonly to: string; readonly step: number; readonly ok: boolean; readonly cell: string; readonly version: string }
export interface HealStep { readonly key: string; readonly block: HealBlock; readonly cls: string; readonly action: HealAction | 'escalate'; readonly to: string; readonly step: number; readonly why: string }
export interface HealPorts {
  /** the party that answers instead of a seat nobody answers (liaison map · address book) · null = the seat answers / unknown */
  missingOwner(seat: string): { readonly to: string | null; readonly why: string } | null;
  /** the federation ladder's parent (hand → coordinator → HQ → CEO) */
  parentOf(seat: string): string;
}

export const healKey = (b: Pick<HealBlock, 'version' | 'cell' | 'at'>): string => `${b.version}:${b.cell}:${b.at}`;
export const healText = (b: HealBlock): string => `on=${b.on} kind=${b.kind ?? ''} about=${b.about ?? ''} cause=${b.cause ?? ''} | ${b.reason ?? ''}`;
const known = (s: string | undefined): s is string => !!s && s.trim() !== '' && s.trim().toLowerCase() !== 'unknown';

/** Pure: the first class a block matches · null = no healer here (the block clock alone keeps it). */
export function classifyBlock(b: HealBlock, p: BlockHealPolicy, ports: Pick<HealPorts, 'missingOwner'>): { cls: HealClass; missing: { to: string | null; why: string } | null } | null {
  const text = healText(b);
  for (const c of p.classes) {
    if (c.match && c.match.test(text)) return { cls: c, missing: null };
    if (!c.match && c.missingParty) { const m = ports.missingOwner(b.on); if (m) return { cls: c, missing: m }; }
  }
  return null;
}

/** Pure: this tick's steps. A new block (≥ min_age_min) gets its class's action once. A block still open escalate.after_min after
 *  its last row climbs one step (the ladder parent of whoever got it), then to escalate.top, and then nothing more. Decision
 *  blocks never climb (their card already went to the top door). The steps are capped at max_per_tick, oldest block first. */
export function planBlockHeal(blocks: readonly HealBlock[], rows: readonly HealRow[], now: Date, p: BlockHealPolicy, ports: HealPorts): HealStep[] {
  const last = new Map<string, HealRow>();
  for (const r of rows) last.set(r.key, r);
  const ageMin = (iso: string): number => (now.getTime() - Date.parse(iso)) / 60_000;
  const out: HealStep[] = [];
  for (const b of [...blocks].sort((x, y) => x.at.localeCompare(y.at))) {
    if (!(ageMin(b.at) >= p.minAgeMin)) continue;
    const key = healKey(b);
    const prev = last.get(key);
    if (!prev) {
      const c = classifyBlock(b, p, ports);
      if (!c) continue;
      const by = b.by.toUpperCase();
      const to = c.cls.action === 'decision' ? p.decision.to
        : c.cls.action === 'assign-owner' ? (known(b.decisionOwner) ? b.decisionOwner.toUpperCase() : ports.parentOf(by).toUpperCase())
        : c.cls.action === 'repoint' ? (c.missing?.to ?? ports.parentOf(by)).toUpperCase()
        : c.cls.to!;
      const why = c.missing ? c.missing.why : `${c.cls.cls}: ${healText(b).slice(0, 160)}`;
      out.push({ key, block: b, cls: c.cls.cls, action: c.cls.action, to, step: 0, why });
    } else if (prev.action !== 'decision' && ageMin(prev.at) >= p.escalate.afterMin && prev.to !== p.escalate.top && prev.step < 2) {
      const parent = ports.parentOf(prev.to).toUpperCase();
      // one step up — the parent of whoever got it, unless that is themselves or above the federation (CEO): then the top door
      const to = prev.step === 0 && parent !== prev.to && parent !== 'CEO' ? parent : p.escalate.top;
      out.push({ key, block: b, cls: prev.cls, action: 'escalate', to, step: prev.step + 1, why: `${prev.to} did not clear it in ${Math.round(ageMin(prev.at))}m` });
    }
  }
  // the cap: a decision bundle is one card whatever its size
  const capped: HealStep[] = []; let n = 0; let decisionCounted = false;
  for (const s of out) {
    const cost = s.action === 'decision' ? (decisionCounted ? 0 : 1) : 1;
    if (n + cost > p.maxPerTick) continue;
    if (s.action === 'decision') decisionCounted = true;
    n += cost; capped.push(s);
  }
  return capped;
}

/** Pure: the mail body for a step (the decision bundle is written by decisionCard). */
export function stepBody(s: HealStep, p: BlockHealPolicy): string {
  const b = s.block; const head = `[${p.sender} · 막힌 칸 자가 치유 · ${s.cls}] ${b.cell} (${b.version}) — ${b.by} 가 ${b.on} 를 기다림 ${b.at.slice(0, 16)}Z`;
  const reason = b.reason ? `\n막힌 이유: ${b.reason.slice(0, 240)}` : '';
  switch (s.action) {
    case 'disk': return `${head}${reason}\n할 일: ${b.by} 의 호스트에서 hand-wt-age 정리(eln hand workspace gc --worktrees (삭제는 --apply --allowed-by <허용 근거>)) — 끝나면 eln work resume ${b.cell}`;
    case 'nudge': return `${head}${reason}\n할 일: 이 칸의 판정(영수·head 대조)을 이번 틱에 — 판정이 막혔으면 이유를 한 줄로 ${b.by} 에게`;
    case 'assign-owner': return `${head}${reason}\n할 일: 이 칸의 주인으로 다음 작성자를 지정하거나 직접 이어받는다(인계)`;
    case 'repoint': return `${head}${reason}\n${b.on} 는 답하지 않는다(${s.why.slice(0, 160)}) — 이 막힘을 ${s.to} 로 옮겼다. 답 또는 해제를 부탁한다`;
    case 'escalate': return `${head}${reason}\n한 단계 위로: ${s.why} — 답·해제·재배정 중 하나를 부탁한다`;
    case 'decision': return head;
  }
}
/** Pure: ONE card for every decision block found this tick. */
export function decisionCard(steps: readonly HealStep[], p: BlockHealPolicy): { key: string; body: string } | null {
  const ds = steps.filter(s => s.action === 'decision');
  if (!ds.length) return null;
  const lines = ds.map((s, i) => `${i + 1}. ${s.block.cell} (${s.block.version}) · ${s.block.by}→${s.block.on} · ${(s.block.reason ?? s.block.about ?? '').slice(0, 160)}`);
  return { key: `block-heal:decision:${ds.map(s => s.key).sort().join('|')}`, body: `[${p.sender} · 결정 묶음 ${ds.length}건 · 돈·보안·되돌릴 수 없음] 사람 결정이 필요한 막힌 칸\n${lines.join('\n')}\n각 줄에 «승인/거절/보류» 한 단어로 답하면 해당 칸이 풀린다` };
}

/** The side doors one tick uses (live.ts wires the msg store, cell-blocks.jsonl and the ledger · sims inject them). */
export interface HealIo {
  /** one mail, deduped by key · true = posted (or already there) */
  post(key: string, to: string, kind: 'notice' | 'decision', body: string, cell: string): boolean;
  /** rewrite the open block's awaited seat (a new block row · same `at`, so the block clock keeps its age) */
  repoint(block: HealBlock, to: string, why: string): boolean;
  record(row: HealRow): void;
}
/** One tick: plan → act → ledger rows. Every step is recorded (ok or not), so a failed action is not retried every tick. */
export function runBlockHeal(blocks: readonly HealBlock[], rows: readonly HealRow[], now: Date, p: BlockHealPolicy, ports: HealPorts, io: HealIo): { steps: HealStep[]; results: { key: string; ok: boolean }[]; line: string } {
  const steps = planBlockHeal(blocks, rows, now, p, ports);
  const at = now.toISOString();
  const results: { key: string; ok: boolean }[] = [];
  const card = decisionCard(steps, p);
  const first = steps.find(s => s.action === 'decision');
  const cardOk = card && first ? io.post(card.key, p.decision.to, 'decision', card.body, first.block.cell) : true;
  for (const s of steps) {
    let ok: boolean;
    if (s.action === 'decision') ok = cardOk;
    else if (s.action === 'repoint') ok = io.repoint(s.block, s.to, s.why) && io.post(`block-heal:${s.key}:${s.step}`, s.to, 'notice', stepBody(s, p), s.block.cell);
    else ok = io.post(`block-heal:${s.key}:${s.step}`, s.to, 'notice', stepBody(s, p), s.block.cell);
    io.record({ key: s.key, at, cls: s.cls, action: s.action, to: s.to, step: s.step, ok, cell: s.block.cell, version: s.block.version });
    results.push({ key: s.key, ok });
  }
  return { steps, results, line: healLine(steps, results, blocks.length) };
}

/** Pure: the run doctor's fact line for this tick. */
export function healLine(steps: readonly HealStep[], results: readonly { ok: boolean }[], open: number): string {
  if (!steps.length) return `막힌 칸 자가 치유: 열린 막힘 ${open} · 새 행동 0`;
  const by = new Map<string, number>();
  for (const s of steps) by.set(s.action === 'escalate' ? 'escalate' : s.cls, (by.get(s.action === 'escalate' ? 'escalate' : s.cls) ?? 0) + 1);
  const failed = results.filter(r => !r.ok).length;
  return `막힌 칸 자가 치유: 열린 막힘 ${open} · 행동 ${steps.length} (${[...by].map(([k, v]) => `${k} ${v}`).join(' · ')})${failed ? ` · 실패 ${failed}` : ''}`;
}
