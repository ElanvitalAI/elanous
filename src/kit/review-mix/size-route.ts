/** The refusal line when no usable reviewer can hold the input (the PR must be split). */
export function splitSuggestion(inputBytes: number | null, largestCap: number): string {
  return `input-too-large for every selected reviewer · ${inputBytes ?? 'unknown'} bytes > largest cap ${largestCap} — split the PR (REVIEW-ROUTE-BY-PR-SIZE)`;
}
