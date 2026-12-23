// Observation: durable member phases + carrier status. Judgment: RAM policy + guest doctor.
// Recovery: delete only journaled clones; retain failed cleanup for `down` retry.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { carrierSh, guest, prlRun, prlTarget, prlVmLock, vmUuid, baseSnapshot, type PrlRun } from './win-scenario-prlctl-transport.js';
import { writeHost, type WriteDeps } from '../resource-ledger/host-registry.js';
import { runnerPolicy } from './win-receipt-runner-policy.js';
import { policiesDir } from '../kit/ops-values/reader.js';

function json(text: string): unknown { try { return JSON.parse(text); } catch { throw Error('Unreadable office data'); } }
export function officePolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'win-office.yaml'), 'utf8'));
  for (const k of ['per_vm_gb', 'ready_ms', 'timeout_ms', 'min_members', 'max_members'] as const) {
    if (!Number.isFinite(p[k]) || !Number.isFinite(p.limits[k]) || p.limits[k] < 1) throw Error('Invalid office policy');
    p[k] = Math.min(p.limits[k], Math.max(1, p[k]));
  }
  if (!Number.isInteger(p.min_members) || !Number.isInteger(p.max_members) || p.min_members > p.max_members) throw Error('Invalid member limits');
  if (!/^[\w.-]+$/.test(p.snapshot) || typeof p.actor !== 'string') throw Error('Invalid office policy');
  return p as { per_vm_gb: number; ready_ms: number; timeout_ms: number; min_members: number; max_members: number; snapshot: string; actor: string };
}
export type OfficeMember = { name: string; phase: 'creating' | 'booting' | 'prepared' | 'retired'; uuid?: string; deleting?: boolean; deleted?: boolean; error?: string };
/** `setupError` = why the last `up` failed; it outlives a clean rollback and is replaced only by the next `up`. */
type Journal = { carrier: string; base: string; members: OfficeMember[]; setupError?: string };
export type OfficeDeps = {
  root: string; base: string; baseSnapshot: string; run: PrlRun; policy: ReturnType<typeof officePolicy>;
  lock(): { unlock(): void }; freeGb(): number;
  prepare(name: string): Promise<void>;
  register(name: string, active: boolean): void;
};
export async function runOffice(action: string, carrier: string, n: number | undefined, d: OfficeDeps) {
  prlTarget({ prlHost: carrier, prlVm: d.base, prlSnapshot: d.policy.snapshot });
  if (!['up', 'down', 'status'].includes(action)) throw Error('Expected up, down or status');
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
    return { ...j, states: j.members.map(m => ({ name: m.name,
      state: m.phase === 'retired' ? 'retired' : (() => { const r = d.run(['status', m.uuid ?? m.name], d.policy.timeout_ms); const state = r.stdout.trim().split(/\s+/).at(-1); return r.status === 0 && !r.timedOut && ['running', 'stopped', 'suspended', 'paused'].includes(state ?? '') ? state : 'unknown'; })() })) };
  }
  const lock = d.lock();
  try {
    const j = read();
    if (j.base !== d.base || j.carrier !== carrier) throw Error('Office carrier/base changed; restore original facts before cleanup');
    const save = () => { writeFileSync(path + '.next', JSON.stringify(j), { mode: 0o600, flush: true }); renameSync(path + '.next', path); debug.log('win.office', 'journal', j); };
    const census = () => {
      const rows = json(call(['list', '-a', '-j'])) as { name: string; uuid: string }[];
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r.name !== 'string' || typeof r.uuid !== 'string' || !/^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(r.uuid))) throw Error('Invalid carrier census');
      return rows.map(r => ({ name: r.name, uuid: r.uuid.replace(/[{}]/g, '').toLowerCase() }));
    };
    const cleanup = () => {
      for (const m of j.members.filter(m => m.phase !== 'retired')) {
        try {
          if (!m.deleted) {
            // A successful census distinguishes absent from an unreachable carrier, including ambiguous clone/delete results.
            const rows = census();
            if (!m.uuid) {
              if (rows.some(r => r.name === m.name)) throw Error('needs-human: unconfirmed clone ownership');
            } else {
              if (rows.some(r => r.name === d.base && r.uuid === m.uuid) || m.uuid === d.base.replace(/[{}]/g, '').toLowerCase()) throw Error('needs-human: base VM is protected');
              if (rows.some(r => r.uuid === m.uuid)) {
                m.deleting = true; save();
                stop(m.uuid);
                call(['delete', m.uuid]);
              }
            }
            m.deleted = true; save();
          }
          d.register(m.name, false);
          m.phase = 'retired'; delete m.error;
        } catch (e) { m.error = String(e); }
        save();
      }
    };
    if (action === 'down') { cleanup(); return j; }
    if (j.members.some(m => m.phase !== 'retired')) throw Error('Office already exists; inspect status or run down');
    const free = d.freeGb();
    if (!Number.isFinite(free) || free < n! * d.policy.per_vm_gb) throw Error('Insufficient or unknown carrier free RAM');
    const baseId = vmUuid(d.run, d.base);
    if (!baseId) throw Error('Base VM identity unknown');
    const snapshot = baseSnapshot(d.run, d.base, d.baseSnapshot);
    if ('reason' in snapshot) throw Error(snapshot.reason);
    const prefix = randomUUID();
    j.members = Array.from({ length: n! }, (_, i) => ({ name: `${prefix}-${i + 1}`, phase: 'creating' }));
    delete j.setupError;
    save(); // Persist intent before even the first clone (timeout may mean the clone actually exists).
    try {
      for (const m of j.members) {
        if (census().some(r => r.name === m.name)) throw Error('Clone name already exists');
        call(['clone', d.base, '--name', m.name, '--linked', '--id', snapshot.id, '--detach-external-hdd', 'yes']);
        const uuid = vmUuid(d.run, m.name);
        if (!uuid || uuid === baseId) throw Error('needs-human: clone identity unknown');
        m.uuid = uuid; m.phase = 'booting'; save();
        stop(m.uuid); // Linked clones can inherit a suspended base; discard only the clone's saved state.
        call(['set', m.uuid, '--memsize', String(d.policy.per_vm_gb * 1024)]);
        call(['start', m.uuid]);
        await d.prepare(m.uuid);
        call(['snapshot', m.uuid, '--name', d.policy.snapshot]);
        d.register(m.name, true);
        m.phase = 'prepared'; save();
      }
    } catch (e) { j.setupError = String(e); save(); cleanup(); throw Error(`${String(e)}; cleanup pending: ${j.members.filter(m => m.phase !== 'retired').map(m => m.name).join(', ') || 'none'}`); }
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
      const out = sh('vm_stat');
      const page = /page size of (\d+) bytes/.exec(out.stdout);
      const free = /Pages free:\s+(\d+)/.exec(out.stdout);
      return out.status === 0 && page && free ? Number(page[1]) * Number(free[1]) / 1024 ** 3 : NaN;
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
  const result = writeHost({ op: active ? 'add' : 'retire', host: name, kind: 'vm', by: p.actor,
    reason: `Windows office on ${carrier}; base ${base}`,
    ...(active ? { addTags: ['role:win-test', 'os:windows', 'arch:arm64', `${r.vm_tag}:${name}`, `${r.snapshot_tag}:${p.snapshot}`] } : {}) },
  { ...deps, guard: row => active || !!row?.registered });
  if (!['applied', 'noop'].includes(result.result)) throw Error('Office member registry update failed');
}
