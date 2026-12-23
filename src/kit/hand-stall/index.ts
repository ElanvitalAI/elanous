// kit/hand-stall — RUN-DOCTOR-HAND-STALL-OWNER (0.4.3 P0 · 대표 12-01 17:xx «손이 멈춰 있는 것은 누가 확인? 런닥터 · 의무 추가»).
//
// S: 12-01 20:00 — 15 hands read WORKING on the status board; 8 were really working, the rest sat on an approval window, a
//    pregate, a landing, or a DSP decision. The board said «✋ 막힌 손 2».
// C: the signals are already structured — the pane status code (els ls · WAITING_APPROVAL / BLOCKED + reason), the open ✋
//    (its receiver = the decision owner), the open work block (cell · awaited seat · kind), the seat TUI's
//    «[승인 요청 · <SEAT>]» request mail (OP's receipt is the approval door) and the pane's last output time.
// Q: one verdict per hand — what it waits on, on whom, for how long — and the ladder that frees it.
// A: {@link classifyHand} (9 kinds · structured signals first · screen fragments last, literal, from the policy) ·
//    {@link handStallSummary} (one summary line ⊕ one board line per non-working hand) · {@link approvalVerdict} (safe
//    auto-approval: the TUI's own relaxHold re-judged with temp variables resolved · deny literals) · {@link stallStep} (the
//    ladder: safe-approve → retarget → deadline card to the owner → escalate to a person). Pure — no I/O, no LLM.
// 세 얼굴: 관측 = run-doctor facts ⊕ subjects `stall:<seat>` / 판단 근거 = graphs/policies/hand-stall.yaml + these functions /
//          수복과 인계 = run-doctor actions (OP receipt · els do · post) each one ledger row.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { relaxHold } from '../../shell-primitive/relax-hold.js';
import { parseLedgerBoundPolicy, resolveLedgerWait, type HandLedgerFacts, type LedgerBoundPolicy, type ResolvedLedgerWait } from './wait-ledger.js';
export type { HandLedgerFacts, LedgerBoundPolicy, LedgerCellWhoFact, LedgerReceiptFact, LedgerReplyFact, ResolvedLedgerWait, ResolvedLedgerWaitKind } from './wait-ledger.js';
export { extractAwaitedCell, extractAwaitedPr, parseLedgerBoundPolicy, resolveLedgerWait, retargetTextFor } from './wait-ledger.js';

import { ZOMBIE_ACTIONS, type ZombieAction } from '../stall-elan/zombie.js';

export const HAND_STALL_KINDS = ['working', 'zombie-working', 'approval', 'pregate', 'landing', 'judge', 'decision', 'dependency', 'silent', 'idle'] as const;
export type HandStallKind = typeof HAND_STALL_KINDS[number];
const isKind = (v: unknown): v is HandStallKind => (HAND_STALL_KINDS as readonly string[]).includes(String(v));

export interface LadderStep { readonly safe_approve?: boolean; readonly retarget_min?: number; readonly card_min?: number; readonly deadline_min?: number; readonly owner?: string }
export interface ScreenHint { readonly kind: HandStallKind; readonly all: readonly string[]; readonly owner?: string }
export interface HandStallPolicy {
  readonly labels: Readonly<Record<HandStallKind, string>>;
  readonly silentMin: number;
  readonly reasonKinds: ReadonlyMap<string, HandStallKind>;
  readonly blockKinds: ReadonlyMap<string, HandStallKind>;
  readonly ownerKinds: readonly { readonly prefix: string; readonly kind: HandStallKind }[];
  readonly ownerDefault: HandStallKind;
  readonly hintTailLines: number;
  readonly hints: readonly ScreenHint[];
  readonly ladder: Readonly<Partial<Record<HandStallKind, LadderStep>>>;
  readonly zombie: { readonly rungs: readonly ZombieAction[]; readonly unackedMin: number; readonly releaseMin: number; readonly owner: string; readonly probeText: string };
  readonly retargetText: string;
  readonly escalateTo: string;
  readonly ledgerBound: LedgerBoundPolicy;
  readonly safe: { readonly allowReasons: readonly string[]; readonly denyLiterals: readonly string[]; readonly tempPrefixes: readonly string[]; readonly lookbackMin: number };
}

export const HAND_STALL_POLICY_FILE = join(import.meta.dir, '../../../graphs/policies/hand-stall.yaml');

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Parse the policy text — a missing number or an unknown kind is a loud error (the policy is the only source). */
export function parseHandStallPolicy(text: string): HandStallPolicy {
  const o = obj(parseYaml(text));
  const num = (v: unknown, k: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`hand-stall.yaml: ${k} must be a number ≥ 0`); return v; };
  const kind = (v: unknown, k: string): HandStallKind => { if (!isKind(v)) throw new Error(`hand-stall.yaml: ${k} is not a kind (${String(v)})`); return v; };
  const labelsRaw = obj(o.kinds);
  const labels = Object.fromEntries(HAND_STALL_KINDS.map(k => { const l = labelsRaw[k]; if (typeof l !== 'string') throw new Error(`hand-stall.yaml: kinds.${k} label missing`); return [k, l]; })) as Record<HandStallKind, string>;
  const mapOf = (v: unknown, k: string): Map<string, HandStallKind> => new Map(Object.entries(obj(v)).map(([key, val]) => [key, kind(val, `${k}.${key}`)]));
  const hintsRaw = obj(o.screen_hints);
  const hints = (Array.isArray(hintsRaw.rules) ? hintsRaw.rules : []).map((r, i) => {
    const h = obj(r); const all = strs(h.all);
    if (!all.length) throw new Error(`hand-stall.yaml: screen_hints.rules[${i}].all must list fragments`);
    return { kind: kind(h.kind, `screen_hints.rules[${i}].kind`), all, ...(typeof h.owner === 'string' ? { owner: h.owner } : {}) };
  });
  const ladderRaw = obj(o.ladder);
  const ladder: Partial<Record<HandStallKind, LadderStep>> = {};
  for (const [k, v] of Object.entries(ladderRaw)) {
    const s = obj(v); const step: Record<string, unknown> = {};
    for (const f of ['retarget_min', 'card_min', 'deadline_min'] as const) if (s[f] !== undefined) step[f] = num(s[f], `ladder.${k}.${f}`);
    if (s.safe_approve === true) step.safe_approve = true;
    if (typeof s.owner === 'string') step.owner = s.owner;
    ladder[kind(k, `ladder.${k}`)] = step as LadderStep;
  }
  const zombie = obj(ladderRaw['zombie-working']);
  const rungs = strs(zombie.rungs);
  if (rungs.join() !== ZOMBIE_ACTIONS.join() || typeof zombie.owner !== 'string' || typeof zombie.probe_text !== 'string')
    throw new Error('hand-stall.yaml: invalid zombie-working ladder');
  const safe = obj(o.safe_approval);
  if (typeof o.retarget_text !== 'string' || !o.retarget_text.trim()) throw new Error('hand-stall.yaml: retarget_text missing');
  if (typeof o.escalate_to !== 'string' || !o.escalate_to.trim()) throw new Error('hand-stall.yaml: escalate_to missing');
  return {
    labels, silentMin: num(o.silent_min, 'silent_min'),
    reasonKinds: mapOf(o.reason_kinds, 'reason_kinds'), blockKinds: mapOf(o.block_kinds, 'block_kinds'),
    ownerKinds: (Array.isArray(o.owner_kinds) ? o.owner_kinds : []).map((r, i) => { const x = obj(r); if (typeof x.prefix !== 'string' || !x.prefix) throw new Error(`hand-stall.yaml: owner_kinds[${i}].prefix missing`); return { prefix: x.prefix.toUpperCase(), kind: kind(x.kind, `owner_kinds[${i}].kind`) }; }),
    ownerDefault: kind(o.owner_default, 'owner_default'),
    hintTailLines: num(hintsRaw.tail_lines, 'screen_hints.tail_lines'), hints, ladder,
    zombie: { rungs: ZOMBIE_ACTIONS, unackedMin: num(zombie.unacked_min, 'zombie-working.unacked_min'),
      releaseMin: num(zombie.release_min, 'zombie-working.release_min'), owner: zombie.owner, probeText: zombie.probe_text },
    retargetText: o.retarget_text, escalateTo: o.escalate_to, ledgerBound: parseLedgerBoundPolicy(o.ledger_bound),
    safe: { allowReasons: strs(safe.allow_reasons), denyLiterals: strs(safe.deny_literals), tempPrefixes: strs(safe.temp_prefixes), lookbackMin: num(safe.lookback_min, 'safe_approval.lookback_min') },
  };
}
export function readHandStallPolicy(file: string = HAND_STALL_POLICY_FILE): HandStallPolicy { return parseHandStallPolicy(readFileSync(file, 'utf8')); }

// ── one hand ──────────────────────────────────────────────────────────

/** A pending seat-TUI approval request (the «[승인 요청 · <SEAT>]» request mail to OP, no OP decision receipt yet). */
export interface ApprovalRequest { readonly mailId: number; readonly seat: string; readonly command: string; readonly reason: string; readonly atMs: number }

/** Everything known about one hand pane (live: kit/hand-stall/live · sim: fixtures). */
export interface HandView {
  readonly claims?: readonly { cell: string; priority: string }[];
  readonly platform?: string;
  readonly frozen?: boolean; readonly progress?: number; readonly heartbeat?: number; readonly local?: boolean;
  readonly duplicateTabs?: number;
  readonly seat: string;
  readonly address: string;
  readonly host?: string;
  /** Pane status code (els ls `status`): state · reason · detail · since (epoch ms). */
  readonly status?: { readonly state: string; readonly reason?: string; readonly detail?: string; readonly since?: number };
  /** The listing's activity word (working · idle · blocked · exited · unknown). */
  readonly activity?: string;
  readonly lastOutputAtMs?: number;
  readonly personKeyAt?: number;
  readonly viewerCount?: number;
  readonly zombieSince?: number;
  readonly quarantined?: boolean;
  readonly poolZombie?: boolean;
  /** The screen (plain) — undefined = not read. Only the policy's literal fragments are looked for, in its last lines. */
  readonly screen?: string;
  /** The newest open ✋ this hand raised: its receiver (current rung) is the decision owner. */
  readonly hand?: { readonly id: number; readonly owner: string; readonly sinceMs: number; readonly reason?: string; readonly refs?: readonly string[] };
  /** The newest open work block this hand holds. */
  readonly block?: { readonly cell: string; readonly on: string; readonly kind?: string; readonly sinceMs: number; readonly refs?: readonly string[]; readonly dependsOn?: string };
  /** Live HQ ledger facts bound to this hand's wait (HAND-WAIT-LEDGER-BOUND). */
  readonly ledger?: HandLedgerFacts;
  /** The newest pending approval request of this seat. */
  readonly approval?: ApprovalRequest;
  /** Ready work for this hand: true · false · undefined = not known. */
  readonly hasWork?: boolean;
  /** Hand TUI process pid, session, ps etime, and last seat-control-relaunch timestamp (ms). */
  readonly pid?: number;
  readonly sessionId?: string;
  readonly etime?: string;
  readonly etimeMs?: number;
  readonly relaunchAtMs?: number;
  /** Turn-held signal when a pending stop/migrate boundary is blocked by a queue or internal wake. */
  readonly turnHeldSource?: string;
  readonly turnHeldSinceMs?: number;
}

export interface HandStall {
  readonly seat: string;
  readonly address: string;
  readonly host: string;
  readonly kind: HandStallKind;
  /** Who it waits on (decision owner) — undefined for working / idle / silent without an owner. */
  readonly owner?: string;
  /** Epoch ms the hand entered this kind (best known) · minutes since. */
  readonly sinceMs: number;
  readonly minutes: number;
  /** Which signal decided: status · approval-request · hand · block · reason · screen · clock. */
  readonly source: 'status' | 'approval-request' | 'hand' | 'block' | 'reason' | 'screen' | 'clock';
  readonly why: string;
  readonly hasWork?: boolean;
  readonly approval?: ApprovalRequest;
  /** Ledger proof that the current wait has already resolved. */
  readonly resolvedWait?: ResolvedLedgerWait;
  /** HQ-board WIP held by this hand; overrides remote local NO_WORK. */
  readonly heldCells?: readonly string[];
}

const up = (s: string | undefined): string => (s ?? '').trim().toUpperCase();
const minutesSince = (now: number, at: number): number => Math.max(0, Math.floor((now - at) / 60_000));

export function ownerKind(owner: string, policy: HandStallPolicy): HandStallKind {
  const o = up(owner);
  return policy.ownerKinds.find(r => o.startsWith(r.prefix))?.kind ?? policy.ownerDefault;
}

function screenHint(screen: string | undefined, policy: HandStallPolicy): ScreenHint | undefined {
  if (!screen) return undefined;
  const tail = screen.split('\n').filter(l => l.trim().length > 0).slice(-policy.hintTailLines).join('\n');
  return policy.hints.find(h => h.all.every(f => tail.includes(f)));
}

/** The verdict for one hand (null = exited / not a hand pane). Order: approval → (unless working with fresh output) ✋ →
 *  work block → status reason → screen fragments → output clock → idle. */
export function classifyHand(v: HandView, nowMs: number, policy: HandStallPolicy): HandStall | null {
  const state = up(v.status?.state);
  const activity = (v.activity ?? '').toLowerCase();
  if (state === 'EXITED' || activity === 'exited') return null;
  const base = { seat: v.seat, address: v.address, host: v.host ?? '' };
  const make = (kind: HandStallKind, sinceMs: number, source: HandStall['source'], why: string, owner?: string, extra: Partial<HandStall> = {}): HandStall => {
    const resolvedWait = resolveLedgerWait({ kind, sinceMs, seat: v.seat }, v.ledger, policy.ledgerBound);
    return ({ ...base, kind, sinceMs, minutes: minutesSince(nowMs, sinceMs), source, why: why.slice(0, 160), ...(owner ? { owner } : {}), ...extra, ...(resolvedWait ? { resolvedWait } : {}), ...(v.ledger?.heldCells?.length ? { heldCells: v.ledger.heldCells, ...(kind === 'idle' ? { hasWork: true } : {}) } : {}) });
  };
  const statusSince = v.status?.since ?? nowMs;
  // ① the approval window — the status code says so, or the seat has a pending request and is not reported working
  if (state === 'WAITING_APPROVAL') return make('approval', v.approval?.atMs ?? statusSince, 'status', `${state}${v.status?.reason ? ` ${v.status.reason}` : ''}`, policy.ladder.approval?.owner ?? 'OP', v.approval ? { approval: v.approval } : {});
  if (v.approval && state !== 'WORKING' && activity !== 'working') return make('approval', v.approval.atMs, 'approval-request', `승인 요청 #${v.approval.mailId} · ${v.approval.reason}`, policy.ladder.approval?.owner ?? 'OP', { approval: v.approval });
  const outAgeMin = v.lastOutputAtMs !== undefined ? minutesSince(nowMs, v.lastOutputAtMs) : null;
  const working = state === 'WORKING' || state === 'STALLED' || activity === 'working';
  const fresh = working && state !== 'STALLED' && (outAgeMin === null || outAgeMin < policy.silentMin);
  // ② a hand that parked its cell and is not producing output waits on someone (structured first)
  if (!fresh) {
    if (v.hand) return make(ownerKind(v.hand.owner, policy), v.hand.sinceMs, 'hand', `✋ #${v.hand.id}${v.hand.reason ? ` ${v.hand.reason}` : ''}`, up(v.hand.owner));
    if (v.block) {
      const k = (v.block.kind ? policy.blockKinds.get(v.block.kind.toLowerCase()) : undefined) ?? ownerKind(v.block.on, policy);
      return make(k, v.block.sinceMs, 'block', `block ${v.block.cell}${v.block.kind ? ` (${v.block.kind})` : ''}`, up(v.block.on));
    }
    if ((state === 'BLOCKED' || state === 'WAITING_REPLY') && v.status?.reason) {
      const k = policy.reasonKinds.get(v.status.reason);
      if (k && k !== 'idle') return make(k, statusSince, 'reason', `${state} ${v.status.reason}${v.status.detail ? ` ${v.status.detail}` : ''}`);
      if (k === 'idle') return make('idle', statusSince, 'reason', `${state} ${v.status.reason}`, undefined, { hasWork: false });
    }
  }
  // ③ the screen, last: literal fragments from the policy (a turn can look busy while it only waits on a pregate process)
  const hint = screenHint(v.screen, policy);
  if (hint) return make(hint.kind, statusSince, 'screen', `화면: ${hint.all.join(' + ')}`, hint.owner);
  if (working && v.zombieSince !== undefined && !v.approval)
    return make('zombie-working', v.zombieSince, 'clock', 'No recent work or turn progress', policy.zombie.owner);
  // ④ the output clock
  if (fresh) return make('working', statusSince, 'clock', outAgeMin === null ? '진행(출력 시각 모름)' : `출력 ${outAgeMin}분 전`);
  if (working) return make('silent', v.lastOutputAtMs ?? statusSince, 'clock', state === 'STALLED' ? 'STALLED' : `출력 ${outAgeMin}분 없음`, policy.ladder.silent?.owner);
  return make('idle', statusSince, 'clock', '입력 대기', undefined, v.hasWork === undefined ? {} : { hasWork: v.hasWork });
}

// ── the board ─────────────────────────────────────────────────────────

export interface HandStallSummary {
  readonly stalls: readonly HandStall[];
  readonly counts: Readonly<Record<HandStallKind, number>>;
  /** decision owners (decision + dependency + judge + landing + pregate) → hands, most first. */
  readonly owners: readonly (readonly [string, number])[];
  readonly summaryLine: string;
  /** One line per hand that is not working (oldest first). */
  readonly lines: readonly string[];
}

const workWord = (s: HandStall): string => s.kind !== 'idle' ? '' : s.hasWork === true ? '(일감 있음)' : s.hasWork === false ? '(일감 없음)' : '(일감 ?)';

export function handStallLine(s: HandStall, policy: HandStallPolicy): string {
  return `${policy.labels[s.kind]}${workWord(s)} · ${s.seat} · ${s.owner ? `주인 ${s.owner} · ` : ''}${s.minutes}분 · ${s.why}`;
}

export function handStallSummary(stalls: readonly HandStall[], policy: HandStallPolicy): HandStallSummary {
  const counts = Object.fromEntries(HAND_STALL_KINDS.map(k => [k, stalls.filter(s => s.kind === k).length])) as Record<HandStallKind, number>;
  const ownerMap = new Map<string, number>();
  for (const s of stalls) if (s.owner && s.kind !== 'working' && s.kind !== 'idle') ownerMap.set(s.owner, (ownerMap.get(s.owner) ?? 0) + 1);
  const owners = [...ownerMap].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const decisionOwners = [...new Map(stalls.filter(s => s.kind === 'decision' && s.owner).reduce((m, s) => m.set(s.owner!, (m.get(s.owner!) ?? 0) + 1), new Map<string, number>()))]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([o, n]) => `${o} ${n}`).join('·');
  const idleWork = stalls.filter(s => s.kind === 'idle' && s.hasWork === true).length;
  const summaryLine = `손 ${stalls.length} — 진행 ${counts.working} · 승인 창 ${counts.approval} · pregate ${counts.pregate} · 착지 ${counts.landing} · 판정/리뷰 ${counts.judge} · 외부 결정 ${counts.decision}${decisionOwners ? `(${decisionOwners})` : ''} · 의존 ${counts.dependency} · 무출력 ${counts.silent} · 유휴 ${counts.idle}(일감 있음 ${idleWork})`;
  const lines = stalls.filter(s => s.kind !== 'working').sort((a, b) => a.sinceMs - b.sinceMs || a.seat.localeCompare(b.seat)).map(s => handStallLine(s, policy));
  return { stalls, counts, owners, summaryLine, lines };
}

// ── safe approval ────────────────────────────────────────────────────

export type ApprovalVerdict = { readonly ok: true; readonly rule: string } | { readonly ok: false; readonly why: string };

/** Variables assigned in the command to a temp path (`X=/tmp/…` · `X="$(mktemp -d)"` · `export X=/var/folders/…`). */
export function tempVariables(command: string, prefixes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of command.split(/[\n;&|]/u)) {
    const words = raw.trim().split(/\s+/u);
    for (const w of words) {
      const eq = w.indexOf('=');
      if (eq <= 0) continue;
      const name = w.slice(0, eq);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) continue;
      const value = raw.trim().slice(raw.trim().indexOf(w) + eq + 1);
      if (prefixes.some(p => value.startsWith(p))) out.add(name);
    }
  }
  return [...out];
}

/** Re-judge a held command: deny literals → only the allowed hold reasons → temp variables resolved to /tmp → the TUI's own
 *  relaxHold must then pass. Anything else stays with a person. */
export function approvalVerdict(command: string, holdReason: string, policy: HandStallPolicy, cwd = '/tmp'): ApprovalVerdict {
  const cmd = command.trim();
  if (!cmd) return { ok: false, why: '빈 명령' };
  const deny = policy.safe.denyLiterals.find(d => cmd.includes(d));
  if (deny) return { ok: false, why: `거부 조각 «${deny.trim()}»` };
  const reason = holdReason.trim();
  if (!policy.safe.allowReasons.some(r => reason.startsWith(r))) return { ok: false, why: `자동 승인 밖 사유(${reason.slice(0, 60) || '없음'})` };
  let resolved = cmd;
  const vars = tempVariables(cmd, policy.safe.tempPrefixes);
  for (const name of vars) {
    resolved = resolved.split(`"\${${name}}"`).join(`/tmp/rd-${name}`).split(`"$${name}"`).join(`/tmp/rd-${name}`)
      .split(`\${${name}}`).join(`/tmp/rd-${name}`).split(`$${name}`).join(`/tmp/rd-${name}`);
  }
  for (const t of ['"$TMPDIR"', '"${TMPDIR}"', '${TMPDIR}', '$TMPDIR']) resolved = resolved.split(t).join('/tmp');
  const hold = relaxHold(['bash', '-c', resolved], cwd);
  if (hold) return { ok: false, why: `임시 경로로 풀어도 보류(${hold.class}: ${hold.reason.slice(0, 80)})` };
  return { ok: true, rule: vars.length ? `temp-vars(${vars.join(',')})` : 'temp-only' };
}

// ── the ladder ───────────────────────────────────────────────────────

export type StallAction = 'safe-approve' | 'retarget-hand' | 'deadline-card' | 'escalate-stall';
export interface StallStep { readonly action: StallAction; readonly to?: string; readonly why: string }

/** Marks already set for this hand's current wait (key = stallMarkKey(stall, action)). */
export const stallMarkKey = (s: Pick<HandStall, 'seat' | 'kind' | 'sinceMs'>, action: StallAction): string => `stall:${s.seat}:${s.kind}:${s.sinceMs}:${action}`;
/** Sequential successful nudges for an unchanged held-work idle incident. */
export const idleNudgeKey = (s: Pick<HandStall, 'seat' | 'kind' | 'sinceMs'>, attempt: number): string =>
  `${stallMarkKey(s, 'retarget-hand')}${attempt === 0 ? '' : `:reminder:${attempt}`}`;
export function nextIdleNudge(s: HandStall, marks: Readonly<Record<string, string>>): number {
  for (let i = 0; i <= 3; i++) if (!marks[idleNudgeKey(s, i)]) return i;
  return 4;
}
export const stallCardKey = (s: Pick<HandStall, 'seat' | 'kind' | 'sinceMs'>, owner: string): string => `hand-stall:${s.seat}:${s.kind}:${s.sinceMs}:${owner}`;

/** The next step for one hand (null = nothing to do now). Each step runs once per wait (marks). */
export function stallStep(s: HandStall, nowMs: number, policy: HandStallPolicy, marks: Readonly<Record<string, string>>): StallStep | null {
  const step = policy.ladder[s.kind];
  if (!step || s.kind === 'working') return null;
  const done = (a: StallAction): boolean => marks[stallMarkKey(s, a)] !== undefined;
  const owner = s.owner ?? step.owner;
  // Ledger facts outrank elapsed-time ladders: an answer/receipt/owner change already happened, so free the hand now.
  if (s.resolvedWait && s.minutes >= policy.ledgerBound.unblockMin && !done('retarget-hand')) return { action: 'retarget-hand', why: `${s.seat} ${s.resolvedWait.summary} — 원장 사실로 대기 해제` };
  if (s.kind === 'approval') {
    if (step.safe_approve && s.approval && !done('safe-approve')) {
      const v = approvalVerdict(s.approval.command, s.approval.reason, policy);
      if (v.ok) return { action: 'safe-approve', why: `${s.seat} 승인 요청 #${s.approval.mailId} 안전(${v.rule})` };
    }
    if (s.minutes >= (step.card_min ?? 0) && !done('deadline-card')) return { action: 'deadline-card', to: owner ?? policy.escalateTo, why: `${s.seat} 승인 창 ${s.minutes}분 — 자동 승인 밖` };
    return null;
  }
  if (s.kind === 'idle') {
    const minWait = s.heldCells?.length ? policy.ledgerBound.remoteIdleRetargetMin : (step.retarget_min ?? 0);
    if (s.hasWork === true && s.heldCells?.length && !s.resolvedWait) {
      const attempt = nextIdleNudge(s, marks);
      if (attempt === 0) {
        if (s.minutes < minWait) return null;
        return { action: 'retarget-hand', why: `${s.seat} 원격 유휴/NO_WORK 이지만 본부 WIP 보유(${s.heldCells.join(', ')})` };
      }
      const previous = Date.parse(marks[idleNudgeKey(s, attempt - 1)] ?? '');
      if (!Number.isFinite(previous) || nowMs - previous < policy.ledgerBound.idleReminderMin * 60_000) return null;
      if (attempt <= 3) return { action: 'retarget-hand', why: `${s.seat} 보유 WIP 유휴 재알림 ${attempt}/3 — ${s.heldCells.join(', ')}` };
      if (!done('deadline-card')) return { action: 'deadline-card', to: 'DSP', why: `${s.seat} 3회 깨워도 유휴 — DSP 재배정` };
      return null;
    }
    if (s.hasWork === true && s.minutes >= minWait && !done('retarget-hand')) return { action: 'retarget-hand', why: `${s.seat} 유휴인데 일감 있음` };
    return null;
  }
  if (step.retarget_min !== undefined && s.minutes >= step.retarget_min && !done('retarget-hand')) return { action: 'retarget-hand', why: `${s.seat} ${s.kind} 대기 ${s.minutes}분 — 같은 손에 다른 일` };
  if (step.card_min !== undefined && s.minutes >= step.card_min && owner && !done('deadline-card')) return { action: 'deadline-card', to: owner, why: `${s.seat} ${s.kind} 대기 ${s.minutes}분 — 주인 ${owner} 에 기한` };
  const cardAt = marks[stallMarkKey(s, 'deadline-card')];
  if (cardAt && step.deadline_min !== undefined && !done('escalate-stall') && nowMs - Date.parse(cardAt) >= step.deadline_min * 60_000)
    return { action: 'escalate-stall', to: policy.escalateTo, why: `${s.seat} ${s.kind} — ${owner ?? '주인'} 기한 ${step.deadline_min}분 넘김` };
  return null;
}

/** The deadline card body for the owner (one card per hand × wait × owner · key = stallCardKey). */
export function deadlineCardBody(s: HandStall, nowMs: number, policy: HandStallPolicy): string {
  const step = policy.ladder[s.kind];
  const due = new Date(nowMs + (step?.deadline_min ?? 30) * 60_000).toISOString();
  const what = s.kind === 'approval' && s.approval ? `승인 요청 #${s.approval.mailId} (${s.approval.reason}) — 답: eln msg receipt ${s.approval.mailId} accepted|rejected --to OP` : s.why;
  return `[RUN-DOCTOR · 멈춘 손 기한] ${s.seat} 가 ${policy.labels[s.kind]} ${s.minutes}분 — ${what}\n기한 ${due} · 넘기면 ${policy.escalateTo} 로 올림 · 손 주소 ${s.address}`;
}

export function duplicateTabReading(value: number | null) {
  return { name: 'duplicate_hand_tabs', value, ok: value === null ? null : value === 0, source: 'els federation hand panes' };
}
