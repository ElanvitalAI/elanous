// NO-AUTO-PAPER-CELLS ① (OP 11-30 06:2x · 대표 11-29 «과한 리뷰 지적 리젝 후 머지 · 보안4 실결함만») — the ONE judgment of «is this
// cited must gap a real defect that blocks?», called by the sign decision (sign-decision.ts) that BOTH the judge butler and the
// dev-review post-impl use. A gap blocks only when the PR it cites is in a same-PR-fix class:
//   security-4 — the judge's own path table (src/judge-butler/done-when.ts security4Hits · graphs/policies/security4-paths.yaml)
//                ⊕ Terra security findings on the PR
//   data-loss · money — path regexes in graphs/policies/judging.yaml `same_pr_fix` («정규식 · 후속»: no file-class ledger or
//                ownership table exists to read instead — the security-4 table is the same shape)
// Everything else is a rejected finding: one line on the sign line, never a refusal, never a cell.
import { security4Hits } from '../../judge-butler/done-when.js';

export type SamePrFixClass = 'security-4' | 'data-loss' | 'money';
export interface SamePrFixPolicy { readonly dataLoss: readonly string[]; readonly money: readonly string[] }
export const DEFAULT_SAME_PR_FIX: SamePrFixPolicy = {
  dataLoss: ['(^|/)migrations?/', 'src/release-loop/checklist[^/]*\\.ts$', 'src/msg/msg-store[^/]*\\.ts$', '(^|/)[^/]*(ledger|store)[^/]*\\.ts$'],
  money: ['(^|/)(billing|payments?|credits?|pricing|metering|topup)[^/]*(/|\\.ts$)'],
};

/** The classes of one PR from its own facts (changed files ⊕ Terra security findings). Pure. */
export function samePrFixClasses(files: readonly string[], securityFindings: number, policy: SamePrFixPolicy = DEFAULT_SAME_PR_FIX): SamePrFixClass[] {
  const any = (res: readonly string[]) => files.some(f => res.some(r => { try { return new RegExp(r, 'u').test(f); } catch { return false; } }));
  const out: SamePrFixClass[] = [];
  if (securityFindings > 0 || security4Hits(files).length > 0) out.push('security-4');
  if (any(policy.dataLoss)) out.push('data-loss');
  if (any(policy.money)) out.push('money');
  return out;
}

/** The classes of the evidence rows a finding cites — rows are the PR facts JSON both callers build («PR-<n>» = JSON of the facts). */
export function citedPrClasses(evidence: ReadonlyArray<{ id: string; text: string }>, ids: readonly string[], policy: SamePrFixPolicy = DEFAULT_SAME_PR_FIX): SamePrFixClass[] {
  const files: string[] = []; let findings = 0;
  for (const e of evidence) {
    if (!ids.includes(e.id)) continue;
    let f: unknown; try { f = JSON.parse(e.text); } catch { continue; }
    if (!f || typeof f !== 'object') continue;
    const r = f as { files?: unknown; securityFindings?: unknown };
    if (Array.isArray(r.files)) files.push(...r.files.filter((x): x is string => typeof x === 'string'));
    if (Array.isArray(r.securityFindings)) findings += r.securityFindings.length;
  }
  return samePrFixClasses(files, findings, policy);
}
