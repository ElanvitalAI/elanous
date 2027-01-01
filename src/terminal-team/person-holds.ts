// TERMINAL-TEAM — whether the person has a member's terminal in hand when the team is stopped. Then it is left as it is.
// In hand = it was used within the last minute, or text stands in it that is not sent. An answer to a permission question is no use:
// whoever said «yes, run it» and then presses «Stop» wants it to stop. What cannot be read counts as text.
import { paneStatus } from '../agent-terminal/pane-status.js';
import { boxOf } from '../terminal-hand/box.js';
import { frontProgram } from '../terminal-hand/front.js';
import { personKeys } from '../terminal-hand/person-keys.js';
import type { Member, Tile } from './member.js';
import { TEAM_POLICY } from './policy.js';

/** Tells the keys that answered a question from all others: the ones that came while a question was open are its answer. */
export class PersonUse {
  private seen = 0;
  private question = false;
  private last = 0;
  /** At every look: is a permission question open now? */
  look(tile: Tile, question: boolean): void { this.usedAt(tile); this.question = question; }
  /** When the person last used the terminal, answers left out. 0 = never. */
  usedAt(tile: Tile): number {
    const { at } = personKeys(tile);
    if (at > this.seen) { this.seen = at; if (!this.question) this.last = at; }
    return this.last;
  }
}

export async function personHolds({ opened, plan, use }: Pick<Member, 'opened' | 'plan' | 'use'>, front: typeof frontProgram = frontProgram): Promise<boolean> {
  if (!opened?.tile.isAlive) return false;
  const { tile } = opened, keys = personKeys(tile), used = use.usedAt(tile);
  if (keys.at === 0) return false; // nobody has pressed a key there
  if (Date.now() - used < TEAM_POLICY.person_used_s * 1_000) return true;
  const program = await front(tile.shellPid, plan.agent).catch(() => 'unknown' as const);
  if (program === 'shell') return keys.unsent;
  if (program !== plan.agent) return true;
  const cells = await tile.cellsNow().catch(() => null);
  if (!cells) return true;
  const box = boxOf(cells, plan.agent);
  if (box.state !== 'unknown') {
    const asks = (): boolean => paneStatus({ pane: '', alive: true, exited: false, screen: cells.rows.map((row) => row.text).join('\n'), lastOutputAt: undefined, now: 0, kind: plan.agent }).waitsFor === 'approval';
    // A menu is drawn where the box was and reads as text. Where only questions were answered, the next question holds nothing of the person.
    return box.state === 'text' && !(used === 0 && asks());
  }
  return true;
}
