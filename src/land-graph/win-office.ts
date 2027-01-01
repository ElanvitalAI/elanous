// Observation: durable member phases + carrier status. Judgment: RAM policy + guest doctor.
// Recovery: delete only journaled clones; retain failed cleanup for `down` retry.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs';
import officeFanoutPolicy from '../../graphs/policies/office-fanout.yaml';
import { isAbsolute, join, normalize, parse as parsePath } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { carrierSh, guest, prlRun, prlTarget, prlVmLock, vmUuid, baseSnapshot, type PrlRun } from './win-scenario-prlctl-transport.js';
import { writeHost, type WriteDeps } from '../resource-ledger/host-registry.js';
import { runnerPolicy } from './win-receipt-runner-policy.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { registerOfficeTestMachine } from '../kit/test-machines/office-rows.js';
import { readCarrierMemoryMb } from './carrier-memory.js';
import { DEFAULT_CLONE_STORAGE } from '../kit/resource-facts/defaults.js';
import { cancelPlace, requestPlace, settlePlace, type PlaceWorld } from './clone-places.js';
import { farmPolicy } from '../office-qa/farm.js';
import { markClone } from './clone-marks.js';
import { baseAge, type BaseProvenance } from './base-age.js';

class IsolationError extends Error {}
function json(text: string): unknown { try { return JSON.parse(text); } catch { throw Error('Unreadable office data'); } }
/** Fail closed when a clone's isolation settings cannot be observed. */
function isolatedClone(run: PrlRun, vm: string): boolean {
  const result = run(['list', '-i', '-j', vm], 30_000);
  if (result.status !== 0 || result.timedOut) return false;
  try {
    const rows = JSON.parse(result.stdout);
    if (!Array.isArray(rows) || rows.length !== 1) return false;
    const clipboard = rows[0]?.['Miscellaneous Sharing']?.['Shared clipboard mode'];
    const view = rows[0]?.['Startup and Shutdown']?.['Startup view'];
    return typeof clipboard === 'string' && clipboard.trim().toLowerCase() === 'off'
      && typeof view === 'string' && view.trim().toLowerCase() === 'headless';
  } catch { return false; }
}
export function officePolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'win-office.yaml'), 'utf8'));
  const fanout = parse(readFileSync(join(policiesDir(), 'office-fanout.yaml'), 'utf8'));
  if (!Number.isFinite(fanout.keepFreeMb) || fanout.keepFreeMb < 0) throw Error('Invalid office fanout policy');
  p.keepFreeMb = fanout.keepFreeMb;
  for (const k of ['per_vm_gb', 'ready_ms', 'timeout_ms', 'min_members', 'max_members'] as const) {
    if (!Number.isFinite(p[k]) || !Number.isFinite(p.limits[k]) || p.limits[k] < 1) throw Error('Invalid office policy');
    p[k] = Math.min(p.limits[k], Math.max(1, p[k]));
  }
  if (!Number.isInteger(p.min_members) || !Number.isInteger(p.max_members) || p.min_members > p.max_members) throw Error('Invalid member limits');
  if (!/^[\w.-]+$/.test(p.snapshot) || typeof p.actor !== 'string') throw Error('Invalid office policy');
  return p as { per_vm_gb: number; ready_ms: number; timeout_ms: number; min_members: number; max_members: number; keepFreeMb: number; snapshot: string; actor: string };
}
export type OfficeMember = { name: string; phase: 'creating' | 'booting' | 'prepared' | 'retired'; uuid?: string; deleting?: boolean; deleted?: boolean; error?: string; adding?: boolean };
/** `setupError` = why the last `up` failed; it outlives a clean rollback and is replaced only by the next `up`. */
type Journal = { carrier: string; base: string; members: OfficeMember[]; baseProvenance?: BaseProvenance; setupError?: string; readyCount?: number };
export type OfficeDeps = {
  root: string; base: string; baseSnapshot: string; run: PrlRun; policy: ReturnType<typeof officePolicy>;
  lock(): { unlock(): void }; freeGb(): number; diskFreePct?(): number | null; now?(): number;
  places?: { path: string; wait?: (ms: number) => Promise<void>; ownerAlive?: (pid: number) => boolean; usedMb?: (vm: string) => number | null };
  prepare(name: string): Promise<void>;
  register(name: string, active: boolean): void;
};
export function clonePlacesPolicyPath(dir = policiesDir()): string {
  const policy = parse(readFileSync(join(dir, 'office-fanout.yaml'), 'utf8'));
  const path = policy?.clonePlacesPath === 'mac-shared' ? DEFAULT_CLONE_STORAGE.places : policy?.clonePlacesPath;
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || normalize(path) !== path || path === parsePath(path).root)
    throw Error('Invalid clone places policy path');
  return path;
}
export function officePlacesPath(d: OfficeDeps): string {
  return d.places?.path ?? clonePlacesPolicyPath();
}
export function officePlacesWorld(d: OfficeDeps): PlaceWorld {
  return {
    freeMb: () => { const free = d.freeGb(); return Number.isFinite(free) ? free * 1024 : null; },
    state: vm => {
      const result = d.run(['status', vm], d.policy.timeout_ms);
      const state = result.stdout.trim().split(/\s+/).at(-1);
      if (result.status === 0 && !result.timedOut) {
        if (state === 'stopped') return 'stopped';
        if (['running', 'paused', 'suspended'].includes(state ?? '')) return 'running';
      }
      const census = d.run(['list', '-a', '-j'], d.policy.timeout_ms);
      if (census.status !== 0 || census.timedOut) return 'unknown';
      try {
        const rows = JSON.parse(census.stdout);
        if (!Array.isArray(rows) || rows.some((r: any) => !r || typeof r.uuid !== 'string' || !/^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(r.uuid))) return 'unknown';
        if (!rows.some((r: { uuid: string }) => r.uuid.replace(/[{}]/g, '').toLowerCase() === vm.replace(/[{}]/g, '').toLowerCase())) return 'stopped';
      } catch { /* An unreadable census is not evidence of absence. */ }
      return 'unknown';
    },
    ownerAlive: d.places?.ownerAlive ?? (pid => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } }),
    usedMb: d.places?.usedMb ?? (() => null),
    now: () => Date.now(),
  };
}
export async function runOffice(action: string, carrier: string, n: number | undefined, d: OfficeDeps) {
  prlTarget({ prlHost: carrier, prlVm: d.base, prlSnapshot: d.policy.snapshot });
  if (!['up', 'down', 'status', 'add'].includes(action)) throw Error('Expected up, down, status or add');
  if (action === 'up' && (!Number.isInteger(n) || n! < d.policy.min_members || n! > d.policy.max_members)) throw Error('Member count outside office policy');
  mkdirSync(d.root, { recursive: true });
  const path = join(d.root, carrier + '.json');
  const read = (): Journal => {
    const j: Journal = existsSync(path) ? json(readFileSync(path, 'utf8')) as Journal : { carrier, base: d.base, members: [] };
    if (j.carrier !== carrier || j.base !== d.base || !Array.isArray(j.members)) throw Error('Invalid office journal');
    for (const m of j.members) {
      prlTarget({ prlHost: carrier, prlVm: m.name, prlSnapshot: d.policy.snapshot });
      if (m.name === d.base || !['creating', 'booting', 'prepared', 'retired'].includes(m.phase) ||
          (m.uuid !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(m.uuid))) throw Error('Invalid office member');
    }
    if (new Set(j.members.map(m => m.name)).size !== j.members.length) throw Error('Duplicate office member');
    return j;
  };
  const call = (args: string[]) => {
    const r = d.run(args, d.policy.timeout_ms);
    if (r.status !== 0 || r.timedOut) throw Error(`Carrier operation failed: ${args[0]}`);
    return r.stdout;
  };
  const stop = (name: string) => {
    if (call(['status', name]).trim().split(/\s+/).at(-1) !== 'stopped') call(['stop', name, '--kill', '--drop-state']);
  };
  if (action === 'status') {
    const j = read();
    const snapshotBuild = j.baseProvenance?.windowsBuild ?? 'unknown';
    let liveBuild = 'unknown';
    if (/^\d{1,10}$/.test(snapshotBuild)) {
      try {
        const r = d.run(['exec', d.base, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion').CurrentBuild"], Math.min(10_000, d.policy.timeout_ms));
        if (r.status === 0 && !r.timedOut && /^\d{1,10}$/.test(r.stdout.trim())) liveBuild = r.stdout.trim();
      } catch { /* A stopped or unreachable base cannot establish whether it changed. */ }
    }
    const baseChange = { status: liveBuild !== 'unknown' && liveBuild !== snapshotBuild ? 'changed' : 'unknown', snapshotBuild, liveBuild };
    return { ...j, baseChange, baseProvenance: j.baseProvenance ?? { name: 'unknown', id: 'unknown', date: 'unknown', windowsBuild: 'unknown' }, baseAge: baseAge(j.baseProvenance?.date ?? 'unknown', d.now?.() ?? Date.now()), states: j.members.map(m => ({ name: m.name,
      state: m.phase === 'retired' ? 'retired' : (() => { const r = d.run(['status', m.uuid ?? m.name], d.policy.timeout_ms); const state = r.stdout.trim().split(/\s+/).at(-1); return r.status === 0 && !r.timedOut && ['running', 'stopped', 'suspended', 'paused'].includes(state ?? '') ? state : 'unknown'; })() })) };
  }
  // Adds serialize on the carrier lock. Other operations keep their fail-fast behaviour.
  // Bound the wait and only retry the explicit busy signal; unknown lock errors fail closed.
  // Adds share one journal and carrier: wait for the current operation rather than
  // reading or modifying its in-flight state. Other lock failures remain fatal.
  const deadline = Date.now() + d.policy.timeout_ms;
  let lock: ReturnType<OfficeDeps['lock']>;
  for (;;) {
    try { lock = d.lock(); break; }
    catch (error) {
      if (action !== 'add' || !(error instanceof Error) || error.message !== 'vm-busy' || Date.now() >= deadline) throw error;
      // Give the current operation time to release the shared lock, bounded by the deadline.
      await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(0, deadline - Date.now()))));
    }
  }
  try {
    const j = read();
    if (j.base !== d.base || j.carrier !== carrier) throw Error('Office carrier/base changed; restore original facts before cleanup');
    const save = () => { j.readyCount = j.members.filter(m => m.phase === 'prepared').length; writeFileSync(path + '.next', JSON.stringify(j), { mode: 0o600, flush: true }); renameSync(path + '.next', path); debug.log('win.office', 'journal', j); };
    const census = () => {
      const rows = json(call(['list', '-a', '-j'])) as { name: string; uuid: string }[];
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r.name !== 'string' || typeof r.uuid !== 'string' || !/^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(r.uuid))) throw Error('Invalid carrier census');
      return rows.map(r => ({ name: r.name, uuid: r.uuid.replace(/[{}]/g, '').toLowerCase() }));
    };
    const cleanup = (members = j.members) => {
      for (const m of members.filter(m => m.phase !== 'retired')) {
        try {
          // Retire the row under the acquisition decision lock before touching the VM.
          // A live lease refuses retirement; once retired no new lease can be acquired.
          d.register(m.name, false);
          if (!m.deleted) {
            // A successful census distinguishes absent from an unreachable carrier, including ambiguous clone/delete results.
            const rows = census();
            if (!m.uuid) {
              if (rows.some(r => r.name === m.name)) throw Error('needs-human: unconfirmed clone ownership');
            } else {
              const named = rows.find(r => r.name === m.name);
              if (named && named.uuid !== m.uuid) throw Error('needs-human: clone identity changed');
              if (rows.some(r => r.name === d.base && r.uuid === m.uuid) || m.uuid === d.base.replace(/[{}]/g, '').toLowerCase()) throw Error('needs-human: base VM is protected');
              if (rows.some(r => r.uuid === m.uuid)) {
                m.deleting = true; save();
                stop(m.uuid);
                call(['delete', m.uuid]);
              }
            }
            m.deleted = true; save();
          }
          m.phase = 'retired'; delete m.error;
        } catch (e) { m.error = String(e); }
        save();
      }
    };
    if (action === 'down') { cleanup(); return j; }
    if (action === 'add') {
      const pending = j.members.filter(m => m.phase !== 'retired' && m.adding === true);
      const existing = j.members.filter(m => m.phase !== 'retired' && m.adding !== true);
      if (pending.length > 1 || existing.length < d.policy.min_members || existing.some(m => m.phase !== 'prepared' || m.error)) throw Error('Office is not ready for another member');
      if (pending.length) {
        cleanup(pending);
        if (pending.some(m => m.phase !== 'retired')) throw Error('Interrupted add cleanup pending');
      }
    }
    const active = j.members.filter(m => m.phase !== 'retired');
    if (action === 'up' && active.length) throw Error('Office already exists; inspect status or run down');
    if (action === 'add' && (active.length < d.policy.min_members || active.some(m => m.phase !== 'prepared' || m.error))) throw Error('Office is not ready for another member');
    if (action === 'add' && active.length >= d.policy.max_members) throw Error('Member count outside office policy');
    const availableGb = d.freeGb();
    const count = action === 'add' ? 1 : n!;
    const neededGb = count * d.policy.per_vm_gb;
    if (!Number.isFinite(availableGb) || availableGb < neededGb) {
      if (action === 'add') throw Error('Insufficient or unknown carrier free RAM');
      const fits = Number.isFinite(availableGb) ? Math.max(0, Math.floor(availableGb / d.policy.per_vm_gb)) : 0;
      throw Error(Number.isFinite(availableGb)
        ? `Insufficient carrier free RAM: ${availableGb.toFixed(2)} GB available, ${neededGb.toFixed(2)} GB needed for ${n} members; ${fits} would fit`
        : 'Insufficient or unknown carrier free RAM: availability was not measured; no members can be admitted');
    }
    let diskFree: number | null = null;
    try {
      if (d.diskFreePct) diskFree = d.diskFreePct();
      else { const disk = statfsSync('/'); diskFree = disk.blocks > 0 ? disk.bavail / disk.blocks * 100 : null; }
    } catch { /* Unavailable disk measurements must not admit clones. */ }
    if (diskFree === null || !Number.isFinite(diskFree) || diskFree < 0 || diskFree > 100)
      throw Error('Carrier free disk space is unknown; no members can be admitted');
    if (diskFree <= officeFanoutPolicy.pace.diskLowPct)
      throw Error('Insufficient carrier free disk space; no members can be admitted');
    const baseId = vmUuid(d.run, d.base);
    if (!baseId) throw Error('Base VM identity unknown');
    const snapshot = baseSnapshot(d.run, d.base, d.baseSnapshot);
    if ('reason' in snapshot) throw Error(snapshot.reason);
    if (action === 'add' && j.baseProvenance && j.baseProvenance.id !== snapshot.id) throw Error('Office snapshot differs from existing members; inspect existing provenance');
    if (action !== 'add') j.baseProvenance = { name: d.baseSnapshot, id: snapshot.id, date: snapshot.date ?? 'unknown', windowsBuild: 'unknown' };
    const prefix = randomUUID();
    const created: OfficeMember[] = Array.from({ length: action === 'add' ? 1 : n! }, (_, i) => ({ name: `${prefix}-${i + 1}`, phase: 'creating', ...(action === 'add' ? { adding: true } : {}) }));
    if (action === 'add') j.members.push(...created); else j.members = created;
    delete j.setupError;
    save(); // Persist intent before even the first clone (timeout may mean the clone actually exists).
    const failures: string[] = [];
    let buildRead = false;
    // Reserve the complete office before any member starts consuming measured free RAM.
    const groupSize = created.length; // The journal may append replacement members during retries.
    let admitted = 0, groupReady = false;
    let groupError: Error | undefined;
    let releaseGroup!: () => void;
    const group = new Promise<void>(resolve => { releaseGroup = resolve; });
    const failGroup = (error: unknown) => {
      if (!groupReady && !groupError) { groupError = error instanceof Error ? error : Error(String(error)); releaseGroup(); }
    };
    const prepareMember = async (m: OfficeMember, retry: boolean): Promise<void> => {
      let placeRequest: { book: string; id: string; world: PlaceWorld } | undefined;
      try {
        if (census().some(r => r.name === m.name)) throw Error('Clone name already exists');
        call(['clone', d.base, '--name', m.name, '--linked', '--id', snapshot.id, '--detach-external-hdd', 'yes']);
        const uuid = vmUuid(d.run, m.name);
        if (!uuid || uuid === baseId) throw Error('needs-human: clone identity unknown');
        m.uuid = uuid; m.phase = 'booting'; save();
        stop(uuid);
        markClone(d.run, uuid, {
          version: 1, owner: d.policy.actor, purpose: `Windows office member on ${carrier}`,
          createdAt: new Date(d.now?.() ?? Date.now()).toISOString(),
          expiresAt: 'not known',
          base: d.base, journalPath: path, memberName: m.name, lockPath: join(d.root, 'lock'),
        }, d.policy.timeout_ms);
        call(['set', uuid, '--memsize', String(d.policy.per_vm_gb * 1024)]);
        call(['set', uuid, '--startup-view', 'headless', '--clipboard-mode', 'off']);
        call(['set', uuid, '--shf-host-defined', 'off', '--shf-host', 'off']);
        if (!isolatedClone(d.run, uuid)) throw new IsolationError(`Clone ${uuid} settings unreadable or not isolated; refusing to start`);
        const settings = runnerPolicy().prl;
        const book = officePlacesPath(d);
        const world = officePlacesWorld(d);
        const since = world.now();
        const request = { id: randomUUID(), vm: uuid, mb: d.policy.per_vm_gb * 1024, owner: process.pid, since, until: since + settings.lock_ttl_sec * 1000 };
        placeRequest = { book, id: request.id, world };
        const admissionDeadline = Date.now() + d.policy.timeout_ms;
        let lastPosition = 0;
        for (;;) {
          if (groupError) throw groupError;
          const place = await requestPlace(book, request, d.policy.keepFreeMb, world);
          if (place.admitted) break;
          if (Date.now() >= admissionDeadline) throw Error('Timed out waiting for clone memory');
          if (place.position !== lastPosition) {
            console.error(`Waiting for clone memory: position ${place.position}; PCs holding places: ${place.blockers.join(', ') || 'none observed'}`);
            lastPosition = place.position;
          }
          // Recheck the FIFO after other jobs may have released memory, without busy-spinning.
          await (d.places?.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(Math.min(settings.exec_retry.base_ms, admissionDeadline - Date.now()));
        }
        if (!groupReady) {
          if (++admitted === groupSize) { groupReady = true; releaseGroup(); }
          await group;
          if (groupError) throw groupError;
        }
        await settlePlace(book, request.id, true, world);
        call(['start', uuid]);
        await settlePlace(book, request.id, true, world);
        try { await d.prepare(uuid); }
        catch (error) { if (action === 'add') throw Error('Guest preparation failed'); throw error; }
        // One read on a clone of the selected snapshot, not on the possibly changed base VM.
        // Observation failure is non-blocking and must never fabricate a build.
        if (!buildRead) {
          buildRead = true;
          try {
            const r = d.run(['exec', uuid, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion').CurrentBuild"], Math.min(10_000, d.policy.timeout_ms));
            if (r.status === 0 && !r.timedOut && /^\d{1,10}$/.test(r.stdout.trim())) j.baseProvenance!.windowsBuild = r.stdout.trim();
          } catch { /* unavailable: keep unknown and continue */ }
          save();
        }
        call(['snapshot', uuid, '--name', d.policy.snapshot]);
        d.register(m.name, true);
        m.phase = 'prepared'; delete m.adding; save();
      } catch (e) {
        if (!groupReady && (retry || !(e instanceof IsolationError))) failGroup(e);
        const reason = String(e);
        cleanup([m]);
        if (placeRequest) {
          try { await cancelPlace(placeRequest.book, placeRequest.id, placeRequest.world); }
          catch (error) { failGroup(error); throw error; }
        }
        if (m.phase !== 'retired') {
          const error = Error(`${reason}; cleanup pending: ${m.name}`);
          failGroup(error);
          throw error;
        }
        if (groupError) throw groupError;
        if (!retry) {
          const replacement: OfficeMember = { name: `${m.name}-retry`, phase: 'creating', ...(action === 'add' ? { adding: true } : {}) };
          j.members.push(replacement); save();
          return prepareMember(replacement, true);
        }
        failures.push(`${m.name}: ${reason}`);
        j.setupError = failures.join('; '); save();
      }
    };
    try {
      const results = await Promise.allSettled(created.map(m => prepareMember(m, false)));
      const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failure) throw failure.reason;
      if (j.members.filter(m => m.phase === 'prepared').length < (action === 'add' ? active.length + 1 : d.policy.min_members))
        throw Error(j.setupError ?? 'Below minimum ready members');
    } catch (e) {
      j.setupError = String(e); save();
      const targets = action === 'add' ? j.members.filter(m => !active.includes(m)) : j.members;
      cleanup(targets);
      throw Error(`${String(e)}; cleanup pending: ${targets.filter(m => m.phase !== 'retired').map(m => m.name).join(', ') || 'none'}`);
    }
    return j;
  } finally { lock.unlock(); }
}

export async function liveOfficeDeps(carrier: string): Promise<OfficeDeps> {
  // The inherited SSH carrier adapter does not meet the office HTTPS/Kerberos contract.
  if (carrier !== 'local') throw Error('needs-human: fixed-function HTTPS/Kerberos carrier transport required');
  const { resourceFacts } = await import('../kit/resource-facts/index.js');
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const p = officePolicy(), r = runnerPolicy().prl;
  const host = resourceFacts().hosts.find(h => h.host === carrier);
  const bases = host?.tags?.filter(t => t.startsWith(r.vm_tag + ':')) ?? [];
  if (bases.length !== 1) throw Error('Carrier must have exactly one base VM tag in world facts');
  const base = bases[0]!.slice(r.vm_tag.length + 1);
  const snapshots = host?.tags?.filter(t => t.startsWith(r.snapshot_tag + ':')) ?? [];
  if (snapshots.length !== 1) throw Error('Carrier must have exactly one existing base snapshot tag');
  prlTarget({ prlHost: carrier, prlVm: base, prlSnapshot: p.snapshot });
  const run = prlRun(carrier), sh = carrierSh(carrier);
  return {
    root: join(effectiveInstanceRoot(), 'win-office'), base, baseSnapshot: snapshots[0]!.slice(r.snapshot_tag.length + 1), run, policy: p,
    lock() {
      const lock = prlVmLock({ vm: base }, { run, sh, dir: r.lock_dir, ttlSec: r.lock_ttl_sec });
      if ('reason' in lock) throw Error(lock.reason);
      return lock;
    },
    freeGb() {
      const availableMb = readCarrierMemoryMb(sh);
      return availableMb === null ? NaN : availableMb / 1024;
    },
    prepare: name => prepareOfficeGuest(run, name, p),
    register: (name, active) => registerOfficeMember(carrier, base, name, active, p),
  };
}

export async function prepareOfficeGuest(run: PrlRun, name: string, p = officePolicy()) {
  const r = runnerPolicy().prl;
  const g = guest(run, name, p.timeout_ms, undefined, { settle: r.ready_settle });
  await g.ready(p.ready_ms); g.mkdir();
  if (g.visible(r.deny_guest_paths)) throw Error('Carrier home share visible in guest');
  const out = g.exec("$ErrorActionPreference='Stop'; & eln doctor --onboarding --json; if ($LASTEXITCODE -ne 0) { exit 1 }");
  const report = json(out.stdout) as { env?: { id: string; status: string; pwshRuntime?: { arch: string } }[] };
  if (!report.env?.some((row: { id: string; status: string; pwshRuntime?: { arch: string } }) => row.id === 'pwsh-runtime' && row.status === 'ok' && row.pwshRuntime?.arch === 'arm64'))
    throw Error('needs-human: private ARM64 PowerShell runtime unavailable; prepare the base with human consent');
}
export function registerOfficeMember(carrier: string, base: string, name: string, active: boolean, p = officePolicy(), deps: WriteDeps = {}) {
  const r = runnerPolicy().prl;
  if (!active) registerOfficeTestMachine(carrier, name, p.snapshot, false, deps);
  const result = writeHost({ op: active ? 'add' : 'retire', host: name, kind: 'vm', by: p.actor,
    reason: `Windows office on ${carrier}; base ${base}`,
    ...(active ? { addTags: ['role:win-test', 'os:windows', 'arch:arm64', `${r.vm_tag}:${name}`, `${r.snapshot_tag}:${p.snapshot}`] } : {}) },
  { ...deps, guard: row => active || !!row?.registered });
  if (!['applied', 'noop'].includes(result.result)) throw Error('Office member registry update failed');
  if (active) registerOfficeTestMachine(carrier, name, p.snapshot, true, deps);
}
