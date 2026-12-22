import { appendFileSync, statSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { liveReadinessGate, readinessRemedy } from '../kit/host-readiness/index.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { runGraph } from '../graph-runner/runner.js';
import type { HostFact } from '../kit/resource-facts/types.js';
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
  /** One ladder step of the root volume: finish an unexpanded guest first, else resize to `next(volumeGb)` and expand. */
  growDisk?(next: (volumeGb: number) => number | null): Promise<DiskGrowth>;
  /** The workspace cleaner on the host · free GB afterwards, null = unmeasured. */
  reclaim?(): Promise<number | null>;
  /** Stop new placement only; running work stays. */
  hold?(): void | Promise<void>;
  /** The replacement still serves — the old worker never retires without it. */
  serving?(fresh: string): boolean;
}
/** volumeGb = the provider's size before this step (null = unread) · expanded = the volume was already larger than the guest. */
export interface DiskGrowth { outcome: 'grown' | 'expanded' | 'cooldown' | 'capped' | 'error' | 'no-door'; volumeGb: number | null; targetGb?: number; error?: string }
export interface MachineEvent { passed?: readonly string[]; measuredAt: string; diskPercent?: number; outcome: string; failed?: readonly string[] }
// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure (free < host-readiness.yaml checks.disk.min_free_gb)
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
export const lifecycleHost = (h: HostFact, worker?: { market: string }): HostFact =>
  worker ? { ...h, paid: true, preemptible: worker.market === 'spot' } : h;
/** Disk plan: low = readiness disk failure or free below the pre-emptive mark · rootGb = the guest size estimate, a fallback only. */
export function diskPlan(root: string, h: Pick<HostFact, 'diskFreeMb' | 'preemptible'>, event: MachineEvent): { low: boolean; rootGb: number | null } {
  const freeGb = typeof h.diskFreeMb === 'number' && h.diskFreeMb > 0 ?  // 0 reads as unmeasured, never as a full disk
    h.diskFreeMb / 1024 : null;
  const pct = event.diskPercent;
  const rootGb = freeGb !== null && typeof pct === 'number' && pct > 0 && pct < 100 ? Math.round(freeGb / (1 - pct / 100)) : null;
  // The pre-emptive mark is for fixed VMs (a spot is replaced, not grown) · the readiness floor applies to every host.
  const low = diskShort(event) || (pct ?? 0) >= limit('disk_percent', 100) || !h.preemptible && freeGb !== null && freeGb < opsNumber('machine-lifecycle.yaml#disk_grow_free_gb', root);
  return { low, rootGb };
}
/** preparing = a replacement is wanted ('' until launched, then its name) · successor = the live replacement of a host still
 *  finishing its work · held = placement stopped at the cap (one alarm sent). */
interface MachineState { at: string; failures: number; preparing?: string; successor?: string; held?: boolean }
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
  // The base probe can pass while every granted role is still blocked by sanity.
  const roles = new Set([...h.roles, ...(h.tags ?? []).filter(t => t.startsWith('role:')).map(t => t.slice(5))]);
  const blocked = event.passed && roles.size > 0 && [...roles].every(role =>
    gate.policy?.roleChecks?.[role]?.some(check => !event.passed!.includes(check)));
  const reason = prev.successor ? 'succeeded' : event.outcome === 'idle' ? 'idle' : disk.low ? 'disk'
    // A fixed VM back to ready recovers even when its remedy is «replace» (12-21: aws6·7 ready again after a disk bridge stayed
    // degraded forever — every test lane closed). A spot is still replaced, not restored.
    : (!replace || !h.preemptible && h.registryHealth === 'degraded') && event.outcome === 'ready' && !blocked
      && (h.registryHealth === 'degraded' || prev.failures > 0 && h.registryHealth === 'ready') ? 'recover'
    : prev.preparing !== undefined ? 'disk' // the growth bought time; the preparation goes on until the fresh machine serves
    : failures >= opsNumber('machine-lifecycle.yaml#readiness_failures', root) ? (replace ? 'readiness' : 'repair') : 'keep';
  return { dir, old, file, claim, failures, reason, disk, prev };
}
export async function machineLifecycle(root: string, h: HostFact, event: MachineEvent, doors: MachineDoors) {
  const plan = machinePlan(root, h, event);
  if (!plan) return;
  const { dir, old, file, claim, failures, reason, disk, prev } = plan;
  mkdirSync(dir, { recursive: true });
  const log = (step: string, row: object) => appendFileSync(join(dir, 'ledger.jsonl'),
    JSON.stringify({ at: new Date(), actor: 'GUARDIAN', old, fresh: '', reason, step, fault: '', error: '', ...row }) + '\n');
  const state: MachineState = { ...prev, at: event.measuredAt, failures };
  if (!disk.low) delete state.held;
  // Recovery may have finished a preparation that failed earlier: hand over to that machine, never launch a second one.
  const successor = prev.successor ?? (reason === 'disk' && prev.preparing && doors.serving?.(prev.preparing) ? prev.preparing : undefined);
  const save = () => {
    const tmp = file + '.' + crypto.randomUUID();
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  };
  let replace = true;
  if (reason === 'disk' && disk.low && !successor && h.paid && !h.preemptible) {
    let growth: DiskGrowth = { outcome: 'no-door', volumeGb: null };
    if (doors.growDisk) try { growth = await doors.growDisk(gb => diskNext(root, gb)); }
    catch (caught) { growth = { outcome: 'error', volumeGb: null, error: shortError(caught) }; }
    log('grow', { ...growth, error: growth.error ? shortError(growth.error) : '', fault: growth.outcome === 'error' ? 'grow' : '' });
    replace = prev.preparing !== undefined || diskReplaces(root, growth, disk.rootGb);
    if (growth.outcome === 'capped' && doors.reclaim) {
      let freeGb: number | null = null, error = '';
      try { freeGb = await doors.reclaim(); } catch (caught) { error = shortError(caught); }
      const enough = freeGb !== null && freeGb >= opsNumber('machine-lifecycle.yaml#disk_grow_free_gb', root);
      log('reclaim', { outcome: error ? 'error' : enough ? 'ok' : 'short', freeGb, error });
      if (!enough && !state.held) {
        await doors.hold?.();
        doors.escalate('disk: ' + growth.volumeGb + ' GB is the cap and cleaning was not enough — new work held');
        log('hold', { outcome: 'ok' });
        state.held = true;
      }
    }
  }
  if (reason === 'disk' && replace && h.paid && !h.preemptible) state.preparing ??= '';
  save();
  let claimed = false;
  let release: (() => void) | null = null;
  try {
    // The successor is on record before the old worker stops taking work: an interrupted drain resumes, never launches another.
    const handover: MachineDoors = { ...doors,
      async provision() {
        const fresh = await doors.provision();
        if (state.preparing !== undefined) { state.preparing = fresh; save(); }
        return fresh;
      },
      async withdraw(fresh) { if (fresh) { state.successor = fresh; save(); } await doors.withdraw(fresh); },
      retire() { doors.retire(); delete state.successor; delete state.preparing; save(); } };
    await executeMachine(root, old, reason, handover, () => {
      if (!h.paid || reason === 'keep' || reason === 'disk' && !replace) return 'keep';
      if (successor && doors.serving && !doors.serving(successor)) {
        doors.escalate('drain: replacement ' + successor + ' is not serving — the old worker stays');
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
      return reason === 'idle' || successor ? 'idle' : 'replace';
    }, h.preemptible, successor);
  } finally {
    try { if (claimed) unlinkSync(claim); }
    finally { (release as (() => void) | null)?.(); }
  }
}

export async function executeMachine(root: string, old: string, reason: string | Record<string, unknown>, doors: MachineDoors,
  decide: () => 'repair' | 'recover' | 'salvage' | 'cleanup' | 'scale-out' | 'replace' | 'idle' | 'keep', preemptible = false, successor = '') {
  const dir = join(root, 'machine-lifecycle');
  let fresh = successor, fault = '', error = '', decision = '', cause: unknown;
  const result = await runGraph(graph, { quiet: true, deps: { root, inProcessHandlers: { machine: async ({ nodeId: step }) => {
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
          if (decision !== 'replace') outcome = decision;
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
  if (fault || result.status !== 'done') throw Error('Machine lifecycle failed at ' + (fault || decision), { cause });
}
