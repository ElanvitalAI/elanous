/** E1's PR parser: the PR numbers a cell's evidence cites (narrowed to merge-sha-bound lines when several), and the sha-bound subset. */
export function checklistEvidencePrRefs(evidence: string): { prRefs: string[]; shaBoundPrRefs: string[]; explicitPrRefs: string[] } {
  // OP #105708 파서 수리: E1 PR 인용은 명시적 꼴만 — «PR #N» · «pull/N» · 착지 커밋 «(#N)». 맨 «#N» 토큰(좌석 우편 번호 등)은 PR이 아니다.
  const prRefPatterns = [/\bPR\s*#(\d{1,8})\b/giu, /\bpull\/(\d{1,8})\b/gu, /(?:^|\s)\(#(\d{1,8})\)/gu];
  const explicitPrRefs = [...new Set(prRefPatterns.flatMap((pattern) => [...evidence.matchAll(pattern)].map((match) => match[1]!)))];
  // OP #99234 파서 수리(보존): 명시 PR 인용이 여럿이면 «40자 merge sha 가 같은 줄에 결속된 PR» 로만 좁힌다 — 수리 PR 의 12자 단축 sha 만 있는 줄은 후보가 아니다.
  const prRefLinePatternEarly = (prRef: string) => new RegExp(`(?:\\bPR\\s*#${prRef}\\b|\\bpull\\/${prRef}\\b|(?:^|[^0-9])\\(#${prRef}\\))`, 'iu');
  const shaBoundPrRefs = explicitPrRefs.filter((ref) => evidence.split(/\r?\n/u).some((line) => prRefLinePatternEarly(ref).test(line) && /\b[a-f0-9]{40}\b/u.test(line)));
  const prRefs = explicitPrRefs.length > 1 && shaBoundPrRefs.length >= 1 ? shaBoundPrRefs : explicitPrRefs;
  return { prRefs, shaBoundPrRefs, explicitPrRefs };
}
