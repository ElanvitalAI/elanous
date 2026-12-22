import type { LandReceipt, TrainPorts } from './body.js';
import { FAST_CHECKS } from './fast-lane.js';
import type { Car } from './plan.js';

/** LAND-SYSTEM-SHARE: one writer per PR while the hand line is still open. Both lines read the same ledger value and split on the
 *  PR number, so neither needs a lease on the other. 0 = the system only records its verdict · 100 = the hand line is off. */
export const SHARE_KEY = 'land-train.yaml#system_share_pct';
export const systemOwns = (pr: number, sharePct: number): boolean => pr % 100 < sharePct;

/** The only door from a passing check to a merge. A PR of the hand line gets a `train.shadow-verdict` row and is never landed. */
export async function landOwned(ports: Pick<TrainPorts, 'land' | 'ledger' | 'systemSharePct' | 'headVerdict'>, ...args: Parameters<TrainPorts['land']>): Promise<Awaited<ReturnType<TrainPorts['land']>> & { shadow?: boolean; unproven?: boolean }> {
  const [car, receipt, , , drill] = args as [Car, LandReceipt, unknown, unknown, unknown];
  // LAND-VERDICT-ROW (#49852 landed on 12-22 while its row was RED: someone listed it as green): the caller's word is not evidence.
  const verdict = !drill && receipt.checks === FAST_CHECKS ? ports.headVerdict?.(car) ?? 'green' : 'green';
  if (verdict !== 'green') {
    ports.ledger({ event: 'train.verdict-refused', pr: car.pr, head: car.head, verdict });
    return { landed: false, held: true, unproven: true, detail: `cheap-check row for ${car.head.slice(0, 12)} is ${verdict}` };
  }
  const share = drill || !ports.systemSharePct ? 100 : ports.systemSharePct();
  if (systemOwns(car.pr, share)) return ports.land(...args);
  ports.ledger({ event: 'train.shadow-verdict', pr: car.pr, head: car.head, main: receipt.main, commit: receipt.commit, checks: receipt.checks, verdict: 'green', sharePct: share });
  return { landed: false, held: true, shadow: true, detail: `${SHADOW_WHY} (system share ${share}%)` };
}
export const SHADOW_WHY = 'shadow: the hand line lands this PR';
/** A judged head waits for a new head, or for the share to reach it. It is not measured again on every backoff. */
export const shadowWakes = (why: string, pr: number, sharePct: number): boolean => why.startsWith(SHADOW_WHY) && systemOwns(pr, sharePct);
