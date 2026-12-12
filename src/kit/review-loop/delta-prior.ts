// REVIEW-MUSTFIX-INFLATION (0.4.13 P0 · owner REVIEW-LOOP · OP 12-12) — the prior-must list a delta review round assesses.
// S: a delta round asks the reviewer to judge every prior must (`DELTA-FINDING <n>: FIXED|OPEN`).
// C: the same finding was carried again every round (an OPEN carry re-wrapped «앞 지적(…): 앞 지적(…): …» ⊕ a [NEW-…] re-raise),
//    12-11 #45340 mustFix 6 → 12 → 18 · 12-12 #45534 3 → 13; the reviewer could not judge them all → delta-assessment-incomplete.
// A: one row per claim (findingClaim ⊕ reviewFindingKey) · a claim FIXED in an earlier round of the PR is dropped · security-4 rows first
//    and always shown · at most `max_findings` rows shown, the rest carried unassessed (never lost).
// 세 얼굴: 관측 = the review row's `deltaPrior` receipt (input · shown · merged · droppedFixed · carried) /
//          판단 근거 = graphs/policies/review-inter-round.yaml `delta_prior` ⊕ facts.same_overlap ⊕ classes.security4 /
//          수복과 인계 = unjudged rows carry to the next delta round; an unjudged security-4 row fails the round (must be judged).
import { reviewFindingKey } from '../../agent-substrate/review-finding-key.js';
import { classifyFinding, findingClaim, type InterRoundPolicy } from './inter-round.js';

/**
 * Same claim = the same reviewFindingKey after the carry wrapping is stripped (findingClaim: «앞 지적(…):» · «[NEW-…]» · «— 근거» tail).
 * Exact on purpose: two distinct musts of one review («Prior finding one» / «… two») are never folded by word overlap — a reworded
 * re-raise that slips through is bounded by `max_findings`, a wrongly folded real finding would be lost.
 */
export function sameDeltaClaim(a: string, b: string): boolean {
  return reviewFindingKey(findingClaim(a)).key === reviewFindingKey(findingClaim(b)).key;
}

export interface DeltaPriorRow {
  /** The text shown to the reviewer and carried: the claim ⊕ its latest evidence line (no nested «앞 지적» prefixes). */
  readonly text: string;
  readonly security4: boolean;
}

export interface DeltaPriorConsolidation {
  /** Rows the reviewer judges this round (security-4 first). */
  readonly shown: readonly DeltaPriorRow[];
  /** Rows over the cap — carried unassessed to the next round. */
  readonly carried: readonly DeltaPriorRow[];
  readonly receipt: { input: number; shown: number; merged: number; droppedFixed: number; carried: number; maxFindings: number };
}

/** The latest `— 근거: …` line of a carried finding (the newest evidence), if any. */
function latestEvidence(text: string): string | undefined {
  const parts = text.split(/—\s*근거\s*:\s*/u);
  return parts.length > 1 ? parts[parts.length - 1]!.trim() || undefined : undefined;
}

export function deltaPriorRowText(finding: string): string {
  const claim = findingClaim(finding);
  const evidence = latestEvidence(finding);
  return evidence ? `${claim} — 근거: ${evidence}` : claim;
}

/**
 * Consolidate the previous round's must list into the rows a delta round shows.
 * `fixed` = findings judged FIXED in earlier rounds of this PR; `securityTexts` = the saved review's security findings.
 */
export function consolidateDeltaPrior(
  mustFix: readonly string[],
  policy: InterRoundPolicy,
  opts: { fixed?: readonly string[]; securityTexts?: readonly string[] } = {},
): DeltaPriorConsolidation {
  const maxFindings = policy.deltaPrior?.maxFindings ?? Number.MAX_SAFE_INTEGER;
  const isSecurity = (text: string) => classifyFinding(text, policy).class === 'security4'
    || (opts.securityTexts ?? []).some((s) => sameDeltaClaim(s, text));
  const rows: Array<DeltaPriorRow & { claim: string }> = [];
  let merged = 0;
  let droppedFixed = 0;
  for (const finding of mustFix) {
    const claim = findingClaim(finding);
    if (!claim) continue;
    const security4 = isSecurity(finding);
    const same = rows.find((row) => sameDeltaClaim(row.claim, claim));
    if (same) {
      merged += 1;
      // Keep the newest evidence line of the merged claim (the later carry is the fresher one).
      const evidence = latestEvidence(finding);
      if (evidence) Object.assign(same, { text: `${same.claim} — 근거: ${evidence}` });
      if (security4 && !same.security4) Object.assign(same, { security4: true });
      continue;
    }
    // A claim FIXED in an earlier round is not judged again (a real reopen comes back as a new must · loop breaker counts it).
    // Security-4 rows are never dropped this way.
    if (!security4 && (opts.fixed ?? []).some((f) => sameDeltaClaim(f, claim))) { droppedFixed += 1; continue; }
    rows.push({ claim, text: deltaPriorRowText(finding), security4 });
  }
  const ordered = [...rows.filter((r) => r.security4), ...rows.filter((r) => !r.security4)];
  const shown: DeltaPriorRow[] = [];
  const carried: DeltaPriorRow[] = [];
  for (const row of ordered) {
    const out = { text: row.text, security4: row.security4 };
    if (row.security4 || shown.length < maxFindings) shown.push(out);
    else carried.push(out);
  }
  return { shown, carried, receipt: { input: mustFix.length, shown: shown.length, merged, droppedFixed, carried: carried.length,
    maxFindings: policy.deltaPrior?.maxFindings ?? 0 } };
}
