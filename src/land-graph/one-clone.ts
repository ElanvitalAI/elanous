import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { baseSnapshot, guest, prlTarget, vmUuid, type PrlRun } from './win-scenario-prlctl-transport.js';

export type CloneJob = { host: string; base: string; snapshot: string; script: string; artifacts: string[]; output: string; timeoutMs?: number };
export type CloneDeps = { run: PrlRun; now?: () => Date; id?: () => string };
type Journal = { version: 1; host: string; base: string; baseUuid: string; name: string; preUuids?: string[]; uuid?: string; stage: string; timestamps: Record<string, string>; error?: string; artifacts?: Array<{ name: string; sha256: string }> };
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const norm = (s: string) => s.replace(/^\{|\}$/g, '').toLowerCase();
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
function save(path: string, j: Journal) {
  const tmp = path + '.next';
  // ps1-encoding: not-ps1 clone journal JSON
  writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600, flush: true });
  renameSync(tmp, path);
  const fd = openSync(dirname(path), 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
}
function census(run: PrlRun) {
  const r = run(['list', '-a', '-j'], 30_000);
  if (r.status !== 0 || r.timedOut) throw Error('VM census unavailable');
  const rows: unknown = JSON.parse(r.stdout);
  if (!Array.isArray(rows) || rows.some(x => !x || typeof x.name !== 'string' || typeof x.uuid !== 'string' || !uuidPattern.test(norm(x.uuid)))) throw Error('Invalid VM census');
  return rows as Array<{ name: string; uuid: string }>;
}
function validate(j: Journal) {
  if (j.version !== 1 || typeof j.host !== 'string' || typeof j.base !== 'string' || typeof j.name !== 'string' || !/^eln-job-[0-9a-f-]{36}$/i.test(j.name) || !uuidPattern.test(j.baseUuid) || (j.uuid !== undefined && (!uuidPattern.test(j.uuid) || norm(j.uuid) === norm(j.baseUuid))) || (j.preUuids !== undefined && (!Array.isArray(j.preUuids) || j.preUuids.some(u => typeof u !== 'string' || !uuidPattern.test(norm(u)))))) throw Error('Invalid clone journal');
  prlTarget({ prlHost: j.host, prlVm: j.base, prlSnapshot: 'valid' });
}
/** Recovery deletes only a UUID durably recorded before any destructive action. */
export function recoverOneClone(path: string, d: CloneDeps): Journal {
  const j = JSON.parse(readFileSync(path, 'utf8')) as Journal; validate(j);
  if (j.stage === 'deleted') return j;
  try {
    const rows = census(d.run);
    if (!j.uuid) {
      const nameMatches = rows.filter(r => r.name === j.name);
      if (nameMatches.length > 1) throw Error('identity ambiguous; manual inspection required');
      if (nameMatches.length === 1) {
        if (!j.preUuids) throw Error('identity not journaled; manual inspection required');
        const candidate = norm(nameMatches[0]!.uuid);
        const preSet = new Set(j.preUuids.map(norm));
        if (candidate === norm(j.baseUuid) || preSet.has(candidate)) throw Error('identity mismatch; manual inspection required');
        if (rows.filter(r => norm(r.uuid) === candidate).length !== 1) throw Error('identity ambiguous; manual inspection required');
        const queried = vmUuid(d.run, j.name);
        if (!queried || queried !== candidate) throw Error('identity unverified; manual inspection required');
        j.uuid = candidate;
        j.timestamps.identified ??= (d.now?.() ?? new Date()).toISOString();
        save(path, j);
      }
    }
    if (j.uuid) {
      const targetUuid = norm(j.uuid);
      const matches = rows.filter(r => norm(r.uuid) === targetUuid);
      if (matches.length > 1 || (matches.length === 1 && matches[0]!.name !== j.name) || rows.some(r => r.name === j.name && norm(r.uuid) !== targetUuid)) throw Error('identity mismatch; manual inspection required');
      if (matches.length) {
        const stop = d.run(['stop', targetUuid, '--kill', '--drop-state'], 120_000);
        if (stop.status !== 0 || stop.timedOut) {
          const status = d.run(['status', targetUuid], 30_000);
          if (status.status !== 0 || status.timedOut || !/\bstopped\s*$/i.test(status.stdout)) throw Error('stop failed');
        }
        const del = d.run(['delete', targetUuid], 120_000);
        if (del.status !== 0 || del.timedOut) throw Error('delete failed');
      }
    }
    j.stage = 'deleted'; j.timestamps.deleted = (d.now?.() ?? new Date()).toISOString(); delete j.error; save(path, j); return j;
  } catch (e) { j.error = `cleanup ${j.name}: ${message(e)}`; save(path, j); throw Error(j.error); }
}
/** One script on one disposable clone. Dependencies are injectable; never runs without an explicit call. */
export async function runOneClone(job: CloneJob, d: CloneDeps) {
  prlTarget({ prlHost: job.host, prlVm: job.base, prlSnapshot: job.snapshot });
  if (!job.artifacts.every(x => /^[\w][\w.-]*$/.test(x) && x !== '.' && x !== '..') || new Set(job.artifacts).size !== job.artifacts.length) throw Error('Invalid artifact names');
  const script = readFileSync(job.script);
  const baseUuid = vmUuid(d.run, job.base); if (!baseUuid) throw Error('Base UUID unknown');
  const snapshot = baseSnapshot(d.run, job.base, job.snapshot); if ('reason' in snapshot) throw Error(snapshot.reason);
  const id = d.id?.() ?? randomUUID(); if (!uuidPattern.test(id)) throw Error('Invalid job ID');
  const name = `eln-job-${id.toLowerCase()}`;
  const preRows = census(d.run);
  if (preRows.some(r => r.name === name)) throw Error('Clone name already exists');
  const preUuids = [...new Set(preRows.map(r => norm(r.uuid)))];
  const dir = resolve(job.output, id); mkdirSync(dir, { recursive: false, mode: 0o700 });
  const path = join(dir, 'journal.json');
  const j: Journal = { version: 1, host: job.host, base: job.base, baseUuid, name, preUuids, stage: 'intent', timestamps: {} };
  const stage = (s: string) => { j.stage = s; j.timestamps[s] = (d.now?.() ?? new Date()).toISOString(); save(path, j); };
  stage('intent');
  let failure: unknown;
  try {
    const clone = d.run(['clone', job.base, '--name', name, '--linked', '--id', snapshot.id, '--detach-external-hdd', 'yes'], job.timeoutMs ?? 120_000);
    if (clone.status !== 0 || clone.timedOut) throw Error('Clone creation failed or outcome unknown');
    const uuid = vmUuid(d.run, name); if (!uuid || uuid === baseUuid) throw Error('Clone UUID unknown');
    const rows = census(d.run); if (rows.filter(r => r.name === name && norm(r.uuid) === uuid).length !== 1 || rows.filter(r => norm(r.uuid) === uuid).length !== 1) throw Error('Clone identity unverified');
    j.uuid = uuid; stage('created');
    const start = d.run(['start', uuid], job.timeoutMs ?? 120_000); if (start.status !== 0 || start.timedOut) throw Error('Clone start failed'); stage('started');
    const g = guest(d.run, uuid, job.timeoutMs ?? 120_000); await g.ready(); g.mkdir(); stage('ready');
    g.put('job.ps1', script); stage('uploaded');
    g.script('job.ps1'); stage('executed');
    // ps1-encoding: not-ps1 preserve guest artifact bytes and their recorded digests
    j.artifacts = job.artifacts.map(name => { const bytes = g.get(name); writeFileSync(join(dir, basename(name)), bytes, { mode: 0o600, flush: true }); return { name, sha256: createHash('sha256').update(bytes).digest('hex') }; }); stage('collected');
  } catch (e) { failure = e; j.error = message(e); save(path, j); }
  try { recoverOneClone(path, d); } catch (e) { throw Error(`${failure ? message(failure) + '; ' : ''}${message(e)}; journal: ${path}`); }
  if (failure) throw Error(`${message(failure)}; journal: ${path}`);
  return { journal: path, output: dir, artifacts: j.artifacts ?? [], timestamps: (JSON.parse(readFileSync(path, 'utf8')) as Journal).timestamps };
}
