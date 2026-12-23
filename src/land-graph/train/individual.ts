import { isAbsolute, join } from 'node:path';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { emptyTrainResult, type CheckResult, type TrainPorts } from './body.js';
import { FAST_CHECKS, heavyReason } from './fast-lane.js';
import { greenReceiptIn } from './green-intake.js';
import { landOwned } from './system-share.js';
import type { Car, LandTrainPolicy } from './plan.js';
import type { ServeDeps } from './queue.js';

type Ports = Pick<TrainPorts, 'now' | 'ledger' | 'history' | 'main' | 'build' | 'fast' | 'verifyReceipt' | 'land' | 'systemSharePct' | 'unnamedKinds' | 'landsLeft' | 'covers' | 'headVerdict'>;

// One extra departure shares the queue's claim, overlap, drain and review fences.
// Only real train landings advance recovery. A second stall breaks the streak.
export function individualLane(ports: Ports, root: string) {
  let previous: number | undefined, oldest = ports.now(), open = false, since: number | undefined;
  let limits: LandTrainPolicy['individual'];
  for (const row of ports.history?.() ?? []) {
    const at = Date.parse(String(row.at));
    if (!Number.isFinite(at) || row.synthetic) continue;
    oldest = Math.min(oldest, at);
    if (row.event === 'train.landed') {
      if (open) since ??= at;
      previous = at;
    }
    if (row.event === 'individual.open') { open = true; since = undefined; }
    if (row.event === 'individual.closed') open = false;
  }
  let last = previous ?? oldest;
  const record = ports.ledger.bind(ports);
  function trainLedger(event: Record<string, unknown>) {
    record(event);
    if (event.event !== 'train.landed' || event.synthetic) return;
    const now = ports.now();
    if (open && limits) {
      if (since === undefined || now - last >= limits.stallMs) since = now;
      if (now - since >= limits.recoveryMs) {
        open = false;
        ports.ledger({ event: 'individual.closed', since, last: now });
      }
    }
    last = now;
  }
  function available(policy: LandTrainPolicy) {
    limits = policy.individual;
    return !!limits && !!ports.fast && (open || ports.now() - last >= limits.stallMs);
  }
  function eligible(car: Car, policy: LandTrainPolicy) {
    if (!policy.individual || car.stackParent || car.reviewRequired || heavyReason(car.files, policy, false)
      || car.files!.some(path => policy.individual!.trainOnly.test(path))) return false;
    const dir = isAbsolute(car.receipt) ? car.receipt : join(liveGreenDir(root), car.receipt);
    return greenReceiptIn(dir, car.pr)?.head === car.head;
  }
  function select(cars: Car[], policy: LandTrainPolicy) {
    if (!available(policy) || ports.fast!.cut()) return [];
    const ready = cars.filter(car => eligible(car, policy));
    if (ready.length && !open) {
      open = true;
      since = undefined;
      ports.ledger({ event: 'individual.open', last, waiting: ready.length, stallMs: limits!.stallMs });
    }
    return ready;
  }
  function runner(drop: ServeDeps['dropForRepair']): ServeDeps['runTrain'] {
    return async (cars, hooks) => {
      const out = emptyTrainResult();
      const fast = ports.fast!, policy = hooks!.pickPolicy!;
      const allowed = () => open && !hooks?.signal?.aborted && (!hooks?.beforeLand || hooks.beforeLand()) && !fast.cut();
      async function measure(car: Car, main: string): Promise<{ main: string; commit: string | null; check: CheckResult }> {
        const built = await ports.build(main, [car]);
        if (!built.commit || !built.merged.length) {
          const conflict = built.conflicts[0];
          if (conflict?.withMain) return { main, commit: null, check: { verdict: 'red', detail: conflict.why } };
          throw Error(conflict?.why ?? 'Merge unavailable');
        }
        const check = await fast.check(built.commit, main, [car], hooks?.signal);
        ports.ledger({ event: 'individual.check', pr: car.pr, head: car.head, main, commit: built.commit, verdict: check.verdict });
        return { main, commit: built.commit, check };
      }
      const base = await ports.main();
      // Start every remote check together. A slow tail cannot delay an earlier ready car.
      const results = cars.map(car => measure(car, base).catch(error => ({ error })));
      for (const [i, car] of cars.entries()) {
        const { pr, head } = car;
        const retry = (why: string) => out.sentBack.push({ pr, why, park: { head, backoff: true, transport: true } });
        try {
          const result = await results[i]!;
          if ('error' in result) throw result.error;
          const tip = await ports.main();
          const { main, commit, check } = tip === base || result.check.waiting || ports.covers?.(car, base, tip) ? result : await measure(car, tip);
          if (!allowed()) { out.sentBack.push({ pr, why: 'Individual departure ended' }); continue; }
          if (check.waiting?.[pr]) {
            out.sentBack.push({ pr, why: check.detail, park: { head, jobKey: check.waiting[pr] } });
            continue;
          }
          // A red that the host made (a lost connection, a full disk) is not the car's: the shared train sees it as not measured. The car waits and is
          // measured again, it never lands on it (12-23 18:47: #52024, one evidence file, left the line and got a repair goal; 5 of 16 reds in two days).
          if (check.verdict === 'red' && check.infra) { retry(`host fault, not measured: ${check.detail}`); continue; }
          if (check.verdict === 'red') {
            if (await drop?.({ pr, head, cls: 'individual-red', core: [check.detail] })) out.culprits.push({ pr, head, why: check.detail });
            else retry(check.detail);
            continue;
          }
          if (!commit || check.verdict !== 'green') { retry(check.detail); continue; }
          const fresh = await ports.verifyReceipt?.(car);
          if (!fresh || 'why' in fresh || fresh.head !== head || fresh.reviewRequired || !fresh.receipt ||
              !eligible({ ...car, receipt: fresh.receipt }, policy) || !allowed()) {
            retry(fresh && 'why' in fresh ? fresh.why : 'Individual admission changed');
            continue;
          }
          const merged = await landOwned(ports, car, { main, commit, checks: FAST_CHECKS, prs: { [pr]: head }, lane: 'individual' },
            hooks?.signal, allowed, hooks?.drillAdmission);
          if (merged.shadow) { out.sentBack.push({ pr, why: merged.detail, park: { head, until: Infinity } }); continue; }
          if (!merged.landed) { retry(merged.detail); continue; }
          out.landed.push({ pr, head, train: 0, mergeSha: merged.mergeSha });
          ports.ledger({ event: 'individual.landed', main, carriedFrom: check.carriedFrom?.[pr], lane: 'individual', pr, head, mergeSha: merged.mergeSha });
          try { await fast.post(car); }
          catch (error) { ports.ledger({ event: 'individual.post-review-error', pr, head, error: String(error) }); }
        } catch (error) { retry(String(error)); }
      }
      out.status = 'done';
      return out;
    };
  }
  return { available, select, runner, trainLedger };
}
