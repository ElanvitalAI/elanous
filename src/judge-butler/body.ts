// 판정 집사 (judge-butler) — body (L1 · LLM 0). First instance of the loop-agent v2 skeleton (내부 문서 `LOOP-AGENT`):
//   observe → goal (judge vs done-when / KPI) → act → verify → evidence → report  ⊕ escalate ⊕ voice (judgment only).
//
// S: rail 73 · 00:44 `eln fed snapshot --anomalies` — «TC HOLD freezes 16 hands» · «OP HOLD freezes 5 hands» · «judge queue 50 ·
//    median wait 47m» · greens ≈ 0/h while lands ran 6–10/h. Landed cells with same-head receipts sat unsigned.
// C: nobody owned «landed + receipt → green»; HOLDs had no scope or expiry; judge-domain ✋ waited on a human judge.
// Q: what deterministic body closes greens from evidence, unfreezes hands and answers judge ✋ within 10 min — and never signs
//    without done-when or on a security-4 path?
// A: `planTick(view)` (pure) turns one observation into closed L1 actions; `runTick(ports)` executes them through ports (the
//    checklist green path as JUDGE-BUTLER with decidedBy/supervisedBy, the HOLD ledger, msg outcomes) and verifies each.
//    The fed-org sim (seeds 1–5, src/judge-butler/judge-butler-sim.test.ts) and the live CLI drive the SAME planner/executor.
//
// 세 얼굴: 관측 = cases.jsonl (every decision with evidence refs) ⊕ fed-state green facts (decidedBy · doneBy · supervisedBy) ⊕
// `eln loop butler status` · 판단 근거 = judgeCell() (done-when) ⊕ hold-ledger covers/frozenBy ⊕ the goal card KPI ·
// 수복과 인계 = a failed verify / security-4 / judgment it cannot make → one card to JUD (L0); 30-min digest to OP.
import type { BoardJudgmentInput, CriterionDecomposition, SplitJudgment } from '../kit/requirement-judge/index.js';
import { assessCriterionForSign, loadJudgingSignPolicy } from '../kit/requirement-judge/sign-decision.js';
import { assessSimEvidence, type MainRedScene, type SimCarry, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import { selfRunKey } from '../kit/requirement-judge/sim-run.js';
import { boundPrs } from '../land-graph/pr-binding.js';
import type { ExpireRow, Hold, HoldBlock } from '../hold-ledger/hold-ledger.js';
import { frozenBy, holdsCovering } from '../hold-ledger/hold-ledger.js';
import { GREEN_RULES, isE4Cell, judgeCell, RULES_VERSION, signWithoutE4, simEvidenceLine, type CellIn, type PrFacts, type Verdict } from './done-when.js';
import { evidenceCommandOf } from '../release-loop/checklist.js';
import { pv } from '../loop-agent/policy-context.js';
import { emptyQueueLedger, loadJudgeQueuePolicy, planJudgeQueue, queueReasonFor, wakeBody, type QueueIn, type QueueKpi, type QueueRow } from '../kit/judge-queue/index.js';
import { BUTLER_SEAT, BUTLER_SUPERVISOR, type ButlerLevel, type ButlerMemory, type ButlerState, type Case } from './memory.js';
import { cardBody, decideStanding, loadJudgeStandards, type JudgeStandardsPolicy, type StandardCase } from '../kit/judge-standards/index.js';
import { restrictionsFor, type Restriction, type RestrictionSnapshot } from '../kit/restriction-policy/restrictions.js';

/** JUD-LOOP-STANDARDS: the policy row the butler's veto HOLDs are added under (hold-ledger `policy`). */
export const VETO_POLICY_ROW = 'graphs/policies/judge-standards.yaml#veto';
/** JUD-LOOP-STANDARDS: the L0 when the standards file is unreadable — the federation HQ (never a judge tab). */
const L0_UNREADABLE = 'OP';

export const HOLD_FREEZE_HANDS = 3;
export const PROPOSAL_GRACE_MS = 30 * 60_000;
export const HAND_SLA_MS = 10 * 60_000;
export const RESCAN_AFTER_MS = 30 * 60_000;
/** BUTLER-E4-AUTORUN: ≤3 evidence runs per tick (serial) · the same cell at most once an hour. */
export const E4_RUNS_PER_TICK = 3;
export const E4_RETRY_MS = 60 * 60_000;
export const DIGEST_EVERY_MS = 30 * 60_000;
export const ANSWER_DEADLINE_MS = 2 * 60 * 60_000;
/** Receivers whose ✋ are the judge domain (the butler answers first; JUD stays L0). */
export const JUDGE_DOMAIN = new Set(['JUD', BUTLER_SEAT]);
/** NO-AUTO-PAPER-CELLS (대표 11-29 17:0x · 0.4.1: 93 «<cell>-E4» cells of 216): a green signed without its E4 line carries this
 *  one line instead of a new cell — the butler runs the evidence command itself on a later tick and the run's E4 line lands on
 *  the same cell (`release checklist evidence run <cell>`). */
const E4_WAIT_MARK = 'E4 대기';
const e4WaitLine = (why: string): string => `${E4_WAIT_MARK} — ${why} · 판정 집사가 E4 를 스스로 돌려 이 칸에 붙인다(새 칸 없음)`;
const hasE4Wait = (c: CellIn): boolean => (c.evidence ?? '').split(/\r?\n|⏎/u).some(l => l.trim().startsWith(`${E4_WAIT_MARK} — `));

export interface HandIn {
  readonly id: number; readonly rootId: number; readonly sender: string; readonly receiver: string; readonly blockedSeat: string;
  readonly cell: string; readonly reason: string; readonly refs: readonly string[]; readonly createdAtMs: number; readonly body: string;
}
/** Restriction conflicts from other domains reach the judge, except its own forwards and OP-owned hands. */
export const inJudgeDomain = (h: HandIn): boolean => {
  const conflict = /제한\s*충돌|restriction[\s-]+conflict/iu.test(`${h.reason} ${h.body}`);
  return h.sender.toUpperCase() !== BUTLER_SEAT && !(h.receiver.toUpperCase() === 'OP' && conflict) &&
    (JUDGE_DOMAIN.has(h.receiver.toUpperCase()) || h.refs.some(r => r.startsWith('hold:')) || conflict);
};

export interface ButlerView {
  readonly now: Date;
  readonly version: string | null;
  readonly cells: readonly CellIn[];
  readonly prFacts: ReadonlyMap<number, PrFacts>;
  readonly holds: readonly Hold[];
  /** Captured once at observation time; null means policy could not be read. */
  readonly restrictionSnapshot?: RestrictionSnapshot | null;
  readonly blocks: readonly HoldBlock[];
  readonly hands: readonly HandIn[];
  /** TARGET-VERSION (11-27): false = `version` is not the release in play (published, or not release.graph.version) → act on nothing. */
  readonly actable?: boolean;
  readonly targetWhy?: string;
  /** SIM-RETRY-PER-BUILD: the commit this butler runs from (git HEAD · install.json commit) — the self-run retry window is per
   *  build, so a run that failed on the old build is tried again at once on a new one (11-28 11:44Z: «10:54Z 뒤 대기» after
   *  the rail that carried the fix). Absent = one window per cell (as before). */
  readonly build?: string | null;
}

export type Action =
  | { kind: 'sign'; cell: string; why: string; evidence: readonly string[]; expected: { title: string; status: string; evidence: string }; doneBy: string | null; e4Run?: boolean }
  /** NO-AUTO-PAPER-CELLS: a green cell carrying «E4 대기» — the butler's own evidence run attaches E4 to that same cell. */
  | { kind: 'e4-attach'; cell: string }
  | { kind: 'escalate-cell'; cell: string; why: string; key: string }
  | { kind: 'policy-review'; cell: string; why: string; key: string }
  | { kind: 'withdraw-escalation'; cell: string; key: string; verdict: Verdict }
  | { kind: 'lesson'; cell: string; text: string; fp: string; /** JUD's verdict on a yellow cell: veto at exactly this fp · seen-once key */ verdictKey?: string }
  | { kind: 'expire-holds' }
  | { kind: 'propose-narrow'; hold: string; to: string; key: string; body: string }
  | { kind: 'escalate-hold'; hold: string; key: string; body: string }
  | { kind: 'notify-freed'; hand: string; hold: string; key: string; body: string }
  | { kind: 'answer-hand'; hand: HandIn; text: string; owner: string; deadline: string; refs: readonly string[]; afterSign?: string }
  | { kind: 'escalate-hand'; hand: HandIn; text: string; to?: string }
  | { kind: 'voice-hand'; hand: HandIn; facts: string };

const iso = (ms: number) => new Date(ms).toISOString();
/** The evidence a sign rests on (PR@head ⊕ receipt) — a veto lifts only when this changes. */
/** A registered, active HOLD that names this cell explicitly (a wildcard HOLD freezes hands' work, it is not a verdict on a cell). */
export const namedByHold = (holds: readonly Hold[], cell: string, now: Date): boolean =>
  holds.some(h => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime() && h.cells.includes(cell.toUpperCase()));
export const fingerprint = (v: Verdict): string => (v.kind === 'sign' ? v.evidence.filter(e => !e.startsWith('E4:')).join(' | ') : '');
/** The veto fingerprint of one cell — an E4 cell's own evidence run IS its evidence (so is a no-PR synthetic sign's · JUDGE-SYNTHETIC-AS-LIVE), so a new run lifts a veto on it. */
export const cellFingerprint = (cell: string, v: Verdict): string =>
  (v.kind === 'sign' && (isE4Cell(cell) || (v.evidence.length > 0 && v.evidence.every(e => e.startsWith('E4:')))) ? v.evidence.join(' | ') : fingerprint(v));
/** JUDGE-BUTLER-E4-RESIGN-SCOPE: JUD (A · any JUD* seat but the butler itself) wrote the cell last — an independent verdict. */
export const isIndependentJudge = (by: string | undefined): boolean => { const s = (by ?? '').trim().toUpperCase(); return /^JUD/u.test(s) && s !== BUTLER_SEAT; };

/** Pure: one observation → the closed set of L1 actions (order = execution order). */
export function planTick(view: ButlerView, state: ButlerState): { actions: Action[]; verdicts: Map<string, Verdict>; frozen: Map<string, string>; e4: { candidates: number; noCommand: number; cooldown: number; cap: number } } {
  const now = view.now; const nowMs = now.getTime();
  const actions: Action[] = [];
  const byId = new Map(view.cells.map(c => [c.id.toUpperCase(), c] as const));
  // BUTLER-RESPECT-VETO (rail 81 · 19:18–19:48Z flapping): ANY actor other than the butler that moves a butler-signed cell away
  // from green is a veto (JUD's revert arrived as by «cli»). The cell is not re-signed until its evidence fingerprint (PR@head ·
  // receipt) changes; one lesson per veto.
  for (const [cell, at] of Object.entries(state.signed)) {
    const c = byId.get(cell.toUpperCase());
    if (!c || state.reversed[cell]) continue;
    const by = (c.updatedBy ?? '').toUpperCase();
    if (c.status !== 'green' && c.status !== 'done' && by !== BUTLER_SEAT)
      actions.push({ kind: 'lesson', cell, fp: cellFingerprint(cell, judgeCell(c, view.prFacts)), text: `${by || '?'} set ${cell} back to ${c.status} after the butler signed it ${at} — a veto: no re-sign until the PR head / receipt changes` });
  }
  // JUDGE-BUTLER-E4-RESIGN-SCOPE (CX3-LAND-VERSION-REVERT-E4-E4 · FED-FACT-OP-ACTIONS-E4-E4 · 11-27 09:4x): JUD's latest write on a
  // yellow cell is an independent verdict — the butler never signs over it on the same evidence. Seen once per write
  // (updatedAt); a new PR head / receipt / E4 run after it lifts it, exactly like a revert after sign.
  for (const c of view.cells) {
    if (c.status !== 'yellow' || !isIndependentJudge(c.updatedBy)) continue;
    const verdictKey = `jud-verdict:${c.id}:${c.updatedAt ?? ''}`;
    if (state.sent[verdictKey] || actions.some(a => a.kind === 'lesson' && a.cell === c.id)) continue;
    const v = judgeCell(c, view.prFacts);
    if (v.kind !== 'sign') continue; // nothing to sign over — no lesson noise
    actions.push({ kind: 'lesson', cell: c.id, fp: cellFingerprint(c.id, v), verdictKey,
      text: `${(c.updatedBy ?? '').toUpperCase()} judged ${c.id} yellow (latest write ${c.updatedAt ?? '?'}) — an independent verdict: no butler sign until the PR head / receipt / E4 evidence changes` });
  }
  // ① greens: every yellow cell, judged against done-when
  const verdicts = new Map<string, Verdict>();
  for (const c of view.cells) {
    if (c.status !== 'yellow') continue;
    const v = judgeCell(c, view.prFacts);
    verdicts.set(c.id, v);
    if (actions.some(a => a.kind === 'lesson' && a.cell === c.id)) continue;
    if (state.reversed[c.id] && (v.kind !== 'sign' || (state.vetoFp?.[c.id] ?? '') === cellFingerprint(c.id, v))) continue; // veto stands
    if (v.kind === 'sign' && namedByHold(view.holds, c.id, now)) continue; // a registered HOLD naming this cell → not ours to sign
    if (v.kind === 'sign') actions.push({ kind: 'sign', cell: c.id, why: v.why, evidence: v.evidence, expected: { title: c.title ?? '', status: c.status, evidence: c.evidence ?? '' }, doneBy: c.owner ? c.owner.split('/')[0]! : null });
    else if (v.kind === 'security') {
      const key = `security:${c.id}`;
      if (!state.sent[key]) actions.push({ kind: 'escalate-cell', cell: c.id, why: v.why, key });
    }
  }
  // E4 opportunistic (GREEN-DEFINITION-ONE): a signable cell without an E4 line whose title names its evidence command gets one
  // run before the sign (≤3 per tick · once an hour per cell). Every other signable-without-E4 cell is counted by reason.
  const e4 = { candidates: 0, noCommand: 0, cooldown: 0, cap: 0 };
  for (const a of actions) {
    if (a.kind !== 'sign') continue;
    const v = verdicts.get(a.cell);
    if (!v || !signWithoutE4(v)) continue;
    const c = byId.get(a.cell.toUpperCase());
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the title's command, else the test files the done-when names (noCommand only when neither)
    if (!evidenceCommandOf({ title: c?.title ?? '', ...(c?.doneCriterion ? { doneCriterion: c.doneCriterion } : {}) })) { e4.noCommand++; continue; }
    const at = state.sent[selfRunKey('e4', a.cell, view.build)];
    if (at && nowMs - Date.parse(at) < pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000) { e4.cooldown++; continue; }
    if (e4.candidates >= pv('e4_runs_per_tick', E4_RUNS_PER_TICK)) { e4.cap++; continue; }
    a.e4Run = true; e4.candidates++;
  }
  // NO-AUTO-PAPER-CELLS: greens signed with «E4 대기» get the same run (same cap · same once-an-hour window) — no «-E4» cell
  for (const c of view.cells) {
    if (c.status !== 'green' || isE4Cell(c.id) || !hasE4Wait(c) || simEvidenceLine(c)) continue;
    if (!evidenceCommandOf({ title: c.title ?? '', ...(c.doneCriterion ? { doneCriterion: c.doneCriterion } : {}) })) { e4.noCommand++; continue; }
    const at = state.sent[selfRunKey('e4', c.id, view.build)];
    if (at && nowMs - Date.parse(at) < pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000) { e4.cooldown++; continue; }
    if (e4.candidates >= pv('e4_runs_per_tick', E4_RUNS_PER_TICK)) { e4.cap++; continue; }
    actions.push({ kind: 'e4-attach', cell: c.id }); e4.candidates++;
  }
  // BUTLER-RESCAN (rail 78): a cell escalated as security-4 is re-judged when the rules changed or the escalation is ≥ 30 min
  // old with the cell still yellow; no longer security-4 → withdraw the escalation (signed now, or what is still missing).
  const rulesChanged = state.rulesVersion !== RULES_VERSION;
  for (const [key, at] of Object.entries(state.sent)) {
    if (!key.startsWith('security:')) continue;
    const cell = key.slice('security:'.length);
    const v = verdicts.get(cell);
    if (!v || v.kind === 'security') continue;
    if (rulesChanged || nowMs - Date.parse(at) >= RESCAN_AFTER_MS) actions.push({ kind: 'withdraw-escalation', cell, key, verdict: v });
  }
  // ② HOLDs: expiry / unlock sweep first, then what still freezes
  actions.push({ kind: 'expire-holds' });
  const live = view.holds.filter(h => h.state === 'active' && Date.parse(h.expiresAt) > nowMs);
  const { frozen } = frozenBy(live, view.blocks, now);
  const frozenNow = new Map<string, string>();
  for (const row of frozen) for (const hand of row.hands) frozenNow.set(hand, row.hold.id);
  for (const row of frozen) {
    if (row.hands.length < HOLD_FREEZE_HANDS) continue;
    const h = row.hold;
    const key = `propose:${h.id}:${h.narrowed}`;
    const sentAt = state.sent[key];
    if (!sentAt) {
      actions.push({ kind: 'propose-narrow', hold: h.id, to: h.owner, key,
        body: `[판정 집사 · HOLD 좁히기 제안] ${h.id} (${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z) 이 손 ${row.hands.length}명을 묶고 있다(${row.hands.slice(0, 8).join(',')}${row.hands.length > 8 ? ',…' : ''} · 칸 ${row.cells.slice(0, 8).join(',')}). `
          + `정말 묶어야 할 칸만 남기고 만료를 줄여 달라: eln hold narrow ${h.id} --cells <칸> --expires 30m — 필요 없으면 eln hold lift ${h.id} --reason '…'. 30분 안 변화 없으면 L0(OP)로 올린다. 사유: ${h.reason.slice(0, 80)}` });
    } else if (nowMs - Date.parse(sentAt) >= PROPOSAL_GRACE_MS && !state.sent[`${key}:jud`]) {
      actions.push({ kind: 'escalate-hold', hold: h.id, key: `${key}:jud`,
        body: `[판정 집사 → L0 · HOLD 처분 요청] ${h.id} (주인 ${h.owner} · ${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z) 좁히기 제안 ${Math.round((nowMs - Date.parse(sentAt)) / 60_000)}분 무응답 · 손 ${row.hands.length}명 묶임. `
          + `L0 결정: eln hold narrow ${h.id} --cells <칸> --expires 30m · 또는 eln hold lift ${h.id} --reason '…'` });
    }
  }
  // hands that were frozen and are no longer covered → tell them once (the HOLD id and why)
  for (const [hand, holdId] of Object.entries(state.frozenLast)) {
    if (frozenNow.has(hand)) continue;
    const h = view.holds.find(x => x.id === holdId);
    const why = !h ? 'gone' : h.state !== 'active' || Date.parse(h.expiresAt) <= nowMs ? (h.closeReason ?? `expired ${h.expiresAt}`) : `narrowed to ${h.cells.join(',')}`;
    actions.push({ kind: 'notify-freed', hand, hold: holdId, key: `freed:${holdId}:${hand}:${h?.narrowed ?? 0}:${h?.state ?? 'gone'}`,
      body: `[판정 집사] ${holdId} 은 이제 네 칸을 묶지 않는다(${why}). 진행해도 된다 — 확인: eln hold ls --cell <칸>` });
  }
  // a registered broadcast (HOLD with sourceMsg) that does not cover a waiting hand's cell → tell that hand once
  const { unregistered } = frozenBy(live, view.blocks, now);
  const latestCell = new Map<string, string>();
  for (const b of [...view.blocks].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) latestCell.set(b.by.toUpperCase(), b.cell);
  for (const [owner, hands] of unregistered) {
    const reg = live.find(h => h.owner === owner && h.sourceMsg !== undefined);
    if (!reg) continue;
    for (const hand of hands) actions.push({ kind: 'notify-freed', hand, hold: reg.id, key: `freed:${reg.id}:${hand}:${reg.narrowed}:scope`,
      body: `[판정 집사] ${owner} 의 HOLD 는 ${reg.id}(범위 ${reg.cells.join(',')} · 만료 ${reg.expiresAt.slice(11, 16)}Z)로 등록됐고 네 칸 ${latestCell.get(hand) ?? '?'} 은 범위 밖이다. 진행해도 된다.` });
  }
  // ③ judge-domain ✋ — answered or escalated within the SLA, never left
  for (const hand of view.hands) {
    if (!inJudgeDomain(hand)) continue; // never take unrelated hands or our own forwards
    if (/제한\s*충돌|restriction[\s-]+conflict/iu.test(`${hand.reason} ${hand.body}`) && hand.receiver.toUpperCase() !== 'OP') {
      actions.push({ kind: 'escalate-hand', hand, to: 'OP', text: '제한 충돌: 정책과 대표 지시의 충돌을 L0 OP에서 판정해 주세요.' });
      continue;
    }
    const cell = byId.get(hand.cell.toUpperCase());
    const deadline = iso(nowMs + ANSWER_DEADLINE_MS);
    const v = cell ? verdicts.get(cell.id) : undefined;
    if (cell && v?.kind === 'sign' && !state.reversed[cell.id]) {
      // answered only AFTER the sign is confirmed (executor) — a refused/failed sign escalates the ✋ to JUD instead
      actions.push({ kind: 'answer-hand', hand, owner: hand.blockedSeat, deadline, refs: [`cell:${cell.id}`], afterSign: cell.id,
        text: `${cell.id} 는 완료 조건을 채워 판정 집사가 초록으로 서명했다 — ${v.why}` });
      continue;
    }
    if (cell && v?.kind === 'missing') {
      actions.push({ kind: 'answer-hand', hand, owner: hand.blockedSeat, deadline, refs: [`cell:${cell.id}`],
        text: `${cell.id} 는 아직 초록이 아니다 — 빠진 것: ${v.missing.join(' · ')}. 이것을 채우면 다음 틱에 자동 서명한다(재질문 불필요).` });
      continue;
    }
    if (cell && v?.kind === 'security') { // JUD-LOOP-STANDARDS: the standard answers it (veto HOLD · author review) — not a judge tab
      actions.push({ kind: 'answer-hand', hand, owner: cell.owner ? cell.owner.split('/')[0]! : hand.blockedSeat, deadline, refs: [`cell:${cell.id}`],
        text: `${cell.id} ${v.why} — ${v.findings?.length ? '실결함이 고쳐져 리뷰 지적 0 이 되면 판정 집사가 HOLD 를 풀고 서명한다' : `리뷰 PASS/WARN·보안 지적 0 이면 다음 틱에 자동 서명(리뷰: elanous self review ${v.prs?.[0] ?? '<PR>'})`} (judge-standards.yaml)` });
      continue;
    }
    const covering = holdsCovering(live, hand.cell, now);
    if (covering.length) {
      const h = covering[0]!;
      actions.push({ kind: 'answer-hand', hand, owner: h.owner, deadline: h.expiresAt, refs: [`hold:${h.id}`],
        text: `${hand.cell} 는 ${h.id}(주인 ${h.owner} · 범위 ${h.cells.join(',')} · 만료 ${h.expiresAt.slice(0, 16)}Z · 해제 조건 ${h.unlock})에 걸려 있다. 만료되면 판정 집사가 자동으로 걷고 알려 준다 — 그동안 이 칸 밖의 일을 잡아라(eln work next).` });
      continue;
    }
    // judgment needed (no cell fact, no covering HOLD) → voice turn; the executor falls back to JUD when voice is off/over budget
    const facts = [cell ? `cell ${cell.id} status ${cell.status}` : `cell ${hand.cell || '?'} not on the checklist`, `no registered HOLD covers ${hand.cell || '?'}`,
      `active HOLDs: ${live.map(h => `${h.id}(${h.owner}:${h.cells.join(',')})`).join(' ') || 'none'}`].join(' · ');
    actions.push({ kind: 'voice-hand', hand, facts });
  }
  // A restriction is held for OP review, not asserted to override a crown directive.
  // Bind matching and expiry to the same bytes and clock observed for this tick.
  if (view.restrictionSnapshot !== undefined) {
    const snapshot: RestrictionSnapshot | null = view.restrictionSnapshot;
    for (let i = actions.length - 1; i >= 0; i--) {
      const action = actions[i]!;
      if (action.kind !== 'sign') continue;
      const matched: Restriction[] | null = snapshot ? restrictionsFor(snapshot.restrictions, { cell: action.cell, hand: BUTLER_SEAT }, now) : null;
      if (snapshot && (!matched || !matched.length)) continue;
      actions.splice(i, 1);
      const why = snapshot
        ? `policy sha256:${snapshot.version} restrictions:${matched!.map((r: Restriction) => r.id).join(',')} — active restriction blocks signing; crown directive conflict unknown (requires OP review)`
        : 'policy read failed — restriction status unknown';
      const key = `restriction-review:${action.cell}:${snapshot?.version ?? 'read-error'}`;
      if (!state.sent[key] && !actions.some(a => a.kind === 'policy-review' && a.key === key))
        actions.push({ kind: 'policy-review', cell: action.cell, why, key });
    }
  }
  return { actions, verdicts, frozen: frozenNow, e4 };
}

// ── executor ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ButlerPorts {
  readonly memory: ButlerMemory;
  /** Green through the checklist path as JUDGE-BUTLER (setItemIfSnapshot · attribution). Throws on refusal. */
  sign(cell: string, evidence: string, expected: { title: string; status: string; evidence: string; doneCriterion?: string }, attribution: { decidedBy: string; doneBy?: string; supervisedBy: string }): void;
  /** Re-read one cell (verify node · and the fresh read right before signing). */
  readCell(cell: string): CellIn | null;
  /** Fresh PR facts (receipt · focused · files/security-4 · Terra) for a cell's cited PRs — read immediately before signing. */
  freshFacts(cell: CellIn): ReadonlyMap<number, PrFacts>;
  /** Semantic classification and evidence judgment. Missing, malformed or failed judgment never authorizes a sign. */
  judgeCriterion?(input: BoardJudgmentInput): Promise<SplitJudgment>;
  decomposeCriterion?(cellId: string, criterion: string): Promise<CriterionDecomposition>;
  /** Observation: «provider/model» the criterion judge calls (JUDGE-NOT-OVERSTRICT · judging.yaml judge_llm), or «unavailable: why». */
  readonly judgeModel?: string;
  expireHolds(by: string, unlockFacts: { merged: ReadonlySet<number>; green: ReadonlySet<string> }): ExpireRow[];
  /** Idempotent mail by provenance key; returns the mail id (null = already sent or failed). */
  post(key: string, to: string, body: string, kind?: string): number | null;
  /** ✋ outcome «resolve» from JUDGE-BUTLER with owner ⊕ deadline (closes the ✋ on the ladder). */
  answerHand(hand: HandIn, text: string, owner: string, deadline: string, refs: readonly string[]): number | null;
  /** Forward the ✋ to JUD (stays a ✋ there). */
  escalateHand(hand: HandIn, to: string, text: string): number | null;
  /** BUTLER-E4-AUTORUN: `eln release checklist evidence run <cell> --version <v>` (timeout inside) — absent = no autorun. */
  runEvidence?(cell: string, version: string): { rc: number; out: string };
  /** JUDGE-SIM-RECEIPT: sim world run summaries (<root>/sim-world/<runId>/summary.json) — absent = none. */
  simSummaries?(): readonly SimSummaryIn[];
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: run one named scene (judging.yaml sim_evidence.request.scene · every seed · both engines ·
   *  runIds bound to <pr>-<head12>) — rc ≠ 0 with the reason when this tree does not contain the head. Absent = mail only. */
  runSimScene?(world: string, scene: string, pr: number, head: string): { rc: number; out: string };
  /** SIM-RECEIPT-CARRY: does a receipt of `receiptHead` (12 hex) stand for PR `pr`'s landed `head`? (carryProof · absent = only
   *  same-head receipts bind) */
  simCarries?: SimCarry;
  /** JUDGE-MAIN-RED-NOT-BLOCKING: does main commit `main12` NOT carry PR `pr`@`head`? (a main baseline run counts only then) ·
   *  absent = no main baseline is read (a registered xfail still is main red). */
  simMainIndependent?(main12: string, pr: number, head: string): boolean;
  /** JUDGE-MAIN-RED-NOT-BLOCKING ③: sim world summaries the PR's comments / body carry verbatim (simSummariesInText) — read only
   *  for a cell whose sim receipt is otherwise missing · absent = none. */
  prSimSummaries?(pr: number): readonly SimSummaryIn[];
  /** JUDGE-MAIN-RED-NOT-BLOCKING ②: a scene red on main the same way (main baseline · not a registered xfail) goes to ONE «main
   *  빨강» cell (owner = the seat of the PR that last changed the scene · an existing cell is merged) — returns the cell id, null = not written. */
  openMainRed?(red: MainRedScene, fromCell: string): string | null;
  /** JUD-LOOP-STANDARDS: add the veto HOLD under the policy row (hold-ledger addHold by JUDGE-BUTLER with `policy`) → its id ·
   *  absent = the L0 card says no HOLD door. */
  holdVeto?(input: { owner: string; cells: readonly string[]; reason: string; unlock: string; ttlMs: number; policy: string }): string;
  /** JUD-LOOP-STANDARDS: lift a HOLD this butler added under a policy row (its defect closed) — throws when not allowed. */
  liftPolicyHold?(id: string, reason: string): void;
  /** Voice for a judgment ✋ — returns the outcome or null (off · over budget · LLM failure) → escalate. */
  voiceHand?(hand: HandIn, facts: string): Promise<{ action: 'resolve'; text: string; owner: string; deadline: string } | { action: 'escalate'; text: string } | null>;
  readonly merged: ReadonlySet<number>;
}

export interface TickReport {
  readonly level: ButlerLevel;
  readonly at: string;
  readonly signed: string[];
  readonly signRefused: Array<{ cell: string; why: string }>;
  /** BUTLER-SIGN-MERGED-PATCHID: yellow cells with a merged PR that the butler did not sign this tick, with the one-line reason. */
  readonly notSigned: Array<{ cell: string; why: string }>;
  readonly expired: string[];
  readonly proposed: string[];
  readonly escalated: string[];
  readonly answered: number[];
  readonly freed: string[];
  readonly frozenHands: number;
  readonly planned: number;
  readonly digest: number | null;
  /** E4 runs (opportunistic before a sign ⊕ «E4 대기» greens): tried/ok/fail · greens signed with «E4 대기» · why the rest were not tried. */
  readonly e4: { tried: number; ok: number; fail: number; waiting: number; noCommand: number; cooldown: number; cap: number };
  /** JUD-LOOP-SIGN: the judge queue — one lane per judged, unsigned yellow cell (butler · jud · evidence) · green-triage reads it. */
  readonly queue?: QueueRow[];
  /** JUD-LOOP-SIGN: queue size per lane ⊕ wait age (judge_queue_median_wait) ⊕ human judge wakes this tick. */
  readonly queueKpi?: QueueKpi;
  readonly woke?: string[];
}

const kase = (k: Case['kind'], subject: string, why: string, now: Date, refs?: readonly string[], extra?: Record<string, unknown>): Case =>
  ({ at: now.toISOString(), kind: k, subject, why, ...(refs?.length ? { refs } : {}), decidedBy: BUTLER_SEAT, supervisedBy: BUTLER_SUPERVISOR, ...(extra ? { extra } : {}) });

/** Why a judged yellow cell was not signed (null = it is being signed / nothing to say). */
export function notSignedWhy(cell: string, v: Verdict, view: ButlerView, state: ButlerState): string | null {
  if (v.kind === 'missing') return `missing — ${v.why}`;
  if (v.kind === 'security') return `security-4 → ${v.findings?.length ? 'veto HOLD' : 'author review'} (judge-standards) — ${v.why}`;
  if (state.reversed[cell]) return `veto stands (set back after the butler signed ${state.signed[cell] ?? '?'} · re-sign only when PR head / receipt changes) — ${v.why}`;
  if (namedByHold(view.holds, cell, view.now)) return `a registered HOLD names this cell — ${v.why}`;
  return null;
}

/** One tick: plan → act → verify → evidence (cases) → report. `off` does nothing · `shadow` plans and records nothing. */
export async function runTick(view: ButlerView, ports: ButlerPorts, opts: { signOnly?: string } = {}): Promise<TickReport> {
  const mem = ports.memory; const now = view.now;
  const level = mem.level().level;
  const state = mem.readState();
  if (state.version !== view.version) Object.assign(state, { version: view.version, signed: {}, reversed: {} });
  const empty: TickReport = { level, at: now.toISOString(), signed: [], signRefused: [], notSigned: [], expired: [], proposed: [], escalated: [], answered: [], freed: [], frozenHands: 0, planned: 0, digest: null, e4: { tried: 0, ok: 0, fail: 0, waiting: 0, noCommand: 0, cooldown: 0, cap: 0 } };
  if (level === 'off') return empty;
  if (view.actable === false) { // TARGET-VERSION: never judge/sign/run on a published or non-target release
    const key = `off-target:${view.version ?? '?'}`;
    if (!state.sent[key]) { state.sent[key] = now.toISOString(); mem.appendCase(kase('off-target', view.version ?? '?', view.targetWhy ?? 'not the target release', now)); mem.writeState(state); }
    return empty;
  }
  const plan = planTick(view, state);
  const r = { ...empty, notSigned: [] as Array<{ cell: string; why: string }>, planned: plan.actions.length, frozenHands: plan.frozen.size, e4: { ...empty.e4, noCommand: plan.e4.noCommand, cooldown: plan.e4.cooldown, cap: plan.e4.cap } };
  if (level === 'shadow') return r;
  const green = new Set(view.cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id.toUpperCase()));
  // JUDGE-NOT-OVERSTRICT: the criterion path's policy once per tick (judging.yaml)
  const signPolicy = loadJudgingSignPolicy();
  // JUD-LOOP-STANDARDS: the JUD coordinator tab's judgments = graphs/policies/judge-standards.yaml · every «올림» goes to its L0
  let std: JudgeStandardsPolicy | null = null; let stdErr = '';
  try { std = loadJudgeStandards(); } catch (e) { stdErr = (e instanceof Error ? e.message : String(e)).slice(0, 160); }
  const L0 = std?.l0 ?? L0_UNREADABLE;
  const ownerOf = (cellId: string): string | null => { const o = view.cells.find(c => c.id === cellId)?.owner ?? ports.readCell(cellId)?.owner; return o ? o.split('/')[0]! : null; };
  /** One L0 card for a case outside the table (or the table unreadable) — key-idempotent. */
  const l0Card = (key: string, subject: string, facts: string): number | null => {
    const d = std ? decideStanding({ kind: 'unknown', subject, facts }, std) : null;
    const body = d && d.act === 'card' ? cardBody(d.card) : `[판정 집사 → ${L0} · 정책 밖] ${subject}\n사실: ${facts}${stdErr ? ` · 기준 표 판독 실패(${stdErr})` : ''}`;
    const id = ports.post(key, L0, body, 'request');
    if (id !== null) mem.appendCase(kase('standard-card', subject, facts.slice(0, 200), now, [`msg:${id}`]));
    return id;
  };
  /** A security-4 verdict by the standard: real defect → veto HOLD (sign 0) + ONE L0 card · unreviewed path → the author's review. */
  const standSecurity = (cellId: string, v: Extract<Verdict, { kind: 'security' }>, key: string): number | null => {
    if (!std) return l0Card(key, cellId, v.why);
    const c: StandardCase = { kind: 'security', cell: cellId, pr: v.prs?.[0] ?? 0, owner: ownerOf(cellId), findings: v.findings ?? [], terraVerdict: null };
    const d = decideStanding(c, std);
    if (d.act === 'veto') {
      let hold = ''; const held = view.holds.find(h => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime() && h.cells.includes(cellId.toUpperCase()));
      if (held) hold = held.id;
      else if (ports.holdVeto) { try { hold = ports.holdVeto({ ...d.hold, policy: VETO_POLICY_ROW }); } catch (e) { hold = `HOLD 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`; } }
      else hold = 'HOLD 문 없음';
      const id = ports.post(key, d.card.to, `${cardBody(d.card)}\nHOLD: ${hold}`, 'request');
      mem.appendCase(kase('standard-veto', cellId, `${d.hold.reason} · ${hold}`, now, [...(/^H-\d+$/u.test(hold) ? [`hold:${hold}`] : []), ...(id !== null ? [`msg:${id}`] : [])]));
      return id;
    }
    if (d.act === 'review') {
      const id = ports.post(key, d.to, `[판정 집사 · 보안 4종 리뷰] ${cellId}: ${v.why}. 리뷰: ${d.command} — PASS/WARN·보안 지적 0 이면 다음 틱에 자동 서명(서명 줄에 리뷰 판정). ${d.line}`, 'request');
      mem.appendCase(kase('standard-review', cellId, `${d.to} · ${d.command}`, now, id !== null ? [`msg:${id}`] : []));
      return id;
    }
    return l0Card(key, cellId, `${v.why} — 표 결정 ${d.act}`);
  };
  // JUD-LOOP-STANDARDS: a veto HOLD this butler added closes itself once its cell carries no real defect any more
  if (ports.liftPolicyHold) for (const h of view.holds) {
    if (h.state !== 'active' || h.policy !== VETO_POLICY_ROW || h.createdBy !== BUTLER_SEAT) continue;
    const open = h.cells.some(cell => { const v = plan.verdicts.get(cell) ?? (() => { const c = view.cells.find(x => x.id.toUpperCase() === cell); return c ? judgeCell(c, view.prFacts) : undefined; })(); return v?.kind === 'security' && !!v.findings?.length; });
    if (open) continue;
    try { ports.liftPolicyHold(h.id, `실결함 0 — ${h.cells.join(',')} 에 보안 4종 지적 없음 (judge-standards veto.hold.unlock)`); r.expired.push(h.id); mem.appendCase(kase('standard-lift', h.id, `${h.cells.join(',')} 실결함 0`, now, [`hold:${h.id}`])); }
    catch (e) { mem.appendCase(kase('verify-failed', h.id, `policy HOLD lift: ${e instanceof Error ? e.message : String(e)}`, now)); }
  }
  // SUPERVISORS-EXECUTE-NOT-PROPOSE: the butler's own evidence runs this tick (E4 ⊕ named scenes) share one cap (agent.yaml policies)
  let selfRuns = plan.e4.candidates;
  const runsCap = pv('e4_runs_per_tick', E4_RUNS_PER_TICK); const retryMs = pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000;
  /** The sim / E4 receipt the criterion asks for (the kit) — disk summaries ⊕ `extra` (PR comment summaries) · main baselines. */
  const assessSim = (cellId: string, cell: CellIn, prs: Parameters<typeof assessSimEvidence>[0]['prs'], extra: readonly SimSummaryIn[] = []): ReturnType<typeof assessSimEvidence> =>
    assessSimEvidence({ cellId, criterion: cell.doneCriterion ?? '', e4Line: simEvidenceLine(cell), prs }, { summaries: [...(ports.simSummaries?.() ?? []), ...extra],
      ...(ports.simCarries ? { carries: ports.simCarries } : {}), ...(ports.simMainIndependent ? { mainIndependent: (m: string, pr: number, h: string) => ports.simMainIndependent!(m, pr, h) } : {}) });
  /** The run the criterion asks for, executed by the butler (cap · once per retry window per cell) — the new assessment, or the
   *  reason it did not run / did not close it. An E4 run writes the cell's evidence → the sign waits for the next tick's fresh read. */
  const selfRun = (cellId: string, cell: CellIn, sim: Extract<ReturnType<typeof assessSimEvidence>, { need: 'missing' }>, prs: Parameters<typeof assessSimEvidence>[0]['prs']): { sim: ReturnType<typeof assessSimEvidence>; note: string } => {
    const key = selfRunKey('sim-run', cellId, view.build); const at = state.sent[key];
    if (at && now.getTime() - Date.parse(at) < retryMs) return { sim, note: `자체 실행 ${at.slice(11, 16)}Z 뒤 대기(재시도 창)` };
    if (selfRuns >= runsCap) return { sim, note: `자체 실행 상한 ${runsCap}/틱 — 다음 틱` };
    if (sim.runs?.scenes.length && ports.runSimScene) {
      state.sent[key] = now.toISOString(); selfRuns++;
      const outs = sim.runs.scenes.map(x => ({ ...x, run: ports.runSimScene!(x.world, x.scene, sim.runs!.pr, sim.runs!.head) }));
      for (const o of outs) { r.e4.tried++; if (o.run.rc === 0) r.e4.ok++; else r.e4.fail++; mem.appendCase(kase('sim-run', cellId, `${o.world}/${o.scene} #${sim.runs.pr}@${sim.runs.head.slice(0, 12)} rc ${o.run.rc} — ${o.run.out.slice(-160)}`, now, [`cell:${cellId}`])); }
      const again = assessSim(cellId, cell, prs);
      return { sim: again, note: `판정 집사가 장면 ${outs.map(o => `${o.scene} rc ${o.run.rc}`).join(' · ')} 실행` };
    }
    const e4At = state.sent[selfRunKey('e4', cellId, view.build)];
    if (!sim.runs && e4At && now.getTime() - Date.parse(e4At) < retryMs) return { sim, note: `E4 ${e4At.slice(11, 16)}Z 실행 뒤 대기(재시도 창)` };
    if (!sim.runs && ports.runEvidence && view.version && evidenceCommandOf(cell)) {
      state.sent[key] = now.toISOString(); state.sent[selfRunKey('e4', cellId, view.build)] = now.toISOString(); selfRuns++;
      const run = ports.runEvidence(cellId, view.version);
      r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
      mem.appendCase(kase('e4-run', cellId, `evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${cellId}`]));
      return { sim, note: `판정 집사가 E4 실행 rc ${run.rc}${run.rc === 0 ? ' — 근거 줄이 붙어 다음 틱에 서명' : ''}` };
    }
    return { sim, note: sim.runs ? '장면 실행 문 없음' : '증거 명령 없음(제목·완료 조건)' };
  };
  /** SAFETY (Terra r1): re-read the cell and re-judge on fresh receipt ⊕ PR facts (incl. security-4) immediately before signing. */
  const trySign = async (cellId: string, doneByHint: string | null, e4Tried = false): Promise<boolean> => {
    const fresh = ports.readCell(cellId);
    const facts = fresh && fresh.status === 'yellow' ? ports.freshFacts(fresh) : new Map<number, PrFacts>();
    const v = fresh && fresh.status === 'yellow' ? judgeCell(fresh, facts) : null;
    if (!fresh || !v || v.kind !== 'sign') {
      const why = !fresh ? 'cell gone' : fresh.status !== 'yellow' ? `now ${fresh.status}` : `re-judge: ${v!.kind} — ${v!.why}`;
      r.signRefused.push({ cell: cellId, why }); mem.appendCase(kase('sign-refused', cellId, why, now));
      if (v?.kind === 'security' && !state.sent[`security:${cellId}`]) { const id = standSecurity(cellId, v, `security:${cellId}`); if (id !== null) state.sent[`security:${cellId}`] = now.toISOString(); }
      return false;
    }
    const refuse = (why: string) => {
      r.signRefused.push({ cell: cellId, why });
      mem.appendCase(kase('sign-refused', cellId, why, now));
      const key = `criterion:${cellId}:${new Bun.CryptoHasher('sha256').update(why + (fresh.doneCriterion ?? '')).digest('hex').slice(0, 12)}`;
      // JUD-LOOP-STANDARDS must_unmet: the musts go back to the cell's owner (edges dropped · no FU cell) — not a judge tab
      if (!state.sent[key]) {
        const d = std ? decideStanding({ kind: 'must-unmet', cell: cellId, owner: fresh.owner ? fresh.owner.split('/')[0]! : null, musts: [why], edges: [] }, std) : null;
        const to = d && d.act === 'return-must' ? d.to : L0;
        const id = ports.post(key, to, `[판정 집사 · 필수 반송] ${cellId}: ${d && d.act === 'return-must' ? d.line : why}. 서명하지 않음 — 채우면 다음 틱에 다시 판정.`, 'request');
        if (id !== null) { state.sent[key] = now.toISOString(); mem.appendCase(kase('standard-return', cellId, `${to} · ${why}`.slice(0, 200), now, [`msg:${id}`])); }
      }
      return false;
    };
    // JUDGE-NOT-OVERSTRICT: the doneCriterion decision is the shared kit's (graphs/policies/judging.yaml) — the baseline
    // (judgeCell: same-head receipt ⊕ focused exit 0) is «must met»; the LLM refuses only with a cited contradiction, every
    // other doubt (empty criterion · decomposition uncertain · LLM down · untrusted · uncited) signs with one line on this cell.
    const evidence = [...facts.entries()].map(([pr, fact]) => ({ id: `PR-${pr}`, text: JSON.stringify(fact) }));
    // JUDGE-SYNTHETIC-AS-LIVE (대표 11-30): a cell that signs on its own E4 run and cites no PR (an «-E4» cell · a synthetic/live
    // criterion) carries that run as its evidence row — before this the row set was empty and every such sign was refused here
    const ownE4 = v.e4 && !evidence.length ? simEvidenceLine(fresh) : null;
    if (ownE4) evidence.push({ id: 'E4-OWN', text: `${ownE4} · synthetic event = live-equivalent evidence (judging.yaml sim_evidence.synthetic_as_live)` });
    if (!evidence.length) return refuse('doneCriterion 근거 없음');
    // JUDGE-SIM-RECEIPT (대표 15:2x): the sim world / E4 receipt the criterion asks for, on this cell's own PRs (the kit's boundPrs)
    const mine = boundPrs(cellId, [...facts.values()].filter(f => f.merged).map(f => f.pr), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const simPrs = mine.map(pr => ({ pr, head: facts.get(pr)!.landedHead, scenes: facts.get(pr)!.scenes ?? [], diffScenes: facts.get(pr)!.diffScenes ?? [], simTests: facts.get(pr)!.simTests ?? [] }));
    let sim = assessSim(cellId, fresh, simPrs);
    // JUDGE-MAIN-RED-NOT-BLOCKING ③: the PR's own comments / body may carry the sim world summary of its head — read before running
    if (sim.need === 'missing' && ports.prSimSummaries) {
      const extra = simPrs.flatMap(p => { try { return [...ports.prSimSummaries!(p.pr)]; } catch { return []; } });
      if (extra.length) sim = assessSim(cellId, fresh, simPrs, extra);
    }
    let selfNote = '';
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the butler runs the scene / E4 the criterion names itself before asking anyone
    if (sim.need === 'missing') { const ran = selfRun(cellId, fresh, sim, simPrs); sim = ran.sim; selfNote = ran.note; }
    if (sim.need === 'missing') {
      // not green — one line to the owner with the exact run and what the butler already ran (quiet for JUD: this is supply)
      r.signRefused.push({ cell: cellId, why: sim.why }); mem.appendCase(kase('sign-refused', cellId, `${sim.why} · ${selfNote} · 요청: ${sim.request}`, now));
      const to = fresh.owner ? fresh.owner.split('/')[0]! : L0;
      // JUDGE-SCENE-FROM-PR-DIFF: ONE request per cell to its owner (the hand that wrote it) — a why that only changes its numbers
      // («regression 20 → 4» · a new note) is no new event; a key from before (per-why hash) counts as already sent
      const key = `sim-request:${cellId}`;
      if (!state.sent[key] && !Object.keys(state.sent).some(k => k.startsWith(`${key}:`))) { const id = ports.post(key, to, `[판정 집사 · 시뮬/E4 영수] ${cellId}: ${sim.why}. ${selfNote} — 남은 실행: ${sim.request} · 영수가 붙으면 다음 틱에 자동 서명.`, 'request'); if (id !== null) state.sent[key] = now.toISOString(); }
      return false;
    }
    if (sim.need === 'met') evidence.push(...sim.rows);
    const decision = await assessCriterionForSign({ cellId, criterion: fresh.doneCriterion, evidence }, { decompose: ports.decomposeCriterion, judge: ports.judgeCriterion, policy: signPolicy, ...(ports.judgeModel ? { model: ports.judgeModel } : {}) });
    if (!decision.sign) return refuse(decision.why);
    // NO-AUTO-PAPER-CELLS (대표 11-29): what the sign did not verify rides on this cell's sign line — no new cell
    const notes = decision.notes.map(n => n.line);
    const semanticEvidence = ` · ${decision.semantic}${sim.need === 'met' ? ` · ${sim.note}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
    const current = ports.readCell(cellId);
    if (!current || current.status !== fresh.status || current.title !== fresh.title || current.evidence !== fresh.evidence || current.doneCriterion !== fresh.doneCriterion ||
        JSON.stringify([...ports.freshFacts(current).entries()]) !== JSON.stringify([...facts.entries()])) return refuse('판단 중 칸 또는 PR 근거 변경');
    const doneBy = fresh.owner ? fresh.owner.split('/')[0]! : doneByHint;
    const expected = { title: fresh.title ?? '', status: fresh.status, evidence: fresh.evidence ?? '', doneCriterion: fresh.doneCriterion };
    const line = `🟢 판정 집사 서명 ${now.toISOString().slice(0, 16)}Z — ${v.why}${semanticEvidence} · decidedBy judge-butler · supervisedBy ${BUTLER_SUPERVISOR}`;
    // NO-AUTO-PAPER-CELLS: no E4 line yet → ONE «E4 대기» line on this same cell (the butler attaches E4 later · no «-E4» cell)
    const wait = !isE4Cell(cellId) && !simEvidenceLine(fresh) && !hasE4Wait(fresh)
      ? e4WaitLine(e4Tried ? 'E4 실행 실패' : evidenceCommandOf({ title: fresh.title ?? '', ...(fresh.doneCriterion ? { doneCriterion: fresh.doneCriterion } : {}) }) ? 'E4 아직 안 돌림' : 'E4 증거 명령 없음(제목·완료 조건)') : null;
    const signed = `${expected.evidence ? `${expected.evidence}\n` : ''}${line}${wait ? `\n${wait}` : ''}`;
    try { ports.sign(cellId, signed, expected, { decidedBy: BUTLER_SEAT, ...(doneBy ? { doneBy } : {}), supervisedBy: BUTLER_SUPERVISOR }); }
    catch (e) { const why = e instanceof Error ? e.message : String(e); r.signRefused.push({ cell: cellId, why }); mem.appendCase(kase('sign-refused', cellId, why, now)); return false; }
    // verify node: the green must be on the ledger, written by the butler
    const after = ports.readCell(cellId);
    if (!after || after.status !== 'green' || (after.updatedBy ?? '').toUpperCase() !== BUTLER_SEAT) {
      mem.appendCase(kase('verify-failed', cellId, `after sign: ${after ? `${after.status} by ${after.updatedBy}` : 'missing'}`, now));
      const id = l0Card(`verify-failed:${cellId}:${now.toISOString().slice(0, 13)}`, cellId, `서명 검증 실패(${after ? `${after.status} by ${after.updatedBy}` : 'missing'})`);
      if (id) r.escalated.push(`verify:${cellId}#${id}`);
      return false;
    }
    state.signed[cellId] = now.toISOString(); green.add(cellId.toUpperCase()); r.signed.push(cellId);
    // JUDGE-MAIN-RED-NOT-BLOCKING ②: a scene red on main by a main baseline (not a registered xfail — that one is main's own record)
    // goes to one «main 빨강» cell, once per scene
    if (sim.need === 'met' && sim.mainRed?.length && ports.openMainRed) for (const red of sim.mainRed.filter(x => x.basis.some(b => b.startsWith('main-')))) {
      const key = `main-red:${red.scene}`;
      if (state.sent[key]) continue;
      let id: string | null = null; try { id = ports.openMainRed(red, cellId); } catch { id = null; }
      if (id) { state.sent[key] = now.toISOString(); mem.appendCase(kase('main-red', red.scene, `${red.scene} main 기존 빨강 (${red.basis.join('·')}) — ${cellId} 서명 · 칸 ${id}`, now, [`cell:${id}`, `cell:${cellId}`])); }
    }
    if (wait) r.e4.waiting++;
    state.signedFp = { ...(state.signedFp ?? {}), [cellId]: cellFingerprint(cellId, v) };
    if (state.reversed[cellId]) { delete state.reversed[cellId]; if (state.vetoFp) delete state.vetoFp[cellId]; } // new evidence lifted the veto
    mem.appendCase(kase('sign', cellId, `${v.why} · 기준: ${decision.note}${wait ? ` · ${E4_WAIT_MARK}` : ''}`, now, [...v.evidence, `cell:${cellId}`],
      { ...(doneBy ? { doneBy } : {}), criterion: decision.basis, ...(decision.model ? { model: decision.model } : {}) }));
    return true;
  };
  for (const a of plan.actions) {
    if (opts.signOnly && !((a.kind === 'sign' || a.kind === 'lesson') && a.cell === opts.signOnly)) continue;
    try {
      switch (a.kind) {
        case 'lesson': {
          state.reversed[a.cell] = now.toISOString();
          state.vetoFp = { ...(state.vetoFp ?? {}), [a.cell]: a.verdictKey ? a.fp : (state.signedFp?.[a.cell] || a.fp) };
          if (a.verdictKey) state.sent[a.verdictKey] = now.toISOString();
          mem.appendLesson({ at: now.toISOString(), cell: a.cell, text: a.text, from: 'JUD' });
          mem.appendCase(kase('lesson', a.cell, a.text, now));
          break;
        }
        case 'sign': {
          // A plan can outlive its snapshot. Stop deterministic missing prerequisites at the
          // automatic action door too, before running evidence or entering the sign executor.
          // No negative cache: repaired evidence is reconsidered on the next tick. Security
          // still follows the executor's existing escalation path; it rechecks before signing.
          const current = ports.readCell(a.cell);
          if (current?.status === 'yellow') {
            const door = judgeCell(current, ports.freshFacts(current));
            if (door.kind === 'missing') {
              r.notSigned.push({ cell: a.cell, why: door.why });
              break;
            }
          }
          if (a.e4Run && ports.runEvidence && view.version) { // opportunistic E4 first; its result never blocks the sign
            state.sent[selfRunKey('e4', a.cell, view.build)] = now.toISOString();
            const run = ports.runEvidence(a.cell, view.version);
            r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
            mem.appendCase(kase('e4-run', a.cell, `evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${a.cell}`]));
          }
          await trySign(a.cell, a.doneBy, !!a.e4Run);
          break;
        }
        case 'e4-attach': { // NO-AUTO-PAPER-CELLS: the evidence run writes its E4 line onto this same (green) cell
          if (!ports.runEvidence || !view.version) break;
          state.sent[selfRunKey('e4', a.cell, view.build)] = now.toISOString();
          const run = ports.runEvidence(a.cell, view.version);
          r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
          mem.appendCase(kase('e4-run', a.cell, `E4 대기 → evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${a.cell}`]));
          break;
        }
        case 'policy-review': {
          const id = ports.post(a.key, 'OP', `[policy review · effect withheld] ${a.cell}: ${a.why}. 확인 후 결정해 주세요.`, 'request');
          if (id) { state.sent[a.key] = now.toISOString(); r.escalated.push(`${a.cell}#${id}`); mem.appendCase(kase('escalate-cell', a.cell, a.why, now, [`msg:${id}`])); }
          break;
        }
        case 'escalate-cell': {
          const v = plan.verdicts.get(a.cell);
          const id = v?.kind === 'security' ? standSecurity(a.cell, v, a.key) : l0Card(a.key, a.cell, a.why);
          state.sent[a.key] = now.toISOString();
          if (id) { r.escalated.push(`${a.cell}#${id}`); mem.appendCase(kase('escalate-cell', a.cell, a.why, now, [`msg:${id}`])); }
          break;
        }
        case 'withdraw-escalation': {
          const escCell = a.cell;
          const esc = mem.cases(1000).filter(c => (c.kind === 'escalate-cell' || c.kind === 'standard-review' || c.kind === 'standard-veto') && c.subject === escCell).at(-1);
          const escId = esc?.refs?.find(x => x.startsWith('msg:'))?.slice(4);
          const signed = r.signed.includes(a.cell);
          const body = signed
            ? `[판정 집사] 보안 4종 올림 ${escId ? `#${escId} ` : ''}철회 → ${a.cell} 서명 완료 (규칙 ${RULES_VERSION}: 시험·픽스처·문서는 실행 코드가 아니다) — 조치 불필요`
            : `[판정 집사] 보안 4종 올림 ${escId ? `#${escId} ` : ''}철회 — ${a.cell} 는 보안 4종이 아니다(규칙 ${RULES_VERSION}). 아직 초록 아님: ${a.verdict.why} — 채워지면 자동 서명`;
          const id = ports.post(`withdraw:${a.cell}:${RULES_VERSION}`, esc?.kind === 'standard-review' ? (ownerOf(a.cell) ?? L0) : L0, body, 'info');
          if (id !== null) { delete state.sent[a.key]; mem.appendCase(kase('escalation-withdrawn', a.cell, body.slice(0, 200), now, [...(escId ? [`msg:${escId}`] : []), ...(id ? [`msg:${id}`] : [])])); }
          break;
        }
        case 'expire-holds': {
          for (const row of ports.expireHolds(BUTLER_SEAT, { merged: ports.merged, green })) { r.expired.push(row.id); mem.appendCase(kase('hold-expire', row.id, row.audit, now, [`hold:${row.id}`])); }
          break;
        }
        case 'propose-narrow': case 'escalate-hold': {
          const to = a.kind === 'propose-narrow' ? a.to : L0; // JUD-LOOP-STANDARDS hold.unanswered_to: l0
          const id = ports.post(a.key, to, a.body, 'request');
          state.sent[a.key] = now.toISOString();
          if (id) {
            (a.kind === 'propose-narrow' ? r.proposed : r.escalated).push(`${a.hold}#${id}`);
            mem.appendCase(kase(a.kind === 'propose-narrow' ? 'hold-propose' : 'hold-escalate', a.hold, a.body.slice(0, 160), now, [`hold:${a.hold}`, `msg:${id}`]));
          }
          break;
        }
        case 'notify-freed': {
          if (state.sent[a.key]) break;
          const id = ports.post(a.key, a.hand, a.body, 'info');
          state.sent[a.key] = now.toISOString(); r.freed.push(a.hand);
          mem.appendCase(kase('hand-freed', a.hand, a.body.slice(0, 120), now, [`hold:${a.hold}`, ...(id ? [`msg:${id}`] : [])]));
          break;
        }
        case 'answer-hand': {
          const signedCell = a.afterSign;
          if (signedCell && !r.signed.includes(signedCell)) { // the sign did not land → never say «signed»; JUD decides
            const why = r.signRefused.find(x => x.cell === signedCell)?.why ?? 'sign not verified';
            const id = ports.escalateHand(a.hand, L0, `${signedCell} 서명 실패(${why}) — ${L0} 판단 필요(정책 밖)`);
            if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, `sign failed: ${why}`, now, [`msg:${id}`])); }
            break;
          }
          const id = ports.answerHand(a.hand, a.text, a.owner, a.deadline, a.refs);
          if (id) { r.answered.push(a.hand.id); mem.appendCase(kase('hand-answer', `#${a.hand.id}`, a.text.slice(0, 200), now, [...a.refs, `msg:${id}`])); }
          break;
        }
        case 'escalate-hand': {
          const id = ports.escalateHand(a.hand, a.to ?? L0, a.text);
          if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, a.text.slice(0, 200), now, [`msg:${id}`])); }
          break;
        }
        case 'voice-hand': {
          const out = level === 'live' && ports.voiceHand ? await ports.voiceHand(a.hand, a.facts).catch(() => null) : null;
          if (out?.action === 'resolve') {
            const id = ports.answerHand(a.hand, out.text, out.owner, out.deadline, ['voice']);
            if (id) { r.answered.push(a.hand.id); mem.appendCase(kase('hand-answer', `#${a.hand.id}`, `voice: ${out.text.slice(0, 180)}`, now, [`msg:${id}`])); }
          } else {
            const text = out?.action === 'escalate' ? out.text : `판정 판단이 필요한 ✋ — ${a.facts}${level !== 'live' ? ` (판정 집사 ${level}: 목소리 꺼짐)` : ''}`;
            const id = ports.escalateHand(a.hand, L0, text);
            if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, text.slice(0, 200), now, [`msg:${id}`])); }
          }
          break;
        }
      }
    } catch (e) {
      mem.appendCase(kase('verify-failed', a.kind, e instanceof Error ? e.message : String(e), now));
    }
  }
  // BUTLER-SIGN-MERGED-PATCHID: every yellow cell with a merged PR that is still unsigned gets its one-line reason — in the tick
  // report each tick, and as one «not-signed» case whenever that reason changes (never a silent «signed 0 refused 0»).
  for (const c of view.cells) {
    if (c.status !== 'yellow' || r.signed.includes(c.id) || r.signRefused.some(x => x.cell === c.id)) continue;
    const v = plan.verdicts.get(c.id);
    if (!v || (v.kind === 'missing' && v.missing.length === 1 && v.missing[0] === 'merged PR')) continue; // supply, not judging
    const why = notSignedWhy(c.id, v, view, state);
    if (!why) continue;
    r.notSigned.push({ cell: c.id, why });
    const key = `not-signed:${c.id}`; const fp = new Bun.CryptoHasher('sha256').update(why).digest('hex').slice(0, 12);
    if (state.sent[key]?.endsWith(`#${fp}`)) continue;
    state.sent[key] = `${now.toISOString()}#${fp}`;
    mem.appendCase(kase('not-signed', c.id, why, now, [`cell:${c.id}`]));
  }
  // JUD-LOOP-SIGN: the judge queue (lane per cell from the verdict kind) ⊕ the human judge wake with readback
  // (graphs/policies/judge-queue.yaml · src/kit/judge-queue): a judge seat woken and not started within readback → the next one.
  const queueIn: QueueIn[] = [];
  for (const c of view.cells) {
    if (c.status !== 'yellow' || r.signed.includes(c.id)) continue;
    const v = plan.verdicts.get(c.id);
    if (!v || (v.kind === 'missing' && v.missing.length === 1 && v.missing[0] === 'merged PR')) continue;
    const refused = r.signRefused.find(x => x.cell === c.id);
    if (refused && ports.readCell(c.id)?.status !== 'yellow') continue; // another judge closed it mid-tick — not queued
    queueIn.push({ cell: c.id, reason: queueReasonFor(v.kind, { vetoed: !!state.reversed[c.id], held: namedByHold(view.holds, c.id, view.now), refused: !!refused }), why: (refused?.why ?? r.notSigned.find(x => x.cell === c.id)?.why ?? v.why).slice(0, 240) });
  }
  const qPolicy = loadJudgeQueuePolicy();
  const prior = Object.fromEntries(queueIn.filter(q => state.sent[`security:${q.cell}`]).map(q => [q.cell, { seat: BUTLER_SUPERVISOR, at: state.sent[`security:${q.cell}`]! }]));
  const qPlan = planJudgeQueue(queueIn, state.judgeQueue ?? emptyQueueLedger(), new Map(view.cells.map(c => [c.id, { updatedAt: c.updatedAt, updatedBy: c.updatedBy }] as const)), qPolicy, now, prior);
  const woke: string[] = [];
  for (const a of qPlan.actions) {
    const to = a.kind === 'wake' ? a.seat : a.to;
    const id = ports.post(a.key, to, wakeBody(a, qPolicy), a.kind === 'wake' ? qPolicy.wakeKind : 'request');
    woke.push(`${a.cell}→${to}${id !== null ? `#${id}` : ''}`);
    mem.appendCase(kase(a.kind === 'wake' ? 'jud-wake' : 'jud-wake-escalate', a.cell, `${to} · ${a.why}`.slice(0, 300), now, [`cell:${a.cell}`, ...(id !== null ? [`msg:${id}`] : [])]));
  }
  if (qPolicy.error && !state.sent['judge-queue-policy']) { state.sent['judge-queue-policy'] = now.toISOString(); mem.appendCase(kase('verify-failed', 'judge-queue', qPolicy.error, now)); }
  state.judgeQueue = qPlan.ledger;
  Object.assign(r, { queue: qPlan.rows, queueKpi: qPlan.kpi, woke });
  state.frozenLast = Object.fromEntries(plan.frozen);
  // report: one OP digest per 30 min, only when something closed or stuck
  const moved = r.signed.length + r.expired.length + r.escalated.length + r.answered.length + r.proposed.length;
  let digest: number | null = null;
  if (moved && (!state.lastDigestAt || now.getTime() - Date.parse(state.lastDigestAt) >= DIGEST_EVERY_MS)) {
    const since = state.lastDigestAt ?? new Date(now.getTime() - DIGEST_EVERY_MS).toISOString();
    const recent = mem.cases(500).filter(c => c.at > since);
    const n = (k: Case['kind']) => recent.filter(c => c.kind === k).length;
    digest = ports.post(`butler-digest:${now.toISOString().slice(0, 16)}`, 'OP',
      `[판정 집사 · 30분] 초록 ${new Set(recent.filter(c => c.kind === 'sign').map(c => c.subject)).size} · HOLD 만료 ${n('hold-expire')} · 좁히기 제안 ${n('hold-propose')} · ✋ 답 ${n('hand-answer')} · JUD 올림 ${n('hand-escalate') + n('escalate-cell') + n('hold-escalate')} · 묶인 손 ${plan.frozen.size} — eln loop butler status`, 'status');
    state.lastDigestAt = now.toISOString();
  }
  state.lastTickAt = now.toISOString();
  state.rulesVersion = RULES_VERSION;
  state.voiceTurns = mem.readState().voiceTurns; // the voice spends budget mid-tick — keep its write
  mem.writeState(state);
  return { ...r, digest };
}
