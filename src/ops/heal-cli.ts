import { join } from 'node:path';
import { resolveSeatStateRoot } from '../loops/msg-wake.js';
import { addItem, listChecklist } from '../release-loop/checklist.js';
import { executeHealAction } from './heal-actions.js';
import { loadHealCard } from './heal-card.js';
import { runHealCard } from './heal-runner.js';
import { boardVersion } from '../release-loop/board-version.js';

/** RELEASE-LINE-SINGLE-SOURCE: improvement cells open on the board hands work on now (was a literal 0.3.33 — a closed board). */
export const healImprovementVersion = (): string => boardVersion();

/** Product CLI path: card lookup → bounded built-in actions → ledger → third-hit card improvement. */
export async function runOpsHeal(signal: string): Promise<number> {
  try {
    const root = resolveSeatStateRoot();
    const card = loadHealCard(root, signal);
    const result = await runHealCard(card, {
      ledgerDir: join(root, 'OPS'),
      execute: (action, args) => executeHealAction(root, action, args),
      openImprovement: (repeatedSignal) => {
        const id = `HEAL-CARD-IMPROVE-${repeatedSignal.toUpperCase()}`;
        const version = healImprovementVersion();
        if (listChecklist(version).items.some((item) => item.id === id)) return;
        addItem(version, {
          id, title: `TB card improvement after three ${repeatedSignal} signals`, owner: card.owner,
          priority: 'P1', dispatchKind: 'ops',
          body: `The signal ${repeatedSignal} came a third time after the steps of its card had run: ${card.escalate.message}`,
          doneCriterion: `The card of ${repeatedSignal} ends the cause: after its steps the signal does not come again.`,
          doneProof: { universe: 'ops-synthetic', command: `eln ops heal ${repeatedSignal}` },
          origin: { by: 'generator', generator: 'heal', purpose: 'work' },
        });
      },
    });
    console.log(JSON.stringify(result));
    return result.outcome === 'ready' ? 0 : 2;
  } catch (error) {
    console.error(`ops heal: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
