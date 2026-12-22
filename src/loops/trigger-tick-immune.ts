/**
 * TRIGGER-TICK-LOCK-SPIRAL — first aid for the antigen `loops.trigger-tick.stale` (graphs/policies/immune.yaml antigens).
 *
 * The full-pass tick lock is held by a live `loop trigger tick` older than tick_guard.lock_stale_sec. The first aid is the
 * exact-PID stop (pid ⊕ start time ⊕ command already verified by the lock), checked by Treg (ELAN-TREG-GUARD) and recorded in
 * the immune memory ledger (ELAN-HEMATO-IMMUNE §4.5) — success or refusal, so the next occurrence is a second response.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkTreatment } from '../kit/immune/treg.js';
import { readMemory, recordMemory, reinforce, rememberTreatment } from '../kit/immune/memory-ledger.js';
import { signatureKey, type AntigenSignature, type Treatment, type TreatmentGrade } from '../kit/immune/types.js';
import type { StaleFirstAid, TickLockHolder, TickLockProcess } from './trigger-tick-guard.js';

export const TICK_STALE_ANTIGEN = 'loops.trigger-tick.stale';
export const RETRY_STORM_ANTIGEN = 'loops.trigger-retry-storm';

/** Record one immune antigen row when a live trigger repeats the same failure across >= k launches (never hidden by memo-skip). */
export function recordRetryStormAntigen(opts: {
  stateRoot: string;
  now: Date;
  graphId: string;
  owner: string;
  streak: number;
  fingerprint: string;
}): { recorded: boolean; detail: string } {
  const signature: AntigenSignature = {
    zone: 'loop',
    antigen: RETRY_STORM_ANTIGEN,
    cause: 'same-failure-streak',
    target: opts.graphId,
  };
  const treatment: Omit<Treatment, 'grade'> = {
    action: 'owner-signal',
    target: opts.graphId,
    undo: 'none',
  };
  try {
    recordMemory(
      rememberTreatment(
        {
          signature,
          treatment,
          reason: `${opts.graphId}: same failure across ${opts.streak} launches (owner ${opts.owner}, fp ${opts.fingerprint})`,
        },
        { at: opts.now.toISOString(), eventId: `${signatureKey(signature)}:${opts.graphId}:${opts.fingerprint}`, result: 'success' },
      ),
      opts.stateRoot,
    );
    return { recorded: true, detail: `antigen ${RETRY_STORM_ANTIGEN}` };
  } catch (error) {
    return { recorded: false, detail: `antigen record failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

interface AntigenRow { id: string; owner: string; first_aid: { action: string; undo: string; grade: TreatmentGrade; approval: string } }

export function readImmunePolicy(root = resolve(import.meta.dir, '../..'), antigenId = TICK_STALE_ANTIGEN): { policy: unknown; antigen: AntigenRow } {
  const policy = parseYaml(readFileSync(join(root, 'graphs', 'policies', 'immune.yaml'), 'utf8')) as { antigens?: AntigenRow[] };
  const antigen = policy?.antigens?.find(a => a?.id === antigenId);
  if (!antigen?.first_aid?.action || !antigen.first_aid.undo || !antigen.first_aid.approval || !antigen.owner)
    throw new Error(`immune policy: antigen ${antigenId} with first_aid {action, undo, approval} and owner is required`);
  return { policy, antigen };
}

/** Build the stale-tick first aid for one tick. `observedAt` = the tick's clock · recorded rows go to `stateRoot`'s ledger. */
export function staleTickFirstAid(opts: { stateRoot: string; now: Date; proc: TickLockProcess; root?: string;
  record?: (row: ReturnType<typeof reinforce>) => void; memory?: () => ReturnType<typeof readMemory> }): StaleFirstAid {
  return (holder: TickLockHolder, ageSec: number, stillHolding: () => boolean = () => true) => {
    const { policy, antigen } = readImmunePolicy(opts.root);
    const target = String(holder.pid);
    const signature: AntigenSignature = { zone: 'loop', antigen: TICK_STALE_ANTIGEN, cause: 'tick-over-lock-stale-sec', target };
    const treatment: Treatment = { action: antigen.first_aid.action, target, undo: antigen.first_aid.undo, grade: antigen.first_aid.grade };
    const at = opts.now.toISOString();
    const key = signatureKey(signature);
    const record = opts.record ?? ((row) => recordMemory(row, opts.stateRoot));
    const windowStart = opts.now.getTime() - 3_600_000; // storm window = one hour of the same treatment on the same target
    let prior: Array<{ target: string; action: string }>;
    try {
      prior = (opts.memory ?? (() => readMemory(opts.stateRoot)))()
        .filter(r => r.key === key && Date.parse(r.at) >= windowStart)
        .map(r => (r.body.treatment as Treatment | undefined) ?? treatment)
        .map(t => ({ target: t.target, action: t.action }));
    } catch (error) {
      // Unreadable memory = the storm guard cannot count → refuse (never a kill without the Treg window).
      return { stopped: false, detail: `immune memory unreadable — not stopping: ${error instanceof Error ? error.message : String(error)}` };
    }
    const expectedStartMs = holder.pidStartedAt ? Date.parse(holder.pidStartedAt) : Number.NaN;
    if (!Number.isFinite(expectedStartMs)) return { stopped: false, detail: 'holder has no recorded start time — not stopping' };
    const verdict = checkTreatment(treatment, {
      policy, owner: antigen.owner,
      target: { id: target, classes: [] },
      action: { id: treatment.action, destructive: true },
      destructiveProof: { exactTarget: target, ownership: `trigger-tick.lock holder pid ${holder.pid} start ${holder.pidStartedAt ?? '?'} · command loop trigger tick`,
        preSnapshot: JSON.stringify({ holder, ageSec: Math.round(ageSec) }), supervisorApproval: antigen.first_aid.approval },
      priorInWindow: prior, priorInTick: 0,
    });
    const eventId = `${key}:${holder.pid}:${holder.at}`;
    // A record that cannot be written is named in the detail (the tick's loop-log line carries it) — never silent.
    const write = (row: ReturnType<typeof reinforce>): string => {
      try { record(row); return ''; } catch (error) { return ` · memory record failed: ${error instanceof Error ? error.message : String(error)}`; }
    };
    if (!verdict.allow) return { stopped: false, detail: `treg refused: ${verdict.reason}${write(reinforce(key, { at, eventId, result: 'failure' }, treatment))}` };
    // Last check before the signal: the holder still holds (its card is removed before any release).
    if (!stillHolding()) return { stopped: false, detail: `holder pid ${holder.pid} let go before the stop — not stopping` };
    try { opts.proc.kill(holder.pid, expectedStartMs); }
    catch (error) {
      return { stopped: false, detail: `stop failed: ${error instanceof Error ? error.message : String(error)}${write(reinforce(key, { at, eventId, result: 'failure' }, treatment))}` };
    }
    const recorded = write(rememberTreatment({ signature, treatment, reason: `tick lock held ${Math.round(ageSec)}s by pid ${holder.pid}` }, { at, eventId, result: 'success' }));
    return { stopped: true, detail: `${TICK_STALE_ANTIGEN}: stop sent to pid ${holder.pid} (held ${Math.round(ageSec)}s)${recorded}` };
  };
}
