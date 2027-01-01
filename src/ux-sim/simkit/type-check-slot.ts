import { acquireSlot, releaseSlot, type SlotPorts, type TscRadiusPolicy } from '../../kit/tsc-radius/index.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../kit/tsc-radius/live.js';

export type TypeCheckSlotResult<T> =
  | { status: 'measured'; value: T; waitedMs: number }
  | { status: 'not-measured'; reason: 'not measured: no room for a type check'; detail: string; waitedMs: number };

/** Runs only after the server's shared type-check ledger grants a place. The body must settle when stopped. */
export async function withTypeCheckSlot<T>(
  body: () => Promise<T>,
  options: { owner: string; waitMs: number; policy?: TscRadiusPolicy['slots']; ports?: SlotPorts },
): Promise<TypeCheckSlotResult<T>> {
  if (!Number.isFinite(options.waitMs) || options.waitMs < 0) throw new RangeError('waitMs must be finite and nonnegative');
  const policy = options.policy ?? loadTscRadiusPolicy().slots;
  const ports = options.ports ?? fileSlotPorts(policy, undefined, true);
  const start = performance.now();
  let got: ReturnType<typeof acquireSlot>;
  for (;;) {
    got = acquireSlot('gate-full', { pid: process.pid, owner: options.owner }, ports, policy, 0);
    if (got.ok) break;
    const elapsed = performance.now() - start;
    if (elapsed >= options.waitMs || !got.why.startsWith('no-free-slot:')) {
      return { status: 'not-measured', reason: 'not measured: no room for a type check', detail: got.why, waitedMs: elapsed };
    }
    // Yield to other seed jobs so a holder in this process can finish and release its slot.
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(policy.pollSec * 1000, options.waitMs - elapsed)));
  }
  try {
    return { status: 'measured', value: await body(), waitedMs: performance.now() - start };
  } finally {
    releaseSlot(got.entry, ports, policy);
  }
}
