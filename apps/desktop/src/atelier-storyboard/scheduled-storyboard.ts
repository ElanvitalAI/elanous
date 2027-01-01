import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import { provenanceOk } from './storyboard-engines.js';
import { openScheduledEpisodeLedger } from './episode-ledger.js';
import { policy, shots, type Shotlist } from '../../../../src/kit/atelier-storyboard/shotlist.js';
import type { ShotRunner } from './storyboard-run.js';
import { composeStoryboard, renderStoryboard, type RenderResult, type StoryboardEdl } from '../../../../src/video-pipeline/recipes/hyperframes.js';

/** A scheduled run has no approval dialog: the ledger limit is the only authority. */
export async function scheduledStoryboard(options: {
  board: Shotlist;
  folder: string;
  photo: string;
  image: Blob;
  limit: unknown;
  denialReason?: string;
  /** Check the shared record again before each shot; reservation remains the final authority. */
  dailyAvailable?: (estimate: number) => boolean;
  runner: ShotRunner;
  signal: AbortSignal;
  notify: (text: string) => Promise<void>;
  render?: (project: ReturnType<typeof composeStoryboard>) => Promise<RenderResult>;
}) {
  const { board, folder, photo, image, runner, signal, notify } = options;
  const ledger = openScheduledEpisodeLedger(folder, basename(folder), 'scheduled', options.limit);
  const initial = ledger.budget;
  const guessedBefore = ledger.estimated;
  ledger.release();
  // A price that no provider has confirmed is our estimate. Say so, so nobody reads it as money that was charged.
  const money = (spent: number, limit: number | undefined, guessed: number) =>
    `$${spent.toFixed(2)} of ${limit === undefined ? 'no limit set' : `$${limit.toFixed(2)}`}${guessed > 0 ? ` (estimated: $${guessed.toFixed(2)})` : ''}`;
  const configuredLimit = typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit >= 0;
  await notify(`Draft started · ${board.brief.seconds}s · ${money(initial?.spent ?? 0, configuredLimit ? initial?.limit : undefined, initial ? guessedBefore : 0)}${configuredLimit && initial ? '' : ` · No paid shots: ${options.denialReason ?? 'no limit set'}`}`);
  const timeline: StoryboardEdl['shots'][number][] = [];
  const fallback: string[] = [];
  let stopPaid = !configuredLimit || !initial;
  let dailyStopped = false;
  for (const shot of shots(board)) {
    signal.throwIfAborted();
    const previous = openScheduledEpisodeLedger(folder, basename(folder), shot.id, options.limit);
    const artifact = previous.artifact;
    const alreadyCalled = previous.interrupted || artifact !== null;
    previous.release();
    let file = artifact && basename(artifact) === artifact && existsSync(join(folder, artifact)) && provenanceOk(folder, artifact) ? artifact : undefined;
    if (!file && !alreadyCalled && !stopPaid) {
      for (let attempt = 0; attempt < 2; attempt++) {
        // The real runner also authorizes and reserves under the ledger lock before calling its adapter.
        const session = openScheduledEpisodeLedger(folder, basename(folder), shot.id, options.limit);
        const budget = session.budget;
        session.release();
        // Credits are not in the money limit, and nobody is here to say yes to them: this shot stays a still, the others go on.
        if (shot.pick.source === 'subscription' && shot.pick.est_credits !== 0) break;
        const estimate = shot.pick.source === 'subscription' ? 0 : shot.pick.est_usd;
        if (!budget || budget.spent >= budget.limit || typeof estimate !== 'number' || !Number.isFinite(estimate)
          || estimate < 0 || budget.spent + estimate > budget.limit) { stopPaid = true; break; }
        if (options.dailyAvailable && !options.dailyAvailable(estimate)) { dailyStopped = true; stopPaid = true; break; }
        const result = await runner(shot, image, signal, '', false).catch(() => ({ reason: 'failed' }));
        if ('file' in result) { file = result.file; break; }
        if (result.reason === 'cancelled' || result.reason === 'cost') { stopPaid = true; break; }
      }
    }
    if (!file) fallback.push(shot.id);
    timeline.push({ kind: file ? 'generated' : 'still', file: file ? `${folder}/${file}` : photo,
      duration: shot.dur_s, caption: shot.vo || shot.action, color: shot.color });
  }
  const [w, h] = board.brief.aspect.split(':').map(Number);
  if (!w || !h) throw new Error('Invalid aspect');
  const scale = 1280 / Math.max(w, h);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const result = await (options.render ?? renderStoryboard)(composeStoryboard({
    shots: timeline, outputDir: folder, width: even(w * scale), height: even(h * scale),
  }));
  if (result.outcome !== 'ok') throw new Error(result.reason);
  const last = openScheduledEpisodeLedger(folder, basename(folder), 'scheduled', options.limit);
  const budget = last.budget;
  const guessed = budget ? last.estimated : 0;
  last.release();
  await notify(`Draft ready · ${board.brief.seconds}s · ${money(budget?.spent ?? 0, configuredLimit ? budget?.limit : undefined, guessed)}${!configuredLimit ? ` · No paid shots: ${options.denialReason ?? 'no limit set'}` : ''}${dailyStopped ? ' · Daily spending limit reached or unavailable' : ''}${fallback.length ? ` · Still image: ${fallback.join(', ')}` : ''}`);
  return { result, fallback, budget, estimated: guessed };
}
