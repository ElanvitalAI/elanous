import { existsSync, readFileSync } from 'node:fs';
import type { PrlRun } from './win-scenario-prlctl-transport.js';

const PREFIX = 'elanous-clone-mark/v1 ';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type CloneMark = {
  version: 1;
  owner: string;
  purpose: string;
  createdAt: string;
  expiresAt: string;
  base: string;
  journalPath: string;
  memberName: string;
  lockPath: string;
};

type ListedVm = { name: string; uuid: string; description?: unknown; size?: unknown; diskUsage?: unknown; state?: unknown };

export function encodeCloneMark(mark: CloneMark): string {
  if (mark.version !== 1 || !mark.owner || !mark.purpose || !mark.base || !mark.memberName ||
      !mark.journalPath || !mark.lockPath || !Number.isFinite(Date.parse(mark.createdAt)) ||
      (mark.expiresAt !== 'not known' && !Number.isFinite(Date.parse(mark.expiresAt)))) throw Error('Invalid clone mark');
  return PREFIX + JSON.stringify(mark);
}

export function decodeCloneMark(description: unknown): CloneMark | undefined {
  if (typeof description !== 'string' || !description.startsWith(PREFIX)) return undefined;
  try {
    const mark = JSON.parse(description.slice(PREFIX.length)) as Partial<CloneMark>;
    if (mark.version !== 1 || typeof mark.owner !== 'string' || typeof mark.purpose !== 'string' ||
        typeof mark.createdAt !== 'string' || typeof mark.expiresAt !== 'string' || typeof mark.base !== 'string' ||
        typeof mark.journalPath !== 'string' || typeof mark.memberName !== 'string' || typeof mark.lockPath !== 'string' ||
        !mark.owner || !mark.purpose || !mark.base || !mark.memberName || !mark.journalPath || !mark.lockPath ||
        !Number.isFinite(Date.parse(mark.createdAt)) ||
        (mark.expiresAt !== 'not known' && !Number.isFinite(Date.parse(mark.expiresAt)))) return undefined;
    return mark as CloneMark;
  } catch { return undefined; }
}

export function markClone(run: PrlRun, uuid: string, mark: CloneMark, timeoutMs = 30_000) {
  if (!UUID.test(uuid)) throw Error('Clone identity unknown');
  const result = run(['set', uuid, '--description', encodeCloneMark(mark)], timeoutMs);
  if (result.status !== 0 || result.timedOut) throw Error('Clone mark could not be written');
}

function parseRows(stdout: string): ListedVm[] {
  let data: unknown;
  try { data = JSON.parse(stdout); } catch { throw Error('Parallels VM list unreadable'); }
  const valid = (row: unknown): row is ListedVm => {
    if (!row || typeof row !== 'object') return false;
    const candidate = row as Record<string, unknown>;
    return typeof candidate.name === 'string' && typeof candidate.uuid === 'string' &&
      (UUID.test(candidate.uuid) || /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i.test(candidate.uuid));
  };
  if (!Array.isArray(data) || !data.every(valid)) throw Error('Parallels VM list invalid');
  return data;
}

export function readCloneCensus(run: PrlRun, timeoutMs = 30_000) {
  const result = run(['list', '-a', '-j'], timeoutMs);
  if (result.status !== 0 || result.timedOut) throw Error('Parallels VM list unavailable');
  return parseRows(result.stdout).map(row => ({
    ...row,
    mark: decodeCloneMark(row.description),
  }));
}

export function cloneAge(createdAt: string, now = Date.now()): string {
  const age = Math.max(0, now - Date.parse(createdAt));
  const days = Math.floor(age / 86_400_000);
  if (days) return `${days}d`;
  const hours = Math.floor(age / 3_600_000);
  if (hours) return `${hours}h`;
  return `${Math.floor(age / 60_000)}m`;
}

export function measuredSize(row: ListedVm): string {
  const value = row.diskUsage ?? row.size;
  return typeof value === 'number' && Number.isFinite(value) ? `${value} B` : typeof value === 'string' && value ? value : 'not known';
}

export function journalIsAlive(mark: CloneMark): boolean {
  if (!existsSync(mark.journalPath)) return false;
  try {
    const journal = JSON.parse(readFileSync(mark.journalPath, 'utf8')) as { members?: { name?: string; phase?: string }[] };
    return journal.members?.some(member => member.name === mark.memberName && member.phase !== 'retired') === true;
  } catch { return true; }
}

export function lockIsAlive(mark: CloneMark): boolean { return existsSync(mark.lockPath); }

export function sweepCandidate(row: ReturnType<typeof readCloneCensus>[number], now = Date.now()) {
  return !!row.mark && row.mark.expiresAt !== 'not known' && Date.parse(row.mark.expiresAt) <= now &&
    !journalIsAlive(row.mark) && !lockIsAlive(row.mark);
}
