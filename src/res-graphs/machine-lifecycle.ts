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
  withdraw(): void | Promise<void>; busy(): boolean; wait?(ms: number): Promise<void>;
  retire(): void; deleteDevice(): Promise<void>; terminate(): Promise<void>; reuse(host: string): Promise<void>;
  escalate(step: string): void;
  /** Bridge grow of the root volume to targetGb (provider resize ⊕ growpart) — runs beside the replacement, never instead of it. */
  growDisk?(targetGb: number): Promise<void>;
}
export interface MachineEvent { passed?: readonly string[]; measuredAt: string; diskPercent?: number; outcome: string; failed?: readonly string[] }
// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure (free < host-readiness.yaml checks.disk.min_free_gb)
// is a replacement cause, not a repair count — aws5·6·7 sat degraded at 85 % (below disk_percent 95) with every test lane closed
// while the plan said «keep». A bridge grow may hold the host meanwhile; the fresh VM starts at once and takes over when GREEN.
export const diskShort = (event: MachineEvent) => event.outcome === 'not-ready' && (event.failed ?? []).includes('disk');
/** Disk plan: low = readiness disk failure or free below the pre-emptive mark · grow = the bridge target (root + step ≤ max) or null. */
export function diskPlan(root: string, h: Pick<HostFact, 'diskFreeMb' | 'preemptible'>, event: MachineEvent): { low: boolean; rootGb: number | null; grow: number | null } {
  const freeGb = typeof h.diskFreeMb === 'number' && h.diskFreeMb > 0 ?  // 0 reads as unmeasured, never as a full disk
    h.diskFreeMb / 1024 : null;
  const pct = event.diskPercent;
  const rootGb = freeGb !== null && typeof pct === 'number' && pct > 0 && pct < 100 ? Math.round(freeGb / (1 - pct / 100)) : null;
  // The pre-emptive mark is for fixed VMs (a spot is replaced, not grown) · the readiness floor applies to every host.
  const low = diskShort(event) || !h.preemptible && freeGb !== null && freeGb < opsNumber('machine-lifecycle.yaml#disk_grow_free_gb', root);
  const step = opsNumber('machine-lifecycle.yaml#disk_grow_step_gb', root), max = opsNumber('machine-lifecycle.yaml#disk_grow_max_gb', root);
  const grow = low && rootGb !== null && rootGb + step <= max ? rootGb + step : null;
  return { low, rootGb, grow };
}
export function machinePlan(root: string, h: HostFact, event: MachineEvent) {
  const dir = join(root, 'machine-lifecycle'), old = h.host;
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(old) || h.hq) throw Error('Invalid worker');
  const file = join(dir, old + '.json'), claim = file + '.pending';
  let prev = { at: '', failures: 0 };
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
  const reason = event.outcome === 'idle' ? 'idle' : (event.diskPercent ?? 0) >= limit('disk_percent', 100) || disk.low ? 'disk'
    // A fixed VM back to ready recovers even when its remedy is «replace» (12-21: aws6·7 ready again after a disk bridge stayed
    // degraded forever — every test lane closed). A spot is still replaced, not restored.
    : (!replace || !h.preemptible && h.registryHealth === 'degraded') && event.outcome === 'ready' && !blocked
      && (h.registryHealth === 'degraded' || prev.failures > 0 && h.registryHealth === 'ready') ? 'recover'
    : failures >= opsNumber('machine-lifecycle.yaml#readiness_failures', root) ? (replace ? 'readiness' : 'repair') : 'keep';
  return { dir, old, file, claim, failures, reason, grow: reason === 'disk' ? disk.grow : null };
}
export async function machineLifecycle(root: string, h: HostFact, event: MachineEvent, doors: MachineDoors) {
  const plan = machinePlan(root, h, event);
  if (!plan) return;
  const { dir, old, file, claim, failures, reason, grow } = plan;
  mkdirSync(dir, { recursive: true });
  if (grow !== null && h.paid && !h.preemptible) {
    let outcome = 'ok', error = '';
    if (!doors.growDisk) outcome = 'no-door';
    else try { await doors.growDisk(grow); } catch (caught) { outcome = 'error'; error = shortError(caught); }
    appendFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ at: new Date(), actor: 'GUARDIAN', old, fresh: '', reason, step: 'grow',
      outcome, fault: outcome === 'error' ? 'grow' : '', error, targetGb: grow }) + '\n');
  }
  const tmp = file + '.' + crypto.randomUUID();
  writeFileSync(tmp, JSON.stringify({ at: event.measuredAt, failures }));
  renameSync(tmp, file);
  let claimed = false;
  let release: (() => void) | null = null;
  try {
    await executeMachine(root, old, reason, doors, () => {
      if (!h.paid || reason === 'keep') return 'keep';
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
      return reason === 'idle' ? 'idle' : 'replace';
    }, h.preemptible);
  } finally {
    try { if (claimed) unlinkSync(claim); }
    finally { (release as (() => void) | null)?.(); }
  }
}

export async function executeMachine(root: string, old: string, reason: string | Record<string, unknown>, doors: MachineDoors,
  decide: () => 'repair' | 'recover' | 'salvage' | 'cleanup' | 'scale-out' | 'replace' | 'idle' | 'keep', preemptible = false) {
  const dir = join(root, 'machine-lifecycle');
  let fresh = '', fault = '', error = '', decision = '', cause: unknown;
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
          await doors.withdraw();
          const until = Date.now() + drainMs();
          while (doors.busy()) {
            if (Date.now() >= until) throw Error('Drain timeout');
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
