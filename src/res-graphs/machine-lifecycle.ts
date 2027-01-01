import { healing } from './supply-value.js';
import { appendFileSync, statSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { liveReadinessGate, readinessRemedy } from '../kit/host-readiness/index.js';
import { opsNumber, policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { disposable } from './spot-retire-guard.js';
const graph = resolve(import.meta.dir, '../../graphs/guardian/machine-lifecycle.yaml');
export const policy = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/machine-lifecycle.yaml'), 'utf8'));
function limit(key: string, max: number) {
  if (!Number.isSafeInteger(policy[key])) throw Error(key);
  return Math.min(max, Math.max(1, policy[key]));
}
function shortError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : 'Unknown error';
  return redactSecretText(message)
    .replace(/((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*|\b(?:Bearer|Basic)\s+|\btskey-).*/i, '$1***')
    .split(/[\r\n]/, 1)[0]!.trim().slice(0, 160) || 'Unknown error';
}
const drainMs = () => limit('drain_seconds', 3600) * 1000;
export interface MachineDoors {
  provision(): Promise<string>;
  join(host: string): Promise<void>; verify(host: string): Promise<boolean>; live(host: string): void | Promise<void>;
  repair?(): Promise<'ok' | 'ready' | 'expired'>;
  cleanup?(): Promise<void>;
  withdraw(fresh?: string): void | Promise<void>; busy(): boolean | Promise<boolean>; wait?(ms: number): Promise<void>;
  retire(): void; deleteDevice(): Promise<void>; terminate(): Promise<void>; reuse(host: string): Promise<void>;
  escalate(step: string): void;
  /** Asked of the empty machine before anything of it is deleted. A sentence = it holds work that is nowhere else, and stays. */
  keep?(): Promise<string | null>;
  /** The replaced machine is not drained or deleted by this run. */
  keepsOld?: boolean;
  /** One ladder step of the root volume: finish an unexpanded guest first, else resize to `next(volumeGb)` and expand. */
  growDisk?(next: (volumeGb: number) => number | null): Promise<DiskGrowth>;
  /** The workspace cleaner on the host · free GB afterwards, null = unmeasured. */
  reclaim?(): Promise<number | null>;
  /** Stop new placement only; running work stays. */
  hold?(): void | Promise<void>;
  /** The replacement still serves — the old worker never retires without it. */
  serving?(fresh: string): boolean;
  /** A separate real-work proof, when readiness is not enough for this kind of worker. */
  work?(fresh: string): Promise<boolean>;
}
/** volumeGb = the provider's size before this step (null = unread) · expanded = the volume was already larger than the guest. */
export interface DiskGrowth { outcome: 'grown' | 'expanded' | 'cooldown' | 'capped' | 'error' | 'no-door'; volumeGb: number | null; targetGb?: number; error?: string }
export interface MachineEvent { passed?: readonly string[]; measuredAt: string; diskPercent?: number; outcome: string; failed?: readonly string[] }
// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure (free < the stop line in host-room.yaml)
// is a replacement cause, not a repair count — aws5·6·7 sat degraded at 85 % (below disk_percent 95) with every test lane closed
// while the plan said «keep». A bridge grow may hold the host meanwhile; the fresh VM starts at once and takes over when GREEN.
export const diskShort = (event: MachineEvent) => event.outcome === 'not-ready' && (event.failed ?? []).includes('disk');
/** DISK-LADDER-100-200-300 (대표 12-22): the next volume size by the provider's own size — never by df, which drifts by tick — or null at the cap. */
export function diskNext(root: string, volumeGb: number): number | null {
  const max = opsNumber('machine-lifecycle.yaml#disk_grow_max_gb', root);
  return volumeGb >= max ? null : Math.min(max, volumeGb + opsNumber('machine-lifecycle.yaml#disk_grow_step_gb', root));
}
/** A small volume only grows; from the threshold a fresh machine is prepared beside the growth. An unread size buys nothing. */
export function diskReplaces(root: string, growth: DiskGrowth, rootGb: number | null): boolean {
  if (growth.outcome === 'expanded') return false; // the guest just gained the space it was short of; the next measurement decides
  if (growth.outcome === 'no-door') return true; // nothing can grow this disk
  const size = growth.volumeGb ?? rootGb;
  return size !== null && size >= opsNumber('machine-lifecycle.yaml#disk_replace_from_gb', root);
}
/** A fleet row is the guardian's own billed VM whatever its billing tag says (12-22: aws3·8·10 were billing:owned → never swept). */
export const lifecycleHost = (h: HostFact, worker?: { market: string; fixed?: boolean }): HostFact =>
  worker ? { ...h, paid: true, preemptible: disposable(worker) } : h;
/** The disk lines have one table, host-room.yaml: under the line where disk-heavy work stops, a fixed machine's disk grows. */
function growBelowGb(root: string): number {
  // Read here, not through host-room.ts: that file is a program too, and with it the installed bundle does not build.
  const gb: unknown = parse(withOpsValuesText('host-room.yaml', readFileSync(join(policiesDir(), 'host-room.yaml'), 'utf8'), { stateRoot: root })).classes?.fixed?.less_gb;
  if (typeof gb !== 'number' || !(gb > 0)) throw Error('host-room.yaml#classes.fixed.less_gb is not a size');
  return gb;
}
/** Disk plan: low = readiness disk failure or free below the pre-emptive mark · rootGb = the guest size estimate, a fallback only. */
export function diskPlan(root: string, h: Pick<HostFact, 'diskFreeMb' | 'preemptible'>, event: MachineEvent): { low: boolean; rootGb: number | null } {
  const freeGb = typeof h.diskFreeMb === 'number' && h.diskFreeMb > 0 ?  // 0 reads as unmeasured, never as a full disk
    h.diskFreeMb / 1024 : null;
  const pct = event.diskPercent;
  const rootGb = freeGb !== null && typeof pct === 'number' && pct > 0 && pct < 100 ? Math.round(freeGb / (1 - pct / 100)) : null;
  // The pre-emptive mark is for fixed VMs (a spot is replaced, not grown) · the readiness floor applies to every host.
  const low = diskShort(event) || (pct ?? 0) >= limit('disk_percent', 100) || !h.preemptible && freeGb !== null && freeGb < growBelowGb(root);
  return { low, rootGb };
}
/** asked = questions already sent and still open.
 *  preparing = a replacement is wanted ('' until launched, then its name) · successor = the live replacement of a host still
 *  finishing its work · held = placement stopped at the cap (one alarm sent). */
interface MachineState { at: string; failures: number; preparing?: string; successor?: string; held?: boolean; asked?: string[];
  /** why the hand-over to `successor` began */ cause?: string }
/** HOLD-RELEASED-BY-ITS-CAUSE (12-23: aws9 held at its disk cap, reopened 16 min later by the idle-capacity probe): why this graph
 *  keeps a host out of placement, or null. Only the graph that closed the host opens it again. An unreadable state counts as held. */
export function lifecycleHold(root: string, host: string): string | null {
  try {
    const s = JSON.parse(readFileSync(join(root, 'machine-lifecycle', host + '.json'), 'utf8')) as MachineState;
    return s.held ? 'disk at the cap' : s.successor ? 'handing over to ' + s.successor : null;
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'lifecycle state unreadable'; }
}
/** REPLACED-MACHINE-DELETE-ASKS: buying a machine beside a fixed one, deleting the one it replaced and cleaning a full disk are three
 *  separate values, all off by default. Growing a disk depends on none of them. A spot replaced for a failed check is not covered: it is
 *  disposable. One that ran out of disk is, for it can hold work that is nowhere else (12-23: 12 commits on one server). */
export function machineMay(root: string, h: Pick<HostFact, 'preemptible'>, diskLow: boolean): { buy: boolean; remove: boolean; clean: boolean } {
  const on = (key: string) => opsNumber('machine-lifecycle.yaml#' + key, root) === 1;
  const covered = !h.preemptible || diskLow;
  return { buy: !covered || on('buy_fixed'), remove: !covered || on('replace_deletes'), clean: on('disk_clean') };
}
/** Is a hand-over of this host under way in some process now, and who takes over? A claim older than a drain may take is left over. */
export function handover(root: string, host: string): { running: boolean; successor?: string } {
  const file = join(root, 'machine-lifecycle', host + '.json');
  const claim = statSync(file + '.pending', { throwIfNoEntry: false });
  let successor: string | undefined;
  try { successor = (JSON.parse(readFileSync(file, 'utf8')) as MachineState).successor; }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  return { running: !!claim && Date.now() - claim.mtimeMs <= drainMs(), successor };
}
export function machinePlan(root: string, h: HostFact, event: MachineEvent) {
  const dir = join(root, 'machine-lifecycle'), old = h.host;
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(old) || h.hq) throw Error('Invalid worker');
  const file = join(dir, old + '.json'), claim = file + '.pending';
  let prev: MachineState = { at: '', failures: 0 };
  try { prev = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  if (prev.at && Date.parse(prev.at) >= Date.parse(event.measuredAt)) return;
  const failures = event.outcome === 'not-ready' ? prev.failures + 1 : 0;
  const gate = liveReadinessGate();
  const replace = readinessRemedy(h, null, gate.contract ?? null).remedy === 'replace' || h.preemptible;
  const disk = diskPlan(root, h, event);
  // Zero free bytes are a full disk, not an unread probe. A percentage with no free-byte reading is not a clearance either:
  // only a finite free amount above the grow line, with the plan not low, is evidence the hold's cause is gone.
  const diskCleared = typeof h.diskFreeMb === 'number' && Number.isFinite(h.diskFreeMb) && h.diskFreeMb >= 0 && !disk.low && h.diskFreeMb / 1024 >= growBelowGb(root);
  // The base probe can pass while every granted role is still blocked by sanity.
  const roles = new Set([...h.roles, ...(h.tags ?? []).filter(t => t.startsWith('role:')).map(t => t.slice(5))]);
  const blocked = event.passed && roles.size > 0 && [...roles].every(role =>
    gate.policy?.roleChecks?.[role]?.some(check => !event.passed!.includes(check)));
  const may = machineMay(root, h, disk.low || prev.preparing !== undefined
    || prev.successor !== undefined && prev.cause !== 'readiness'); // a hand-over that does not say why may be one for disk
  // A replacement that was wanted but never launched is not wanted any more once buying is off.
  if (prev.preparing === '' && !may.buy) prev = { ...prev, preparing: undefined };
  const reason = prev.successor ? 'succeeded' : event.outcome === 'idle' ? 'idle' : disk.low ? 'disk'
    // A fixed VM back to ready recovers even when its remedy is «replace» (12-21: aws6·7 ready again after a disk bridge stayed
    // degraded forever — every test lane closed). A spot is still replaced, not restored.
    : (!replace || !h.preemptible && h.registryHealth === 'degraded') && event.outcome === 'ready' && !blocked
      && (!prev.held || diskCleared)
      && (h.registryHealth === 'degraded' || prev.failures > 0 && h.registryHealth === 'ready') ? 'recover'
    : prev.preparing !== undefined ? 'disk' // the growth bought time; the preparation goes on until the fresh machine serves
    : failures >= opsNumber('machine-lifecycle.yaml#readiness_failures', root) ? (replace ? 'readiness' : 'repair') : 'keep';
  // Retiring deletes the machine and its disk for good. A fixed one that stands idle is asked about, like one that was replaced (REPLACED-MACHINE-DELETE-ASKS).
  const asks = !h.preemptible && !may.remove && reason === 'idle';
  return { dir, old, file, claim, failures, reason, disk, diskCleared, prev, may, asks };
}
export async function machineLifecycle(root: string, h: HostFact, event: MachineEvent, doors: MachineDoors) {
  const plan = machinePlan(root, h, event);
  if (!plan) return;
  const { dir, old, file, claim, failures, reason, disk, diskCleared, prev, may, asks } = plan;
  mkdirSync(dir, { recursive: true });
  const log = (step: string, row: object) => appendFileSync(join(dir, 'ledger.jsonl'),
    JSON.stringify({ at: new Date(), actor: 'GUARDIAN', old, fresh: '', reason, step, fault: '', error: '', ...row }) + '\n');
  const state: MachineState = { ...prev, at: event.measuredAt, failures };
  if (diskCleared) delete state.held;
  // Recovery may have finished a preparation that failed earlier: hand over to that machine, never launch a second one.
  // A replacement that reached readiness but failed its real-work proof is
  // still the same candidate. Reuse its recorded name once it serves; never
  // buy a second machine for the same cause.
  const successor = prev.successor ?? (prev.preparing && doors.serving?.(prev.preparing) ? prev.preparing : undefined);
  const save = () => {
    const tmp = file + '.' + crypto.randomUUID();
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  };
  // Each question goes to a person once per machine; nothing is bought or deleted while it is open.
  const ask = (about: string, text: string) => { if (!state.asked?.includes(about)) { doors.escalate(text); state.asked = [...state.asked ?? [], about]; } };
  if (reason === 'keep') state.asked = state.asked?.filter(about => about === 'idle'); // «idle» comes from the spot guard, between two healthy checks
  let replace = true;
  if (reason === 'disk' && disk.low && !successor && h.paid && !h.preemptible) {
    const parallel = may.buy;
    let timedOut = false;
    const grow = async () => {
      const unlock = tryAdvisoryFileLock(file + '.grow.lock');
      if (!unlock) { replace = prev.preparing !== undefined; return; }
      try {
        let growth: DiskGrowth = { outcome: 'no-door', volumeGb: null };
        if (doors.growDisk) try { growth = await doors.growDisk(gb => diskNext(root, gb)); }
        catch (caught) { growth = { outcome: 'error', volumeGb: null, error: shortError(caught) }; }
        log('grow', { ...growth, error: growth.error ? shortError(growth.error) : '', fault: growth.outcome === 'error' ? 'grow' : '' });
        if (!timedOut) replace = prev.preparing !== undefined || diskReplaces(root, growth, disk.rootGb);
        if (growth.outcome === 'error' && !may.buy) ask('grow', 'grow: the disk did not grow: ' + (growth.error ? shortError(growth.error) : 'no reason given'));
        if (growth.outcome === 'capped' || growth.outcome === 'no-door' && !may.buy) {
          let freeGb: number | null = null, error = may.clean ? '' : 'cleaning is off';
          if (may.clean && doors.reclaim) try { freeGb = await doors.reclaim(); } catch (caught) { error = shortError(caught); }
          const enough = freeGb !== null && freeGb >= growBelowGb(root);
          log('reclaim', { outcome: error ? 'error' : enough ? 'ok' : 'short', freeGb, error });
          if (!enough && (!state.held || h.registryHealth === 'ready')) {
            if (timedOut) {
              try {
                const report = JSON.parse(readFileSync(join(root, 'host-readiness/last.json'), 'utf8')) as { results: (MachineEvent & { host: string })[] };
                const latest = report.results.filter(row => row.host === old).sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt))[0];
                if (latest && Date.parse(latest.measuredAt) > Date.parse(event.measuredAt) && latest.outcome === 'ready'
                  && typeof latest.diskPercent === 'number' && Number.isFinite(latest.diskPercent) && latest.diskPercent >= 0 && latest.diskPercent <= 100
                  && typeof h.diskFreeMb === 'number' && Number.isFinite(h.diskFreeMb) && h.diskFreeMb / 1024 >= growBelowGb(root)
                  && !diskPlan(root, h, latest).low) return;
              } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
            }
            await doors.hold?.();
            if (!state.held) doors.escalate('disk: ' + (growth.volumeGb === null ? 'it cannot be grown from here' : growth.volumeGb + ' GB is the cap') + ' and ' + (may.clean ? 'cleaning was not enough' : 'cleaning is off') + ' — new work held');
            log('hold', { outcome: state.held ? 'again' : 'ok' });
            state.held = true;
            if (parallel) {
              try { Object.assign(state, JSON.parse(readFileSync(file, 'utf8')), { held: true }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
              save();
            }
          }
        }
      } finally { unlock(); }
    };
    const pendingGrowth = grow();
    if (parallel) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // wait: a growth that never answers may hold the machine for the drain limit, no longer
      await Promise.race([pendingGrowth, new Promise<void>(resolve => { timer = setTimeout(() => {
        timedOut = true;
        log('grow', { outcome: 'timeout', fault: 'grow', error: 'growth did not answer within the policy limit' });
        resolve();
      }, drainMs()); })]);
      if (timer) clearTimeout(timer);
      if (timedOut) void pendingGrowth.catch(caught => doors.escalate('grow: ' + shortError(caught)));
    } else await pendingGrowth;
  }
  if (reason === 'disk' && replace && may.buy && h.paid && !h.preemptible) state.preparing ??= '';
  save();
  let finish: (() => void) | undefined;
  let claimed = false;
  let release: (() => void) | null = null;
  try {
    // The successor is on record before the old worker stops taking work: an interrupted drain resumes, never launches another.
    const handover: MachineDoors = { ...doors, keepsOld: reason !== 'idle' && !may.remove,
      async provision() {
        const fresh = await doors.provision();
        if (state.preparing !== undefined || !may.remove) { state.preparing = fresh; save(); } // the old one stays: remember what was bought for it
        return fresh;
      },
      async withdraw(fresh) { if (fresh) { state.successor = fresh; state.cause ??= reason; save(); } await doors.withdraw(fresh); },
      retire() { doors.retire(); delete state.successor; delete state.preparing; delete state.cause; save(); } };
    if (successor && doors.work && !await doors.work(successor)) {
      doors.escalate('drain: replacement ' + successor + ' has not done real work — the old worker stays');
      return;
    }
    await executeMachine(root, old, reason, handover, () => {
      if (!h.paid || reason === 'keep' || reason === 'disk' && !replace) return 'keep';
      if (successor && doors.serving && !doors.serving(successor)) {
        doors.escalate('drain: replacement ' + successor + ' is not serving — the old worker stays');
        return 'keep';
      }
      if (asks) {
        ask('idle', 'delete: ' + old + ' stands idle — deleting it needs a yes'); save();
        return 'keep';
      }
      if (successor && reason !== 'idle' && !may.remove) {
        ask('delete:' + successor, 'delete: ' + successor + ' serves in its place — deleting ' + old + ' needs a yes'); save();
        return 'keep';
      }
      if (!successor && !['idle', 'repair', 'recover'].includes(reason) && !may.buy) {
        // A fixed machine held at the cap has already raised its alarm above.
        if (!state.held) { ask('buy', 'replace: ' + old + (reason === 'disk' ? ' is short of disk' : ' keeps failing its check') + ' — buying a replacement needs a yes'); save(); }
        return 'keep';
      }
      // The kernel releases this lock on exit. Serialize stale cleanup with acquisition.
      release = tryAdvisoryFileLock(claim + '.lock');
      if (!release) return 'keep';
      const pending = statSync(claim, { throwIfNoEntry: false });
      if (pending) {
        if (Date.now() - pending.mtimeMs <= drainMs()) return 'keep';
        unlinkSync(claim);
        appendFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ at: new Date(), actor: 'GUARDIAN', old, fresh: '', reason, step: 'decide',
          outcome: 'stale-claim-removed', fault: '', error: '' }) + '\n');
      }
      writeFileSync(claim, event.measuredAt, { flag: 'wx' });
      claimed = true;
      if (reason === 'repair' || reason === 'recover') return reason;
      if (!successor && h.preemptible && reason !== 'idle') finish = healing(root, old, 'replacement',
        new Date(Date.now() + opsNumber('supply-value.yaml#replacement_min', root) * 60_000));
      return reason === 'idle' || successor ? 'idle' : 'replace';
    }, h.preemptible, successor);
  } finally {
    try { (finish as (() => void) | undefined)?.(); if (claimed) unlinkSync(claim); }
    finally { (release as (() => void) | null)?.(); }
  }
}

export async function executeMachine(root: string, old: string, reason: string | Record<string, unknown>, doors: MachineDoors,
  decide: () => 'repair' | 'recover' | 'salvage' | 'cleanup' | 'scale-out' | 'replace' | 'idle' | 'keep', preemptible = false, successor = '') {
  const dir = join(root, 'machine-lifecycle');
  let fresh = successor, fault = '', error = '', decision = '', cause: unknown;
  // Read-only capacity checks do not need the lifecycle graph runner.
  const { runGraph } = await import('../graph-runner/runner.js');
  const result = await runGraph(graph, { quiet: true, deps: { root, startedBy: 'machine-lifecycle', inProcessHandlers: { machine: async ({ nodeId: step }) => {
    let outcome = 'ok';
    try {
      switch (step) {
        case 'decide': outcome = decision = decide(); break;
        case 'repair': outcome = await doors.repair!(); break;
        case 'cleanup': await doors.cleanup!(); break;
        case 'provision':
          fresh = await doors.provision();
          if (!fresh || fresh === old) throw Error('Invalid replacement');
          break;
        case 'join': await doors.join(fresh); break;
        case 'verify': if (!await doors.verify(fresh)) throw Error('Not ready'); break;
        case 'live':
          await doors.live(fresh || old);
          // Readiness is only admission. Before the old worker can be withdrawn,
          // the replacement must complete one real unit of work. A failed proof
          // leaves the old worker serving and is retried by the normal lifecycle
          // state, rather than proceeding to drain.
          if (decision === 'replace' && fresh && doors.work && !await doors.work(fresh)) throw Error('Replacement real work failed');
          // Without leave to delete, the new machine is simply one more: the old one is asked about on the next pass.
          if (decision !== 'replace') outcome = decision;
          else if (doors.keepsOld) outcome = 'scale-out';
          break;
        case 'drain': {
          await doors.withdraw(fresh);
          const until = Date.now() + drainMs();
          while (await doors.busy()) {
            if (Date.now() >= until) {
              // The replacement serves; the old worker finishes its own work and the next sweep retires it.
              if (fresh) { outcome = 'wait'; break; }
              throw Error('Drain timeout');
            }
            await (doors.wait ?? Bun.sleep)(Math.min(limit('poll_seconds', 60) * 1000, until - Date.now()));
          }
          if (outcome === 'ok' && await doors.keep?.()) outcome = 'wait';
          break;
        }
        case 'registry': doors.retire(); break;
        case 'delete-device': await doors.deleteDevice(); break;
        case 'terminate': await doors.terminate(); break;
        case 'reuse': if (fresh && !preemptible && policy.fixed_reuse === true) await doors.reuse(fresh); break;
        case 'autopsy': doors.escalate(fault + ': ' + error); break;
        default: throw Error('Unknown door');
      }
    } catch (caught) { cause = caught; fault = step; error = shortError(caught); outcome = 'error'; }
    const row = { at: new Date(), actor: 'GUARDIAN', old, fresh, reason, step, outcome, fault, error };
    appendFileSync(join(dir, 'ledger.jsonl'), JSON.stringify(row) + '\n');
    return { ok: true, outcome, result: row };
  } } } });
  if (fault || result.status !== 'done') throw Error('Machine lifecycle failed at ' + (fault || decision) + (error ? ': ' + error : ''), { cause });
}
