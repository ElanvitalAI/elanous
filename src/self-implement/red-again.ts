// SAME-RED-TEST-TWICE: the brain that repaired a test and broke it again, or left it red through two repairs, is not asked a third time.
// Its work is saved and the fleet goes on from it with another brain (kit/fleet-conductor/cut-body.ts). 12-23: the first goal of the
// graph spent its fourth repair on two tests it had already repaired in the first one.
// 세 얼굴: 관측 = `gate-red-again` in the run ledger · 판단 근거 = the failing tests of every gate of this run · 수복과 인계 = the saved work and this line.
import type { GateTestFailure } from './gate-baseline.js';
import type { RoundSummaryEntry } from './round-summary-card.js';

/** The tests this run broke at one gate · [] = none · null = the gate did not say, for example when types were wrong and no test ran. */
export function redTests(gate: { passed: boolean; deferredToLand?: true; baselineFailures?: readonly GateTestFailure[] }): readonly string[] | null {
  if (gate.passed) return gate.deferredToLand ? null : [];
  return gate.baselineFailures?.filter(f => f.attribution === 'introduced').map(f => `${f.name} (${f.file ?? 'file unknown'})`) ?? null;
}

/** The test that is red now although this run has already repaired it once, or tried to twice. */
export function redAgain(gates: readonly (readonly string[] | null)[]): string | null {
  const known = gates.flatMap(g => g ? [g] : []);
  return known.at(-1)?.find(test => {
    const red = known.flatMap((g, i) => g.includes(test) ? [i] : []);
    return red.length > 2 || (red.length === 2 && red[1]! - red[0]! > 1);
  }) ?? null;
}

/** Why this run went back to work, round by round, for the one who supervises it from outside. */
export const returnsLine = (rounds: readonly RoundSummaryEntry[]): string =>
  `returned ${rounds.length} times: ${rounds.map(r => `${r.round + 1} ${r.kind}${r.failedIds?.length ? ` (${r.failedIds.slice(0, 3).join(', ')}${r.failedIds.length > 3 ? `, ${r.failedIds.length - 3} more` : ''})` : ''}`).join(' · ')}`;
