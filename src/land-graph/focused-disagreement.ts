import type { Receipt } from './land-graph.js';
import { preexistingOnly } from './receipt-rules.js';
import { redVerdict, TIMEOUT_EXIT, TSC_STEP } from './red-receipt.js';

/** A carried GREEN can witness a conflict, but cannot identify a faulty host.
 * Only a later, covering measurement on the failed host or its designated retry clears it. */
export function focusedDisagreement(greens: readonly Receipt[], reds: readonly Receipt[],
  otherWitness: (red: Receipt) => string | undefined) {
  const recovered: Receipt[] = [];
  for (const red of reds) {
    if (!red.host || !red.red?.failed.length) continue;
    const focused = redVerdict(red)?.kind === 'focused-only'
      && red.red.failed.some(step => step.name === 'focused' && step.exit !== TIMEOUT_EXIT);
    const checks = red.red.failed.map(s => s.name);
    if (!focused && !red.red.failed.every(s => s.exit !== TIMEOUT_EXIT &&
      (s.name === TSC_STEP || s.name === 'ratchet' || s.name === 'rules-and-ratchets'))) continue;
    const covers = (g: Receipt) => focused
      ? g.focusedExit === 0 && g.focused.length > 0 && red.focused.every(file => g.focused.includes(file))
      : checks.every(name => g.passedSteps?.includes(name));
    const same = greens.filter(g => g.head === red.head && !g.reusedFrom && g.host);
    const peer = same.find(g => g.host !== red.host && (focused || covers(g)));
    const witness = peer?.host ?? (focused && !preexistingOnly(red.focusedBaseline) ? otherWitness(red) : undefined);
    if (!witness) continue;
    const pass = same.find(g => (g.host === red.host || (!g.inferredHost && g.retryOfHost === red.host && !preexistingOnly(g.focusedBaseline)))
      && g.mtimeMs !== undefined && red.mtimeMs !== undefined && g.mtimeMs > red.mtimeMs && covers(g));
    if (!pass) return { conflict: { ...red, disagreeingGreenHost: witness, hostDisagreement: !!peer && !peer.inferredHost && !red.inferredHost }, recovered };
    recovered.push(pass);
  }
  return { recovered };
}
