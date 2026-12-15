// Pregate RED → the stage that failed (kit/failure-class · the run lane's sibling run.ts). The pregate SUMMARY format belongs to the
// gate; the doctor and any other reader name the failed stage through this one parser.
/** RUN-DOCTOR-RED-STAGE-EXIT (12-14 · 24h RED 625 중 317 이 «ratchet:0-red/ratchet:1-red 분류 밖»): the light pregate SUMMARY lists
 *  EVERY stage it ran as «name:exit» (diff-check:0 · focused:1 · changed-tsc:1 · ratchet:0) and does not stop at the first failure, so
 *  «the last stage = the failed stage» named a PASSING ratchet as the cause and the last step's exit hid a 124 timeout (no L5 retry).
 *  The failed stage = the first non-zero «name:exit» entry (its exit is the stage's) · every entry 0 on a RED = the receipt's own
 *  `failure` when it names a stage (MAIN_MERGE_CONFLICT → merge-main · anything else → '' = unknown, never a passing stage) · plain names (the full pregate stops at the failure) keep the last one ⊕ the receipt's exit. */
export function pregateFailedStage(stages: readonly string[], facts: { readonly exit: number | null; readonly failure: string | null }): { stage: string; exit: number | null } {
  const parsed = stages.map(s => /^(.+):(-?\d+)$/u.exec(s));
  if (!stages.length || parsed.some(m => !m)) return { stage: stages.at(-1) ?? '', exit: facts.exit };
  const bad = parsed.find(m => Number(m![2]) !== 0);
  if (bad) return { stage: bad[1]!, exit: Number(bad[2]) };
  // every stage passed yet the receipt is RED: the receipt's own failure names the cause — never a stage that passed (review r1)
  const named = facts.failure?.replace(/_RED$/u, '') ?? '';
  if (/^[a-z][a-z-]*$/u.test(named)) return { stage: named, exit: null };
  if (/^MAIN_MERGE_CONFLICT\b/u.test(named)) return { stage: 'merge-main', exit: null };
  return { stage: '', exit: null };   // unknown cause → «분류 밖 · 원문 확인» with the receipt's failure kept, not a passing stage
}
