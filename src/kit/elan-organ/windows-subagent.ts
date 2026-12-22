// S: Windows pull members need to advertise lightweight subagent execution.
// C: W77 and CAPSULE-WORKSPACE-WINDOWS have not supplied a live transport yet.
// Q: How can that transport reuse the fleet's only placement door?
// A: Adapt measured member facts and an execution port into FleetPoolPorts.
// Observation: pool skip/wait rows plus explicit refused rows (no paths or prompts).
// Judgment: declared isolation, read-only snapshot evidence and policy path limit.
// Recovery: rejected work stays unleased; the existing pool handles loss/retry.
import rawPolicy from '../../../graphs/policies/subagent-windows.yaml';
import type { CapsuleLevel } from '../../worker/capsule-placement.js';
import type { BodyFact, FleetPoolPorts } from '../../worker/fleet-pool.js';

/** Stub port owned by W77 / CAPSULE-WORKSPACE-WINDOWS. No host is invented here. */
export interface WindowsSubagentMember {
  readonly body: Omit<BodyFact, 'kind' | 'capsule'>;
  readonly platform: string;
  readonly subagent: boolean;
  readonly readOnlySnapshot: boolean;
  /** Measured limit for resolved execution-host paths, not a long-path assumption. */
  readonly maxPathChars: number;
}

export function windowsSubagentBody(member: WindowsSubagentMember): BodyFact | undefined {
  if (member.platform !== 'win32' || !member.subagent || !Number.isSafeInteger(member.maxPathChars) || member.maxPathChars < 1) return;
  const configured = rawPolicy as { max_path_chars: number; levels: string[] };
  if (!Number.isSafeInteger(configured.max_path_chars) || !Array.isArray(configured.levels)) return;
  const levels: CapsuleLevel[] = [];
  if (configured.levels.includes('L0')) levels.push('L0');
  if (configured.levels.includes('L1') && member.readOnlySnapshot) levels.push('L1');
  return { ...member.body, kind: 'in-process', capsule: {
    levels, maxPathChars: Math.min(member.maxPathChars, Math.max(1, Math.min(32767, configured.max_path_chars))),
  } };
}

/** Install at the organ's pool construction seam. Execution is supplied by the pull
 * transport, including fencing, cancellation, heartbeat and actual read-only tools.
 * No default transport: missing predecessors cannot silently execute locally.
 */
export function windowsSubagentPorts(base: Omit<FleetPoolPorts, 'bodies' | 'run'>, worker: {
  readonly members: () => readonly WindowsSubagentMember[];
  readonly execute: FleetPoolPorts['run'];
}): FleetPoolPorts {
  return {
    ...base,
    bodies: () => worker.members().flatMap(member => {
      const body = windowsSubagentBody(member);
      return body ? [body] : [];
    }),
    run: worker.execute,
    event: event => {
      base.event?.(event);
      if (event.kind === 'skip' && event.reason.startsWith('capsule ')) {
        base.event?.({ ...event, kind: 'refused' });
      }
    },
  };
}
