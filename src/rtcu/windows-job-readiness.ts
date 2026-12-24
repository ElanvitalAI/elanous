// Observation: reason rows contain only power/session states, never host or account data.
// Judgment: trusted sub-captain facts, not planner input, decide readiness.
// Recovery: WoL before bind, one bounded re-wake; unlock/secure desktop requires a person.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
// Not ops-values/reader: it brings bun:sqlite, and the desktop app loads this file in Electron.
import { runtimeRoot } from '../instance/cli-bin.js';

export type WindowsPowerState = 'ready' | 'sleeping' | 'locked' | 'secure-desktop';
export type ReadinessReason = 'wake' | 'wake-unsupported' | 'wake-limit' | 'unlock' | 'secure-desktop' | 'resumed' | 'state-changed';
export interface SubCaptainPowerPort {
  /** Bound to one authorized target from world facts. No addresses or credentials from the planner. */
  inspect(signal: AbortSignal): Promise<{ state: WindowsPowerState; wol: boolean }>;
  wake(signal: AbortSignal): Promise<void>;
  /** Wait for a fresh observation; must honor abort. Never unlock or answer UAC automatically. */
  changed(signal: AbortSignal): Promise<void>;
  card(row: { status: 'needs-human'; reason: ReadinessReason }): Promise<void>;
  record(row: { reason: ReadinessReason }): Promise<void>;
}

export function windowsJobReadiness(port: SubCaptainPowerPort, parent: AbortSignal) {
  const policy = parse(readFileSync(join(runtimeRoot(), 'graphs', 'policies', 'rtcu-win-lock-wake.yaml'), 'utf8'));
  const bounded = (v: unknown, fallback: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : fallback;
  const rewakes = bounded(policy?.rewakes, 0, 1);
  const timeout = bounded(policy?.wait_ms, 1, 600_000) || 1;
  let woke = false;
  let remaining = rewakes;
  let stopped = false;
  let busy = false;
  const row = (reason: ReadinessReason) => port.record({ reason });
  return {
    async ready(signal = parent, recover = true): Promise<void> {
      if (stopped || busy) throw new Error('Windows readiness stopped');
      busy = true;
      const run = AbortSignal.any([parent, signal, AbortSignal.timeout(timeout)]);
      let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(run.reason);
        run.addEventListener('abort', abort, { once: true });
      });
      const work = async () => {
        let waking = false;
        let waiting = false;
        let card: ReadinessReason | undefined;
        for (;;) {
          run.throwIfAborted();
          const facts = await port.inspect(run);
          run.throwIfAborted();
          if (facts.state === 'ready') {
            if (waiting) await row('resumed');
            return;
          }
          if (!recover) {
            await row('state-changed');
            run.throwIfAborted();
            await port.card({ status: 'needs-human', reason: 'state-changed' });
            throw new Error('Windows state changed after planning');
          }
          waiting = true;
          if (facts.state === 'sleeping') {
            if (!waking) {
              const reason = !facts.wol ? 'wake-unsupported' : woke && remaining === 0 ? 'wake-limit' : undefined;
              if (reason) {
                await row(reason);
                run.throwIfAborted();
                await port.card({ status: 'needs-human', reason });
                throw new Error(reason);
              }
              if (woke) remaining--;
              woke = true;
              waking = true;
              await row('wake');
              run.throwIfAborted();
              await port.wake(run);
            }
          } else if (facts.state === 'locked' || facts.state === 'secure-desktop') {
            waking = false;
            const reason = facts.state === 'locked' ? 'unlock' : 'secure-desktop';
            if (card !== reason) {
              await row(reason);
              run.throwIfAborted();
              await port.card({ status: 'needs-human', reason });
              card = reason;
            }
          } else throw new Error('Unknown Windows power state');
          run.throwIfAborted();
          await port.changed(run);
        }
      };
      try { await Promise.race([work(), cancelled]); run.throwIfAborted(); }
      catch (error) { stopped = true; throw error; }
      finally { busy = false; run.removeEventListener('abort', abort); }
    },
  };
}
