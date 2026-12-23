import type { ScaleOutStatus } from '../../kit/loop-scale-out/index.js';

/** loop dump line: «scale capsules 3/8 · hosts a:2 b:1 · queue 5 · oldest 4.2m / 10m». */
export function scaleLine(s: Pick<ScaleOutStatus, 'capsules' | 'maxParallel' | 'byHost' | 'queued' | 'oldestQueueAgeMin' | 'targetMin' | 'cardsOwed'>): string;
export function scaleLine(s: Pick<ScaleOutStatus, 'capsules' | 'maxParallel' | 'byHost' | 'queued' | 'oldestQueueAgeMin' | 'targetMin' | 'cardsOwed'> | null): string | null;
export function scaleLine(s: Pick<ScaleOutStatus, 'capsules' | 'maxParallel' | 'byHost' | 'queued' | 'oldestQueueAgeMin' | 'targetMin' | 'cardsOwed'> | null): string | null {
  if (!s) return null;
  const hosts = Object.entries(s.byHost).map(([h, n]) => `${h}:${n}`).join(' ') || '—';
  return `scale capsules ${s.capsules}/${s.maxParallel} · hosts ${hosts} · queue ${s.queued} · oldest ${s.oldestQueueAgeMin}m / ${s.targetMin}m${s.cardsOwed ? ` · cards ${s.cardsOwed}` : ''}`;
}
