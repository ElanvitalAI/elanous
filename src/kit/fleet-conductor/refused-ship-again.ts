// REFUSED-REPAIR-ASKED-AGAIN (12-23 15:21~16:37Z: 17 finished repairs were refused by a rule that was wrong. The rule was mended, but the work stayed
// thrown away and the next body began from nothing). S: the ledger keeps what a refused repair needs to go out: its batch, the head it began from
// and the commit it made. Q: who asks again once the rule is another one? A: the read node, for each refused commit once, in the rounds of an
// installation newer than the refusal, two in a round. The ship node then decides by the rules of today, with every check it makes for a new
// repair: the pull request is open, its head is the same, nobody else owns it.
// Observation: `refused-repairs-asked-again`, then `hq-shipped` or `repair-stays-heavy`. Decision: the ship node. Recovery: refused again = the
// heavier body, as before.
import type { GoalRow, Ledger } from './graph-nodes.js';
import { NOT_FOR_LIGHT, repairPin } from './light-repair.js';

/** The two rules that were mended: a test that asks for less, and a file of security, money or a customer's PC. Conflict markers are no such rule. */
const MENDED = new RegExp(`^${NOT_FOR_LIGHT}: (?:what a test|a test that is gone|security, money)`);
const PER_ROUND = 2;

/** `lane` = the text of the landing line, null = it could not be read. A pull request that stands there or is being checked is asked about later. */
export function askRefusedShipsAgain(l: Ledger, installedAt: string | null, lane: string | null): string[] {
  if (!installedAt || lane === null) return [];
  const again: string[] = [];
  for (const g of Object.values(l.goals) as GoalRow[]) {
    if (again.length >= PER_ROUND) break;
    if (!['verified', 'routed'].includes(g.status) || g.ship || !MENDED.test(g.refused?.why ?? g.why ?? '') || (g.refused?.at ?? '') >= installedAt) continue;
    const b = l.batches[g.batch ?? ''], pr = b?.gatewayRepair?.pr, pin = repairPin(g.summary ?? '', false), branch = /CAPSULE_SHIP \S+ branch=(\S+) head=/.exec(g.summary ?? '')?.[1];
    if (!b || !pr || b.gateway || !pin || !branch || g.askedAgain === pin.tip) continue;
    if (new RegExp(`^\\s*${pr}\\s*\\|`, 'm').test(lane) || ['queued', 'running', 'pass'].includes(l.pregates[String(pr)]?.state ?? '')) continue;
    g.askedAgain = pin.tip; g.status = 'ship'; g.ship = { host: b.host, branch, tries: 0 };
    g.attempts = Math.max(0, g.attempts - 1);   // the refusal counted one; if it is refused again it counts again
    again.push(g.id);
  }
  return again;
}
