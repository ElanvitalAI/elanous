import {
  shots,
  chosen,
  canRegenerate,
  cutDuration,
  policy,
  tries,
  type Shot,
  type Source,
  type Take,
  made,
} from '../../../../src/kit/atelier-storyboard/shotlist.js';
import { available, type State } from './storyboard-model.js';
export { renderExportedStoryboard } from '../../../../src/video-pipeline/recipes/storyboard-export.js';

export type ShotRunner = (
  shot: Shot,
  image: Blob,
  signal: AbortSignal,
  note: string,
  shotApproved?: boolean,
) => Promise<{ file: string; seconds: number; source?: Source; cost_usd?: number | null; credits?: number } | { reason: string }>;

/** Decide whether an incompatible regenerated take may replace the selected edit. */
export type IncompatibleTakePrompt = (shot: Shot, previous: Take, candidate: Take) => Promise<boolean>;

export function keep(shot: Shot, take: Take): boolean {
  if (!shot.takes.includes(take) || take.missing || !Number.isFinite(take.seconds) || take.seconds < cutDuration(shot)) return false;
  for (const candidate of shot.takes) candidate.verdict = candidate === take ? 'keep' : 'retry';
  // The person takes this clip for the shot as it is now.
  delete take.changed;
  return true;
}

export async function run(
  s: State,
  image: Blob,
  runner: ShotRunner,
  signal: AbortSignal,
  publish: () => void,
  confirm: (usd: number, credits?: number | null) => Promise<boolean>,
  retry?: { id: string; note: string },
  continuePastCap?: string | IncompatibleTakePrompt,
  // askIncompatible?: IncompatibleTakePrompt,
  askIncompatible: IncompatibleTakePrompt | undefined = typeof continuePastCap === 'function'
    ? ((prompt: IncompatibleTakePrompt) => (continuePastCap = undefined, prompt))(continuePastCap)
    : undefined,
) {
  if (!s.board || s.running || !image.size || !s.brief.photo) return;
  if (s.capPrompt && (retry || continuePastCap !== s.capPrompt)) return;
  if (continuePastCap && continuePastCap !== s.capPrompt) return;
  const queue = shots(s.board).filter((x) => !x.capture && x.id !== continuePastCap && (retry ? x.id === retry.id : !made(x)));
  if (continuePastCap) s.capPrompt = undefined;
  if (!queue.length || !queue.every((x) => available(s, x))) return;
  // The tour engine has no cancellation port. Never abandon a paid result in flight.
  if (policy.concurrency !== 1) throw Error('concurrency');
  s.error = undefined;
  s.statuses = {};
  try {
    for (const shot of queue) {
      if (signal.aborted) {
        s.statuses[shot.id] = 'stopped';
        continue;
      }
      if ((retry || shot.takes.length) && !canRegenerate(shot)) {
        s.error = 'cap';
        if (retry) {
          s.capPrompt = shot.id;
          break;
        }
        continue;
      }
      // On a subscription the price is in credits; one nobody knows is asked about like a high one.
      const credits = shot.pick.source === 'subscription' ? shot.pick.est_credits ?? null : undefined;
      const needsApproval = credits !== undefined ? credits === null || credits > policy.confirm_over_credits
        : shot.pick.est_usd !== null && shot.pick.est_usd > policy.confirm_over_usd;
      const shotApproved = needsApproval ? await confirm(shot.pick.est_usd ?? 0, credits).catch(() => false) : false;
      if (needsApproval && !shotApproved) break;
      const note = retry?.note.trim() ?? '';
      s.running = { id: shot.id, note, retry: tries(shot) };
      s.selected = shot.id;
      s.statuses[shot.id] = 'running';
      publish();
      const result = await runner(shot, image, signal, note, shotApproved).catch(() => ({ reason: 'failed' }));
      if ('reason' in result) {
        if (result.reason === 'cancelled') delete s.statuses[shot.id];
        else s.statuses[shot.id] = s.error = result.reason === 'still-making' || result.reason === 'maybe-paid' || result.reason === 'not-fetched' ? result.reason : 'failed';
        break;
      }
      const previous = chosen(shot);
      // A take that cannot fill the shot must not silently replace a hand edit. Keep
      // both records and ask the person how to handle the incompatible candidate.
      const fits = !previous || result.seconds >= cutDuration(shot);
      if (previous && !fits) {
        const candidate: Take = {
          id: 't' + (shot.takes.length + 1),
          provider: shot.pick.provider,
          source: shot.pick.source,
          cost_usd: null,
          ...result,
          verdict: 'retry',
          note: '',
        };
        if (Number.isFinite(result.seconds) && result.seconds > 0) {
          shot.takes.push(candidate);
          const useTake = await askIncompatible?.(shot, previous, candidate).catch(() => false) ?? false;
          if (useTake) {
            previous.verdict = 'retry';
            candidate.verdict = 'keep';
            delete s.statuses[shot.id];
            publish();
            continue;
          }
        } else {
          await askIncompatible?.(shot, previous, candidate).catch(() => false);
        }
        s.statuses[shot.id] = 'failed';
        s.error = 'shortTake';
        publish();
        break;
      }
      if (previous) {
        previous.verdict = 'retry';
        previous.note = note;
      }
      for (const old of shot.takes) if (old.missing && old.verdict === 'keep') { old.verdict = 'retry'; old.note = note; }
      for (const old of shot.takes) if (old.changed && old.verdict === 'keep') old.verdict = 'retry';
      shot.takes.push({
        id: 't' + (shot.takes.length + 1),
        provider: shot.pick.provider,
        source: shot.pick.source,
        cost_usd: null,
        ...result,
        verdict: fits ? 'keep' : 'retry',
        note: '',
      });
      if (!fits) s.error = 'shortTake';
      delete s.statuses[shot.id];
      publish();
    }
  } finally {
    s.running = undefined;
    s.stopping = false;
    publish();
  }
}
