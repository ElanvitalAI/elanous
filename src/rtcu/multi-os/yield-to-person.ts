import computerUsePolicy from '../../../graphs/policies/computer-use.yaml';
import type { MacWatch } from './ask-guest.js';

export interface YieldToPersonCard {
  readonly state: 'waiting' | 'offered';
  readonly message: string;
  readonly deadline: number;
  readonly reason: string;
}

export interface YieldToPersonOptions {
  readonly watch: Pick<MacWatch, 'personActive' | 'front'>;
  readonly now: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly focusWindow?: (front: string) => boolean | Promise<boolean>;
  readonly goOn?: () => boolean | Promise<boolean>;
  readonly onCard?: (card: YieldToPersonCard) => void | Promise<void>;
  readonly quietMs?: number;
  readonly maxWaitMs?: number;
}

export interface YieldToPersonResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly waitedMs: number;
}

const policyNumber = (value: unknown, fallback: number): number => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
};

const quietFromPolicy = policyNumber(computerUsePolicy.person_at_mac.idle_ms, 5_000);
const maxFromPolicy = policyNumber(computerUsePolicy.screen_run_scope.ttl_ms, 1_800_000);

async function showCard(options: YieldToPersonOptions, value: YieldToPersonCard): Promise<void> {
  await options.onCard?.(value);
}

/** Gate every Mac step when the person has taken the shared Mac input surface. */
export async function yieldToPerson(options: YieldToPersonOptions): Promise<YieldToPersonResult> {
  if (!options.watch.personActive()) return { allowed: true, reason: 'The person is not active at the Mac', waitedMs: 0 };

  const frontAtYield = options.watch.front();
  const quietMs = options.quietMs === undefined ? quietFromPolicy : policyNumber(options.quietMs, quietFromPolicy);
  const maxWaitMs = options.maxWaitMs === undefined ? maxFromPolicy : policyNumber(options.maxWaitMs, maxFromPolicy);
  const deadline = options.now() + maxWaitMs;
  const waitingReason = 'Expected the person to be quiet before Mac input; observed active input';
  await showCard(options, {
    state: 'waiting',
    message: 'Mac waits for you, Windows goes on',
    deadline,
    reason: waitingReason,
  });

  if (await options.goOn?.()) return { allowed: true, reason: 'The person pressed go on', waitedMs: 0 };
  if (!options.wait || maxWaitMs === 0) {
    const reason = 'Expected a bounded wait or go on; observed no safe way to resume';
    await showCard(options, { state: 'offered', message: 'Mac part is offered for later; the Windows result is kept', deadline, reason });
    return { allowed: false, reason, waitedMs: 0 };
  }

  let waitedMs = 0;
  while (waitedMs < maxWaitMs) {
    const stepMs = Math.min(quietMs, maxWaitMs - waitedMs);
    await options.wait(stepMs);
    waitedMs += stepMs;
    if (await options.goOn?.()) return { allowed: true, reason: 'The person pressed go on', waitedMs };
    if (options.watch.personActive()) continue;

    const currentFront = options.watch.front();
    if (!frontAtYield || currentFront !== frontAtYield) {
      const reason = `Expected the job window ${frontAtYield ?? '(unreadable)'} unchanged; observed ${currentFront ?? '(unreadable)'}`;
      await showCard(options, { state: 'offered', message: 'Mac part needs you; the Windows result is kept', deadline, reason });
      return { allowed: false, reason, waitedMs };
    }
    if (options.focusWindow && !(await options.focusWindow(frontAtYield))) {
      const reason = `Expected the job window ${frontAtYield} to return to the front; observed focus was not restored`;
      await showCard(options, { state: 'offered', message: 'Mac part needs you; the Windows result is kept', deadline, reason });
      return { allowed: false, reason, waitedMs };
    }
    if (options.watch.personActive()) continue;
    return { allowed: true, reason: 'The Mac was quiet and the job window was unchanged', waitedMs };
  }

  const reason = `Expected the person to become quiet within ${maxWaitMs}ms; observed continued Mac activity`;
  await showCard(options, { state: 'offered', message: 'Mac part is offered for later; the Windows result is kept', deadline, reason });
  return { allowed: false, reason, waitedMs };
}
