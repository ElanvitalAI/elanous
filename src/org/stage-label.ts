// Presentation only. The English titles may also name independent services.
// Never pass a rendered title to a command, message store or policy lookup.
const titles = new Map([
  ['GATE-DESK', '게이트장 (GATE-LEAD)'],
  ['REVIEW-LOOP', '리뷰장 (REVIEW-LEAD)'],
  ['JUDGE-BUTLER', '판정장 (JUDGE-LEAD)'],
  ['TRAIN-MANAGER', '착지장 (LAND-LEAD)'],
]);

/** Accept the address or the lowercase loop id at the point of rendering. */
export function stageLabel(id: string, fallback = id): string {
  return titles.get(id.toUpperCase()) ?? fallback;
}
