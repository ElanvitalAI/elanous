// GOAL-RUN-SAYS — what the chat tells about a goal the person started: it runs, it is made, it needs them, or it did not work and why.
// Pure. The text keys are the English words of apps/pwa/src/lib/screen-words.ts. The inner reason of a run (an error name, a path, a
// status code) is only sorted here and never shown.
import type { CopilotView } from './copilot-view';

export interface GoalRunSaid {
  readonly state: 'working' | 'made' | 'asks' | 'failed' | 'stopped';
  readonly title: string;
  /** One more line: why it failed, or how far it came. */
  readonly line: string | null;
  readonly values?: Readonly<Record<string, string | number>>;
}

const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/seat-cap|budget-exhausted|credit|quota|usage limit|rate.?limit|\b(402|429)\b/i, 'The AI usage you can use now is used up.'],
  [/no brain|NoLlm|no (?:usable |available )?(?:ai|provider|body)|no body can|not signed in|log ?in|unauthori[sz]ed|\b(401|403)\b/i, 'No AI on this computer can do it now. Connect an AI in Settings.'],
  [/ENOSPC|no space/i, 'The disk is full.'],
  [/EPERM|EACCES|EROFS|EBUSY|operation not permitted|permission denied|symlink/i, 'Elanous could not write a file it needs on this computer.'],
  [/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|network|timed? ?out/i, 'The connection to the AI was lost.'],
];

export function goalFailureWords(reason: string): string {
  return REASONS.find(([is]) => is.test(reason))?.[1] ?? 'Something went wrong inside Elanous.';
}

/** Nobody took up any part = it did not begin. */
const startedWord = (view: CopilotView): string => (view.members.length === 0 ? 'It could not start.' : 'It could not be finished.');

export function goalRunSaid(view: CopilotView, state: { readonly active: boolean; readonly error: string | null }): GoalRunSaid {
  const { finished } = view;
  if (finished?.verdict === 'done') return { state: 'made', title: 'It is made.', line: null };
  // A question asked in the chat lives as long as its run; a decision card stays open after it.
  const here = view.needsYou.filter((ask) => ask.card?.startsWith('ask:'));
  if (here.length > 0 && (finished?.verdict === 'needs-you' || (!finished && !state.active))) return { state: 'stopped', title: 'It stopped because there was no answer.', line: null };
  const asks = view.needsYou.filter((ask) => ask.card);
  if (asks.length > 0 && (finished?.verdict === 'needs-you' || !finished)) return { state: 'asks', title: 'It needs your answer to go on.', line: null };
  // It stopped at a question that never reached the person (no card): there is nothing to answer, so it is a failure with a way on.
  if (finished?.verdict === 'needs-you') return { state: 'failed', title: startedWord(view), line: goalFailureWords(view.needsYou.flatMap((ask) => [...ask.questions, ask.why]).join(' ')) };
  if (!finished && !state.error && state.active) {
    return view.progress.total > 0 && view.progress.done > 0
      ? { state: 'working', title: 'Making it…', line: '{done} of {total} checks pass', values: view.progress } : { state: 'working', title: 'Making it…', line: null };
  }
  const reason = `${finished?.reason ?? ''} ${state.error ?? ''}`.trim();
  if (/\babort|cancel/i.test(reason)) return { state: 'stopped', title: 'Stopped.', line: null };
  return { state: 'failed', title: startedWord(view), line: reason ? goalFailureWords(reason) : 'Elanous was closed before it was done.' };
}
