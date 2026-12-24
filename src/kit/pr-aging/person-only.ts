/** A pull request that a person closes or repairs: its title or a label says so, or it changes a money path (pr-aging.yaml `person_words`,
 *  judging.yaml `same_pr_fix`). The triage and the repair of quiet branches ask the same question. */
export const personOnly = (p: { readonly title: string; readonly labels: readonly string[]; readonly files?: readonly string[] | null }, by: { readonly words: readonly string[]; readonly money: readonly RegExp[] }): boolean =>
  [p.title, ...p.labels].some(t => by.words.some(w => t.toLowerCase().includes(w.toLowerCase()))) || (p.files ?? []).some(f => by.money.some(r => r.test(f)));
