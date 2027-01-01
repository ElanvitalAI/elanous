// Observation: office journal + carrier census. Judgment: policy bounds + free RAM order.
// Recovery: clean up failed new clones without touching healthy members; retain failed deletes.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { baseSnapshot, prlTarget, vmUuid } from './win-scenario-prlctl-transport.js';
import type { OfficeDeps, OfficeMember } from './win-office.js';

export type OfficeMemberAction = 'add' | 'remove' | 'replace';
export type OfficeMemberDeps = OfficeDeps & {
  waitForPart?(member: string): Promise<void>;
  handBackPart?(member: string): Promise<void>;
  signal?: AbortSignal;
};
type Journal = { carrier: string; base: string; members: OfficeMember[]; baseProvenance?: unknown; setupError?: string; readyCount?: number };

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PHASES = new Set(['creating', 'booting', 'prepared', 'retired']);

function json(text: string): unknown {
  try { return JSON.parse(text); } catch { throw Error('Expected valid JSON office data; observed unreadable text'); }
}

export async function runOfficeMember(
  action: OfficeMemberAction,
  carrier: string,
  target: string | undefined,
  now: boolean,
  d: OfficeMemberDeps,
): Promise<Journal> {
  prlTarget({ prlHost: carrier, prlVm: d.base, prlSnapshot: d.policy.snapshot });
  mkdirSync(d.root, { recursive: true });
  const path = join(d.root, carrier + '.json');
  const checkAborted = () => { if (d.signal?.aborted) throw Error('Expected completed member change; observed aborted mid-command'); };
  const read = (): Journal => {
    if (!existsSync(path)) throw Error('Expected existing office journal; observed none (run up first)');
    const j = json(readFileSync(path, 'utf8')) as Journal;
    if (j.carrier !== carrier || j.base !== d.base || !Array.isArray(j.members)) throw Error('Invalid office journal');
    for (const m of j.members) {
      prlTarget({ prlHost: carrier, prlVm: m.name, prlSnapshot: d.policy.snapshot });
      if (m.name === d.base || !PHASES.has(m.phase) || (m.uuid !== undefined && !UUID_RE.test(m.uuid))) throw Error('Invalid office member');
    }
    if (new Set(j.members.map(m => m.name)).size !== j.members.length) throw Error('Duplicate office member');
    return j;
  };
  const callRaw = (args: string[]) => {
    const r = d.run(args, d.policy.timeout_ms);
    if (r.status !== 0 || r.timedOut) {
      throw Error(`Carrier operation failed: expected status 0 for ${args[0]}, observed status=${String(r.status)} timedOut=${Boolean(r.timedOut)}`);
    }
    return r.stdout;
  };
  const call = (args: string[]) => {
    checkAborted();
    return callRaw(args);
  };
  const stop = (name: string, allowAborted = false) => {
    const execCall = allowAborted ? callRaw : call;
    if (execCall(['status', name]).trim().split(/\s+/).at(-1) !== 'stopped') execCall(['stop', name, '--kill', '--drop-state']);
  };

  const lock = d.lock();
  try {
    const j = read();
    const save = () => {
      j.readyCount = j.members.filter(m => m.phase === 'prepared').length;
      writeFileSync(path + '.next', JSON.stringify(j), { mode: 0o600, flush: true });
      renameSync(path + '.next', path);
      debug.log('win.office', 'journal', j);
    };
    const census = (allowAborted = false) => {
      const rows = json((allowAborted ? callRaw : call)(['list', '-a', '-j'])) as { name: string; uuid: string }[];
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r.name !== 'string' || typeof r.uuid !== 'string' || !/^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(r.uuid))) {
        throw Error('Invalid carrier census');
      }
      return rows.map(r => ({ name: r.name, uuid: r.uuid.replace(/[{}]/g, '').toLowerCase() }));
    };
    const cleanupOne = (m: OfficeMember) => {
      try {
        if (!m.deleted) {
          const rows = census(true);
          if (!m.uuid) {
            if (rows.some(r => r.name === m.name)) throw Error('needs-human: unconfirmed clone ownership');
          } else {
            if (rows.some(r => r.name === d.base && r.uuid === m.uuid) || m.uuid === d.base.replace(/[{}]/g, '').toLowerCase()) {
              throw Error('needs-human: base VM is protected');
            }
            if (rows.some(r => r.uuid === m.uuid)) {
              m.deleting = true; save();
              stop(m.uuid, true);
              callRaw(['delete', m.uuid]);
            }
          }
          m.deleted = true; save();
        }
        d.register(m.name, false);
        m.phase = 'retired'; delete m.error;
      } catch (e) { m.error = String(e); }
      save();
    };
    const admitNewMember = async () => {
      checkAborted();
      const availableGb = d.freeGb();
      const neededGb = d.policy.per_vm_gb;
      if (!Number.isFinite(availableGb) || availableGb < neededGb) {
        throw Error(Number.isFinite(availableGb)
          ? `Insufficient carrier free RAM: ${availableGb.toFixed(2)} GB available, ${neededGb.toFixed(2)} GB needed for 1 member`
          : 'Insufficient or unknown carrier free RAM: availability was not measured; no members can be admitted');
      }
      const baseId = vmUuid(d.run, d.base);
      if (!baseId) throw Error('Base VM identity unknown');
      const snapshot = baseSnapshot(d.run, d.base, d.baseSnapshot);
      if ('reason' in snapshot) throw Error(snapshot.reason);
      const m: OfficeMember = { name: `${randomUUID()}-1`, phase: 'creating' };
      j.members.push(m);
      save();
      try {
        if (census().some(r => r.name === m.name)) throw Error('Clone name already exists');
        call(['clone', d.base, '--name', m.name, '--linked', '--id', snapshot.id, '--detach-external-hdd', 'yes']);
        const uuid = vmUuid(d.run, m.name);
        if (!uuid || uuid === baseId) throw Error('needs-human: clone identity unknown');
        m.uuid = uuid; m.phase = 'booting'; save();
        stop(uuid);
        call(['set', uuid, '--memsize', String(d.policy.per_vm_gb * 1024)]);
        call(['start', uuid]);
        checkAborted();
        try { await d.prepare(uuid); }
        catch { throw Error('Guest preparation failed'); }
        checkAborted();
        call(['snapshot', uuid, '--name', d.policy.snapshot]);
        d.register(m.name, true);
        m.phase = 'prepared'; save();
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        const reason = raw.replace(/^Expected [^;]+; observed /, '');
        cleanupOne(m);
        if (m.phase !== 'retired') throw Error(`Expected new member ${m.name} prepared or retired; observed ${reason}; cleanup pending: ${m.name}`);
        throw Error(`Expected new member ${m.name} prepared; observed ${reason}`);
      }
    };
    const resolveTarget = (active: OfficeMember[]) => {
      if (!target) throw Error('Expected member name or 1-based index; observed none');
      if (/^[1-9]\d*$/.test(target)) {
        const idx = Number(target) - 1;
        if (idx >= active.length) throw Error(`Expected active member #${target} within 1..${active.length}; observed ${active.length} active members`);
        return active[idx]!;
      }
      const found = active.find(m => m.name === target);
      if (!found) throw Error(`Expected active member "${target}"; observed [${active.map(m => m.name).join(', ')}]`);
      return found;
    };

    const active = j.members.filter(m => m.phase !== 'retired');
    if (action === 'add') {
      if (active.length === 0) throw Error('Expected standing office; observed 0 active members (run up first)');
      if (active.length + 1 > d.policy.max_members) {
        throw Error(`Expected at most ${d.policy.max_members} members; observed ${active.length} active, cannot add`);
      }
      await admitNewMember();
      return j;
    }

    const m = resolveTarget(active);
    if ((action === 'replace' || now) && !d.handBackPart) throw Error('Cannot change member: work handback is unavailable');
    if (action === 'remove' && !now && !d.waitForPart) throw Error('Cannot remove member: work drain is unavailable');
    if (action === 'remove') {
      if (active.length - 1 < d.policy.min_members) {
        throw Error(`Expected at least ${d.policy.min_members} members without down; observed ${active.length} active, cannot remove ${m.name}`);
      }
      if (now) await d.handBackPart?.(m.name);
      else await d.waitForPart?.(m.name);
      checkAborted();
      cleanupOne(m);
      if (m.phase !== 'retired') throw Error(`Expected member ${m.name} retired; observed ${m.error ?? m.phase}`);
      return j;
    }

    // replace: make new first when memory allows, else remove first.
    const availableGb = d.freeGb();
    if (!Number.isFinite(availableGb)) {
      throw Error('Insufficient or unknown carrier free RAM: availability was not measured; no members can be admitted');
    }
    if (availableGb >= d.policy.per_vm_gb) {
      await admitNewMember();
      await d.handBackPart?.(m.name);
      checkAborted();
      cleanupOne(m);
      if (m.phase !== 'retired') throw Error(`Expected replaced member ${m.name} retired; observed ${m.error ?? m.phase}`);
    } else {
      await d.handBackPart?.(m.name);
      checkAborted();
      cleanupOne(m);
      if (m.phase !== 'retired') throw Error(`Expected member ${m.name} retired before replacement; observed ${m.error ?? m.phase}`);
      await admitNewMember();
    }
    return j;
  } finally { lock.unlock(); }
}
