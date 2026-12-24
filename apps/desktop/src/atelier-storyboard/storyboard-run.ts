import {
  shots,
  chosen,
  canRegenerate,
  policy,
  type Shot,
  type Source,
  type Take,
} from '../../../../src/kit/atelier-storyboard/shotlist.js';
import { available, type State } from './storyboard-model.js';
export { renderExportedStoryboard } from '../../../../src/video-pipeline/recipes/storyboard-export.js';

export type ShotRunner = (
  shot: Shot,
  image: Blob,
  signal: AbortSignal,
  note: string,
  shotApproved?: boolean,
) => Promise<{ file: string; seconds: number; source?: Source; cost_usd?: number | null } | { reason: string }>;

export function keep(shot: Shot, take: Take) {
  for (const candidate of shot.takes) candidate.verdict = candidate === take ? 'keep' : 'retry';
}

export async function run(
  s: State,
  image: Blob,
  runner: ShotRunner,
  signal: AbortSignal,
  publish: () => void,
  confirm: (usd: number) => Promise<boolean>,
  retry?: { id: string; note: string },
) {
  if (!s.board || s.running || !image.size || !s.brief.photo) return;
  const queue = shots(s.board).filter((x) => !x.capture && (retry ? x.id === retry.id : !x.takes.length));
  if (!queue.length || !queue.every((x) => available(s, x))) return;
  if (retry && !canRegenerate(queue[0])) {
    s.error = 'cap';
    return publish();
  }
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
      const needsApproval = shot.pick.source !== 'subscription' && shot.pick.est_usd !== null && shot.pick.est_usd > policy.confirm_over_usd;
      const shotApproved = needsApproval ? await confirm(shot.pick.est_usd!).catch(() => false) : false;
      if (needsApproval && !shotApproved) break;
      const note = retry?.note.trim() ?? '';
      s.running = { id: shot.id, note, retry: shot.takes.length };
      s.selected = shot.id;
      s.statuses[shot.id] = 'running';
      publish();
      const result = await runner(shot, image, signal, note, shotApproved).catch(() => ({ reason: 'failed' }));
      if ('reason' in result) {
        if (result.reason === 'cancelled') delete s.statuses[shot.id];
        else { s.statuses[shot.id] = 'failed'; s.error = 'failed'; }
        break;
      }
      const previous = chosen(shot);
      if (previous) {
        previous.verdict = 'retry';
        previous.note = note;
      }
      shot.takes.push({
        id: 't' + (shot.takes.length + 1),
        provider: shot.pick.provider,
        source: shot.pick.source,
        cost_usd: null,
        ...result,
        verdict: 'keep',
        note: '',
      });
      delete s.statuses[shot.id];
      publish();
    }
  } finally {
    s.running = undefined;
    s.stopping = false;
    publish();
  }
}
