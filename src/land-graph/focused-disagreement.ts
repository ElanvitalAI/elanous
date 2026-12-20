import type { Receipt } from './land-graph.js';
import { preexistingOnly } from './receipt-rules.js';
import { redVerdict, TIMEOUT_EXIT } from './red-receipt.js';

type Evidence = Receipt & { readonly mtimeMs?: number };

/** Judge all focused failures before choosing a local raw. A carried GREEN can witness
 * a disagreement, but only a later measurement on the failing host and head clears it. */
export function focusedDisagreement(greens: readonly Evidence[], reds: readonly Evidence[],
  otherWitness: (red: Evidence) => string | undefined) {
  const recovered: Evidence[] = [];
  for (const red of reds) {
    if (!red.host || redVerdict(red)?.kind !== 'focused-only' || preexistingOnly(red.focusedBaseline)
      || !red.red?.failed.some(step => step.name === 'focused' && step.exit !== TIMEOUT_EXIT)) continue;
    const witness = greens.find(g => g.head === red.head && g.host && g.host !== red.host)?.host ?? otherWitness(red);
    if (!witness) continue;
    const pass = greens.find(g => g.head === red.head && !g.reusedFrom && g.host === red.host
      && g.mtimeMs !== undefined && red.mtimeMs !== undefined && g.mtimeMs > red.mtimeMs
      && g.focusedExit === 0 && g.focused.length && red.focused.every(file => g.focused.includes(file)));
    if (!pass) return { conflict: { ...red, disagreeingGreenHost: witness }, recovered };
    recovered.push(pass);
  }
  return { recovered };
}
