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

// REVIEW-DELTA-RESOLVE-PRIOR (0.4.18 P0 · OP 12-17) — the prior should/edge rows a delta round judges.
// S: a delta round carried every saved edge (should) row into its own result — the reviewer was never shown them and could not
//    close them, so a fixed should came back word for word every round (#47019 r1b · #47021 r1b · #47022 r1b~d · #47044 r1c).
// C: a prompt line «해소된 지적 재출력 금지» did nothing — the carry was the tool's, not the model's.
// A: the edges are a numbered structured list (E<n> · claim · cited path) and the reviewer answers
//    `DELTA-EDGE <n>: RESOLVED|OPEN|N/A | <path:line 근거>`; only OPEN or unjudged rows are carried, RESOLVED/N/A rows close,
//    and a new finding equal to a row this round closed is that row (folded), not a new one. Edges never fail a round.
// 세 얼굴: 관측 = the review row's `deltaEdges` receipt (input · resolved · open · unjudged · invalid · folded) /
//          판단 근거 = the reviewer's DELTA-EDGE rows (evidence required) ⊕ sameDeltaWording (word-for-word, not the symbol key) /
//          수복과 인계 = an unjudged or evidence-less row carries unchanged to the next round (never silently lost).

/**
 * Same wording = the claim re-printed (case · spacing · trailing punctuation aside). Stricter than sameDeltaClaim on purpose: the
 * symbol key folds two different findings that cite one symbol (#45073 replay: two distinct `ensureInstance` musts), and a folded
 * real finding would be lost — only a word-for-word re-print of a closed row is folded into it.
 */
export function sameDeltaWording(a: string, b: string): boolean {
  const norm = (t: string) => findingClaim(t).toLowerCase().replace(/\s+/gu, ' ').replace(/[\s.。!?]+$/u, '').trim();
  return norm(a) === norm(b) && norm(a).length > 0;
}

/** The saved round's open edge rows in a stable order (one row per claim) — the numbering the prompt and the parser share. */
export function deltaPriorEdges(findings: ReadonlyArray<{ text?: unknown; class?: unknown; fixed?: unknown }> | undefined,
  skip: (text: string) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const f of findings ?? []) {
    if (!f || f.class !== 'edge' || f.fixed === true || typeof f.text !== 'string' || !f.text.trim() || skip(f.text)) continue;
    if (out.some((t) => sameDeltaWording(t, f.text as string))) continue;
    out.push(f.text);
  }
  return out;
}

export type DeltaEdgeStatus = 'resolved' | 'open' | 'n/a';
export interface DeltaEdgeAssessment {
  /** One entry per judged edge row (index = 1-based E number). */
  readonly judged: ReadonlyArray<{ n: number; finding: string; status: DeltaEdgeStatus; evidence: string }>;
  /** Malformed rows: out of range · duplicate · no evidence. The row stays carried. */
  readonly invalid: ReadonlyArray<{ n: number; raw: string }>;
}

/**
 * A usable 근거 names a file the reader can open: `path.ext:line`, or `path.ext §n` for a doc section. A bare word («x», «done»),
 * a backticked word (`x`) or a section with no file (`§6`) is not evidence — the row is invalid and the edge carries (#47052 r1d).
 */
export function deltaEdgeEvidenceCites(evidence: string): boolean {
  return /[\w./@-]+\.[A-Za-z0-9]+:\d+/u.test(evidence) || /[\w./@-]+\.[A-Za-z0-9]+\s*§\s*\d/u.test(evidence);
}

/**
 * Parse `DELTA-EDGE <n>: RESOLVED|OPEN|N/A | <근거>` rows (FIXED = RESOLVED · STILL-OPEN = OPEN). Every status needs a citing 근거.
 * A number is judged only when it has exactly one row and that row is valid. Any invalid row naming n (unknown status · no citing
 * 근거) or a second row for n — in any order — leaves n unjudged (carried) and every row of n is counted invalid.
 */
export function assessDeltaEdges(requirements: readonly string[] | undefined, edges: readonly string[]): DeltaEdgeAssessment {
  const rows = new Map<number, Array<{ ok: boolean; status?: DeltaEdgeStatus; evidence: string; raw: string }>>();
  const invalid: Array<{ n: number; raw: string }> = [];
  for (const item of requirements ?? []) {
    const raw = item.trim();
    if (!/^DELTA-EDGE\b/i.test(raw)) continue;
    const m = /^DELTA-EDGE\s+E?(\d+)\s*:\s*(RESOLVED|FIXED|OPEN|STILL-OPEN|N\/A)(?:\s*[|—]\s*(.*?))?\s*$/i.exec(raw);
    const n = Number(m?.[1] ?? /^DELTA-EDGE\s+E?(\d+)/i.exec(raw)?.[1] ?? 0);
    if (n < 1 || n > edges.length) { invalid.push({ n, raw }); continue; }
    const word = m?.[2]?.toUpperCase();
    const status: DeltaEdgeStatus | undefined = !word ? undefined
      : word === 'OPEN' || word === 'STILL-OPEN' ? 'open' : word === 'N/A' ? 'n/a' : 'resolved';
    const evidence = (m?.[3] ?? '').trim();
    rows.set(n, [...(rows.get(n) ?? []), { ok: !!status && deltaEdgeEvidenceCites(evidence), status, evidence, raw }]);
  }
  const judged: Array<{ n: number; finding: string; status: DeltaEdgeStatus; evidence: string }> = [];
  for (const [n, answers] of [...rows].sort((a, b) => a[0] - b[0])) {
    if (answers.length !== 1 || !answers[0]!.ok) { for (const a of answers) invalid.push({ n, raw: a.raw }); continue; }
    judged.push({ n, finding: edges[n - 1]!, status: answers[0]!.status!, evidence: answers[0]!.evidence });
  }
  return { judged, invalid };
}
