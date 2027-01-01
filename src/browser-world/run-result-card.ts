// Browser completion receipts → the shared chat card and its existing draft actions.
// Observe: actor-scoped receipts. Judge: completion must be last and every step OK.
// Repair: a blocked card asks for completion/retry and keeps all promotion doors closed.
import { OUTPUT_CARD_KIND, defaultReplayLink, outputCardButtons, type OutputCard } from '../rtcu/output-first-card.js';
import { REPLAY_LABEL } from '../rtcu/output-card-types.js';
import { BROWSER_RUN_COMPLETE, type StepLedger } from './receipts.js';

export function browserRunResultCard(ledger: StepLedger, run: string, actorId: string): OutputCard {
  const receipts = ledger.list({ run }).filter(step => step.actorId === actorId).reverse();
  const steps = receipts.filter(step => step.action !== BROWSER_RUN_COMPLETE);
  const last = receipts.at(-1);
  const complete = last?.action === BROWSER_RUN_COMPLETE && last?.status === 'ok' && last?.resultOnPage !== false;
  const done = complete && steps.length > 0 && steps.every(step => step.status === 'ok');
  const status = done ? 'done' : 'needs-human';
  return {
    kind: OUTPUT_CARD_KIND,
    ref: { graph: 'browser', run, node: actorId },
    buttons: outputCardButtons(run, status),
    irreversible: [], status, title: `Browser run ${run}`, app: 'Browser',
    result: done ? `Completed ${steps.length} browser steps.` : 'Browser run needs your help.',
    evidence: { mode: 'live', steps: steps.filter(step => step.status === 'ok').length,
      frameHashes: [], stopReason: done ? 'completed' : 'incomplete',
      startedAt: receipts[0]?.at ?? null, endedAt: complete ? receipts.at(-1)!.at : null },
    replay: { label: REPLAY_LABEL, href: defaultReplayLink({ graph: 'browser', run, node: actorId }, []) },
    focus: { before: '', after: '', changed: false },
    ...(!done ? { blocked: { what: 'A successful completed browser run is required.',
      humanAction: 'Finish or retry the browser run, then request its result again.' } } : {}),
  };
}
