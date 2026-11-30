// LOOP-TAB-PARITY ⓓ 말투 (대표 11-30 10:2x «탭과 루프의 갭도 계속 좁혀라» · 운영 우편은 한국어) — the ONE render a loop agent's mail body
// passes before it leaves (the v2 mail port · the own-inbox reply · the loop ✋ SLA forward). Pure.
//
// S: measured 11-30 (seat-state/OP/evidence/20261130/LOOP-TAB-PARITY.md ⓓ): tabs write one line with an id (TC 1813/2160 with an id);
//    loop agents wrote three-line bodies (STEWARD-MAIL 57/58 multi-line) with almost no evidence id (STEWARD-MAIL 1/58 ·
//    SUPERVISOR-AUDITOR 2/28) and GUARDIAN's ✋ SLA forward was an English template («… has no ✋ responder — no outcome in 10m»).
// C: the body text is the agent's (the voice · the body's line) — the render never rewrites words, it only folds lines and adds the
//    evidence id the caller already holds (refs · the provenance key).
// A: `loopVoiceLine(body, refs)` = lines folded to « · » · one line ≤ max · when the body names no id (`#n` · `msg:` · `pr:` · `bus:` ·
//    `K-n` · `H-n` · `근거`), « · 근거 <first ref>» is appended.
//
// 세 얼굴: 관측 = the mail body itself (the parity measure counts one-line ⊕ id) / 판단 근거 = refs the caller passes (never parsed
//   from free text beyond «is an id already there») / 수복과 인계 = no refs → the line goes out without a 근거 (never blocks a post).

/** One mail line at most this long (tabs average 287–559 chars · LOOP-TAB-PARITY ⓓ · a body card may list a few items). */
export const LOOP_VOICE_LINE_MAX = 1_200; // not-policy: a display bound

const ID_TOKEN = /(?:#\d+|\bmsg:\d+|\bmail:\d+|\bpr:\d+|\bbus:[\w-]+|\bK-\d+|\bH-\d+|근거)/u;

/** Does the text already carry an evidence id? Pure. */
export function hasEvidenceId(text: string): boolean { return ID_TOKEN.test(text); }

/** Fold lines to one, cap the length, append `근거 <ref>` when no id is named. Pure. */
export function loopVoiceLine(body: string, refs: readonly string[] = [], max = LOOP_VOICE_LINE_MAX): string {
  const line = body.trim().replace(/\s*\n+\s*/gu, ' · ').replace(/[ \t]+/gu, ' ').trim() || '(빈 본문)';
  const ref = refs.map(r => r.trim()).find(Boolean);
  const cite = !hasEvidenceId(line) && ref ? ` · 근거 ${ref.slice(0, 120)}` : '';
  const room = max - cite.length;
  return `${line.length <= room ? line : `${line.slice(0, Math.max(1, room - 1))}…`}${cite}`;
}
