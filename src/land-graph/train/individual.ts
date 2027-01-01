import { isAbsolute, join } from 'node:path';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { emptyTrainResult, LEASE_OVER, type CheckResult, type TrainPorts } from './body.js';
import { CUT_WAIT, FAST_CHECKS, heavyReason, landDoor, refusals } from './fast-lane.js';
import { deskTicketName } from './desk-ticket.js';
import { handTicketName } from './hand-green.js';
import { greenReceiptIn } from './green-intake.js';
import { landOwned } from './system-share.js';
import { carClass, infraRedOf, type Car, type LandTrainPolicy } from './plan.js';
import { keptFile } from '../../kit/fleet-conductor/light-repair.js';
import { gateCodeNeed, loadReviewHoldPolicy } from '../review-hold.js';
import type { ServeDeps } from './queue.js';

type Ports = Pick<TrainPorts, 'now' | 'ledger' | 'history' | 'main' | 'build' | 'fast' | 'verifyReceipt' | 'land' | 'prepareLand' | 'mergeBundle' | 'mergeRides' | 'systemSharePct' | 'proofOnly' | 'unnamedKinds' | 'landsLeft' | 'covers' | 'headVerdict' | 'deskTicket'>;

const NEW_WORKER = 'the new worker lands it';

/** TRAIN-MERGES-BACK-TO-BACK: this car's guards may run while others merge. Gate, security, money, deletion and customer files go one at a time as before. */
export const bundleEligible = (car: Car, policy: LandTrainPolicy): boolean =>
  !car.reviewRequired && !car.stackParent && !!car.files?.length && carClass(car, policy) !== 'hub' && !heavyReason(car.files, policy, false) && !keptFile(car.files) && !gateCodeNeed(car.files, loadReviewHoldPolicy());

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
    if (deskTicketName(car.receipt) || handTicketName(car.receipt)) return ports.deskTicket?.(car.pr, car.head) === car.receipt;
    const dir = isAbsolute(car.receipt) ? car.receipt : join(liveGreenDir(root), car.receipt);
    return greenReceiptIn(dir, car.pr)?.head === car.head;
  }
  function select(cars: Car[], policy: LandTrainPolicy) {
    if (!available(policy)) return [];
    const cut = ports.fast!.cut(), ready = cars.filter(car => eligible(car, policy) && !heavyReason(car.files, policy, cut));
    if (ready.length && !open) {
      open = true;
      since = undefined;
      ports.ledger({ event: 'individual.open', last, waiting: ready.length, stallMs: limits!.stallMs });
    }
    return ready;
  }
  /** MEASURED-BEFORE-IT-BOARDS (12-24: of 31 rides in an hour 15 ended «its check is queued»): the cars that would. A car that leaves alone now is asked
   *  about by the rule of this lane, any other by the rule of the shared train.
   *  GREEN-WAITS-FOR-ITS-LANE (12-24 22:28: 145 GREENs in an hour, 27 landings of the system, 37 PRs measured again): while the lane was busy its cars were
   *  asked about by the shared train's rule, which threw a young GREEN away, up to five times for one head. A car this lane lands as it is keeps its
   *  GREEN: it boards the shared train when that takes it too, else it stands in the line ('') until the lane is free. No check is ordered for it. */
  function unmeasured(cars: Car[], policy: LandTrainPolicy, busy: boolean): Map<number, string> {
    const ask = ports.fast?.unmeasured?.bind(ports.fast);
    if (!cars.length || !ask) return new Map();
    const alone = cars.filter(car => available(policy) && !car.missionCell && eligible(car, policy)), waits = ask(alone, true);
    const green = busy ? alone.filter(car => !waits.has(car.pr)) : [];
    const stands = green.length ? [...ask(green, false, false).keys()].map(pr => [pr, ''] as const) : [];
    return new Map([...waits, ...stands, ...ask(cars.filter(car => !alone.includes(car)), false)]);
  }
  function runner(drop: ServeDeps['dropForRepair']): ServeDeps['runTrain'] {
    return async (cars, hooks) => {
      const out = emptyTrainResult();
      const fast = ports.fast!, policy = hooks!.pickPolicy!;
      const retiring = () => hooks?.retiring?.() === true;
      // SYSTEM-LANDS-THROUGH-THE-CUT: a cut holds the release's own files, never the lane.
      const mayLand = (car: Car) => landDoor(() => [...(open ? [] : ['the individual lane closed']), ...(retiring() ? [NEW_WORKER] : []), ...(hooks?.signal?.aborted ? ['the run was stopped'] : []),
        ...refusals(hooks?.beforeLand, LEASE_OVER), ...(heavyReason(car.files, policy, fast.cut()) === 'release-cut' ? [CUT_WAIT] : [])]);
      async function measure(car: Car, main: string): Promise<{ main: string; commit: string | null; check: CheckResult }> {
        const built = await ports.build(main, [car]);
        if (!built.commit || !built.merged.length) {
          const conflict = built.conflicts[0];
          if (conflict?.withMain) return { main, commit: null, check: { verdict: 'red', detail: conflict.why } };
          throw Error(conflict?.why ?? 'Merge unavailable');
        }
        const check = await fast.check(built.commit, main, [car], hooks?.signal);
        ports.ledger({ event: 'individual.check', pr: car.pr, head: car.head, main, commit: built.commit, verdict: check.waiting ? 'started' : check.verdict, ...(check.unmeasured ? { unmeasured: check.unmeasured } : {}) });
        return { main, commit: built.commit, check };
      }
      const base = await ports.main();
      // Start every remote check together. A slow tail cannot delay an earlier ready car.
      const running = new Map(cars.map(car => [car, measure(car, base).catch(error => ({ error })).then(result => ({ car, result }))]));
      let look: ReturnType<typeof setTimeout> | undefined;
      const leave = new Promise<null>(done => { const ask = () => { if (retiring()) done(null); else look = setTimeout(ask, 1_000); }; ask(); }); // not-policy: how soon a slow check stops holding the new worker
      // Up to `merge_bundle` cars prepare at once; the merge lock lets them through one after another and asks everything again for each.
      const together = new Map<Promise<void>, Set<string>>();
      const one: Pick<Ports, 'land'> = { async land(car, receipt, signal, beforeLand, drill) {
        const from = ports.now(), prepared = await ports.prepareLand!(car, receipt, signal, beforeLand, drill), ready = ports.now();
        const merged = 'result' in prepared ? prepared.result : await prepared.merge();
        ports.ledger({ event: 'train.merge-bundle', pr: car.pr, head: car.head, guardsMs: ready - from, mergeMs: ports.now() - ready, beside: together.size, landed: merged.landed, ...(merged.landed ? {} : { why: merged.detail.slice(0, 240) }) });
        return merged;
      } };
      while (running.size) {
        // A-CAR-FOR-THE-NEW-WORKER (12-24 14:00: the new version was ready in 3 s and waited 8 min 16 s while the old one landed the eight cars it held).
        // What is merged is done; the others go back into the queue, and the desk keeps their checks.
        const next = retiring() ? null : await Promise.race([...running.values(), leave]);
        if (!next) { for (const { pr } of running.keys()) out.sentBack.push({ pr, why: NEW_WORKER }); break; }
        const { car, result } = next, { pr, head } = car; running.delete(car); // the first to end, not the first in line
        const width = hooks?.drillAdmission || !ports.prepareLand ? 0 : ports.mergeBundle?.() ?? 0, beside = width > 0 && bundleEligible(car, policy);
        const finish = async () => {
          const allowed = mayLand(car);
          const retry = (why: string) => out.sentBack.push(retiring() ? { pr, why: NEW_WORKER } : { pr, why, park: { head, backoff: true, transport: true } });
          try {
            if ('error' in result) throw result.error;
            const tip = await ports.main();
            const { main, commit, check } = tip === base || result.check.waiting || ports.covers?.(car, base, tip) ? result : await measure(car, tip);
            const shut = allowed.why!();
            if (shut.length) { out.sentBack.push({ pr, why: `Individual departure ended: ${shut.join(' · ')}` }); return; }
            if (check.waiting?.[pr]) {
              out.sentBack.push({ pr, why: check.detail, park: { head, jobKey: check.waiting[pr] } });
              return;
            }
            // A red that the host made (a lost connection, a full disk) is not the car's: the shared train sees it as not measured. The car waits and is
            // measured again, it never lands on it (12-23 18:47: #52024, one evidence file, left the line and got a repair goal; 5 of 16 reds in two days).
            if (check.verdict === 'red' && (check.infra || infraRedOf(`${check.detail} ${check.signature ?? ''}`, policy))) {
              if (!check.measuredHost || !car.receipt) { retry(`host fault, not measured: ${check.detail}`); return; }
              if (await drop?.({ pr, head, cls: check.detail, core: [check.detail], host: check.measuredHost, green: true })) {
                out.refused.push({ pr, head, why: check.detail });
              } else retry(`host fault, not measured: ${check.detail}`);
              return;
            }
            if (check.verdict === 'red') {
              if (await drop?.({ pr, head, cls: 'individual-red', core: [check.detail], host: check.measuredHost ?? undefined, green: !!car.receipt })) out.culprits.push({ pr, head, why: check.detail });
              else retry(check.detail);
              return;
            }
            if (!commit || check.verdict !== 'green') { retry(check.detail); return; }
            const fresh = await ports.verifyReceipt?.(car);
            if (!fresh || 'why' in fresh || fresh.head !== head || fresh.reviewRequired || !fresh.receipt ||
                !eligible({ ...car, receipt: fresh.receipt }, policy) || !allowed()) {
              retry(fresh && 'why' in fresh ? fresh.why : 'Individual admission changed');
              return;
            }
            const merged = await landOwned(beside ? { ...ports, ...one } : ports, car, { main, commit, checks: FAST_CHECKS, prs: { [pr]: head }, lane: 'individual', ...(check.unmeasured ? { unmeasured: check.unmeasured } : {}) },
              hooks?.signal, beside ? landDoor(() => [...allowed.why!(), ...(ports.mergeBundle!() > 0 ? [] : ['landing side by side was switched off'])]) : allowed, hooks?.drillAdmission);
            if (!merged.landed && merged.detail.startsWith('proof only:')) {
              if (await drop?.({ pr, head, cls: merged.detail, core: [merged.detail] })) out.refused.push({ pr, head, why: merged.detail });
              else retry(merged.detail);
              return;
            }
            if (merged.shadow) { out.sentBack.push({ pr, why: merged.detail, park: { head, until: Infinity } }); return; }
            if (!merged.landed) { retry(merged.detail); return; }
            out.landed.push({ pr, head, train: 0, mergeSha: merged.mergeSha });
            ports.ledger({ event: 'individual.landed', main, deskGreen: check.deskGreen?.[pr], carriedFrom: check.carriedFrom?.[pr], lane: 'individual', pr, head, mergeSha: merged.mergeSha });
            try { await fast.post(car); }
            catch (error) { ports.ledger({ event: 'individual.post-review-error', pr, head, error: String(error) }); }
          } catch (error) { retry(String(error)); }
        };
        // A car that goes alone waits for the ones that merge now; so does one that shares a file with them.
        while (together.size && (!beside || together.size >= width || [...together.values()].some(files => car.files!.some(f => files.has(f))))) await Promise.race(together.keys());
        if (!beside) { await finish(); continue; }
        const landing: Promise<void> = finish().finally(() => { together.delete(landing); });
        together.set(landing, new Set(car.files));
      }
      await Promise.all(together.keys());
      clearTimeout(look);
      out.status = 'done';
      return out;
    };
  }
  /** TRAIN-PICKS-WHILE-IT-LANDS (12-25 06:3x: 167 s of looking, then 94 s of landing, one after the other): another ride may start beside these ones.
   *  Never beside a gate, security, money or deletion car: that one still goes alone. */
  function roomBeside(riding: readonly Car[][], policy: LandTrainPolicy): boolean {
    if (!riding.length) return true;
    return !!ports.prepareLand && (ports.mergeBundle?.() ?? 0) > 0 && riding.length < (ports.mergeRides?.() ?? 1) && riding.flat().every(car => bundleEligible(car, policy));
  }
  return { available, select, unmeasured, runner, trainLedger, roomBeside, beside: bundleEligible };
}
