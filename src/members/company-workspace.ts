// WORKSPACE-COMPANY-FIRST — a company workspace travels with every studio (내부 문서 `STUDIOS` §1).
// One file holds the members, their roles, the vault, the spending limit and the record. A studio question
// reads that file again, so a member who was removed is refused at the next question. A file that cannot be
// read is «could not read», never an empty company and never an open studio.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export const COMPANY_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

/** What a role may see. A viewer reads the vault. A member may also spend, up to the limit. An admin also reads the record. An owner also sees who is in. */
export const ROLE_SEES: Readonly<Record<CompanyRole, readonly string[]>> = {
  viewer: ['vault'],
  member: ['vault', 'spend'],
  admin: ['vault', 'spend', 'record'],
  owner: ['vault', 'spend', 'record', 'members'],
};

export interface CompanyMember {
  readonly id: string;
  readonly role: CompanyRole;
}

export interface CompanyRecordEntry {
  readonly at: string;
  readonly who: string;
  readonly what: string;
}

export interface CompanyWorkspace {
  readonly schema: 'company-workspace@1';
  readonly id: string;
  readonly name: string;
  readonly members: readonly CompanyMember[];
  readonly vault: { readonly id: string };
  readonly spendingLimit: number;
  readonly record: readonly CompanyRecordEntry[];
}

export type CompanyWorkspaceRead =
  | { readonly ok: true; readonly workspace: CompanyWorkspace | null }
  | { readonly ok: false; readonly reason: 'could not read' };

export type CompanyLook = { readonly allowed: boolean; readonly reason: string; readonly sees: readonly string[]; readonly role?: CompanyRole };

const FILE_NAME = 'company-workspace.json';
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;

export function defaultCompanyWorkspacePath(): string {
  return join(elanousStateRoot(), FILE_NAME);
}

function isRole(value: unknown): value is CompanyRole {
  return (COMPANY_ROLES as readonly unknown[]).includes(value);
}

function isMember(value: unknown): value is CompanyMember {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && ID.test(row.id) && isRole(row.role)
    && Object.keys(row).every(key => key === 'id' || key === 'role');
}

function isEntry(value: unknown): value is CompanyRecordEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.at === 'string' && row.at.length > 0 && row.at.length <= 40
    && typeof row.who === 'string' && ID.test(row.who)
    && typeof row.what === 'string' && row.what.length > 0 && row.what.length <= 200
    && Object.keys(row).every(key => key === 'at' || key === 'who' || key === 'what');
}

/** A stored file is this workspace, or it is not. An old shape, another file, or a broken line is refused. */
export function parseCompanyWorkspace(value: unknown): CompanyWorkspace | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const known = new Set(['schema', 'id', 'name', 'members', 'vault', 'spendingLimit', 'record']);
  if (Object.keys(row).some(key => !known.has(key))) return null;
  if (row.schema !== 'company-workspace@1') return null;
  if (typeof row.id !== 'string' || !ID.test(row.id)) return null;
  if (typeof row.name !== 'string' || row.name.trim().length === 0 || row.name.length > 80) return null;
  if (!Array.isArray(row.members) || row.members.length === 0 || row.members.length > 500 || !row.members.every(isMember)) return null;
  const ids = row.members.map(member => (member as CompanyMember).id);
  if (new Set(ids).size !== ids.length) return null;
  if (!row.members.some(member => (member as CompanyMember).role === 'owner')) return null;
  const vault = row.vault;
  if (!vault || typeof vault !== 'object' || Array.isArray(vault)) return null;
  const vaultRow = vault as Record<string, unknown>;
  if (typeof vaultRow.id !== 'string' || !ID.test(vaultRow.id) || Object.keys(vaultRow).some(key => key !== 'id')) return null;
  if (typeof row.spendingLimit !== 'number' || !Number.isSafeInteger(row.spendingLimit) || row.spendingLimit < 0) return null;
  if (!Array.isArray(row.record) || row.record.length > 1000 || !row.record.every(isEntry)) return null;
  return {
    schema: 'company-workspace@1',
    id: row.id,
    name: row.name,
    members: row.members.map(member => ({ id: (member as CompanyMember).id, role: (member as CompanyMember).role })),
    vault: { id: vaultRow.id },
    spendingLimit: row.spendingLimit,
    record: row.record.map(entry => ({
      at: (entry as CompanyRecordEntry).at,
      who: (entry as CompanyRecordEntry).who,
      what: (entry as CompanyRecordEntry).what,
    })),
  };
}

export interface CompanyWorkspaceStore {
  readonly path: string;
  /** The file as it is now. Missing is null. Unreadable or not this shape is «could not read». */
  read(): CompanyWorkspaceRead;
  /** Make the workspace. Opening the same id again returns the one already there and does not write a second one. */
  open(input: { readonly id: string; readonly name: string; readonly ownerId: string; readonly spendingLimit: number }): Promise<CompanyWorkspaceRead>;
  /** Put a person in, or change their role. Only an owner who is still in may do this. */
  addMember(actorId: string, member: CompanyMember): Promise<CompanyWorkspaceRead>;
  /** Take a person out and write it in the record. Their next question finds them gone. */
  removeMember(actorId: string, memberId: string): Promise<CompanyWorkspaceRead>;
  /** What this person may see in this studio right now. Gone, or a file that cannot be read, sees nothing. */
  sees(memberId: string, studioId: string): CompanyLook;
  /** Spend one unit when the role may spend and the recorded spends are still under the limit. */
  spend(memberId: string, studioId: string): Promise<{ readonly allowed: boolean; readonly reason: string }>;
}

export interface CompanyWorkspaceStoreOptions {
  readonly path?: string;
  readonly now?: () => Date;
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

const unread = (): CompanyWorkspaceRead => ({ ok: false, reason: 'could not read' });
const closed = (reason: string): CompanyLook => ({ allowed: false, reason, sees: [] });
const ABSENT = 'There is no company workspace.';
const UNREADABLE = new Set(['The company workspace could not be read.', 'This studio is not known.', ABSENT]);

function memberOf(workspace: CompanyWorkspace, memberId: string): CompanyMember | undefined {
  return workspace.members.find(member => member.id === memberId);
}

/** One chain per file path, so two questions at once cannot both pass the limit between the read and the write. */
const chains = new Map<string, Promise<unknown>>();

function oneAtATime<T>(path: string, work: () => T): Promise<T> {
  const previous = chains.get(path) ?? Promise.resolve();
  const run = previous.then(work, work);
  const settled = run.then(() => undefined, () => undefined);
  chains.set(path, settled);
  void settled.then(() => { if (chains.get(path) === settled) chains.delete(path); });
  return run;
}

export function createCompanyWorkspaceStore(options: CompanyWorkspaceStoreOptions = {}): CompanyWorkspaceStore {
  const path = options.path ?? defaultCompanyWorkspacePath();
  const now = options.now ?? (() => new Date());

  const read = (): CompanyWorkspaceRead => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: true, workspace: null } : unread();
    }
    try {
      const workspace = parseCompanyWorkspace(JSON.parse(text));
      return workspace ? { ok: true, workspace } : unread();
    } catch {
      return unread();
    }
  };

  const save = (workspace: CompanyWorkspace): CompanyWorkspaceRead => {
    // Never replace a valid file with a state that the next read cannot parse (for example,
    // when the member or record cap has been reached).
    if (!parseCompanyWorkspace(workspace)) return unread();
    try {
      writeAtomic(path, workspace);
    } catch {
      return unread();
    }
    return read();
  };

  const sees = (memberId: string, studioId: string): CompanyLook => {
    if (typeof studioId !== 'string' || !ID.test(studioId)) return closed('This studio is not known.');
    const current = read();
    if (!current.ok) return closed('The company workspace could not be read.');
    if (!current.workspace) return closed(ABSENT);
    const member = memberOf(current.workspace, memberId);
    if (!member) return closed('You are not in this company workspace.');
    return { allowed: true, reason: 'In your company role.', sees: ROLE_SEES[member.role], role: member.role };
  };

  return {
    path,
    read,
    open(input) {
      return oneAtATime(path, () => {
        if (!ID.test(input.id) || typeof input.name !== 'string' || input.name.trim().length === 0 || input.name.length > 80 || !ID.test(input.ownerId)) return unread();
        if (!Number.isSafeInteger(input.spendingLimit) || input.spendingLimit < 0) return unread();
        const current = read();
        if (!current.ok) return current;
        if (current.workspace) return current.workspace.id === input.id ? current : unread();
        return save({
          schema: 'company-workspace@1',
          id: input.id,
          name: input.name.trim(),
          members: [{ id: input.ownerId, role: 'owner' }],
          vault: { id: `${input.id}-vault` },
          spendingLimit: input.spendingLimit,
          record: [{ at: now().toISOString(), who: input.ownerId, what: 'opened' }],
        });
      });
    },
    addMember(actorId, member) {
      return oneAtATime(path, () => {
        if (!ID.test(actorId) || !isMember(member) || member.role === 'owner') return unread();
        const current = read();
        if (!current.ok) return current;
        if (!current.workspace) return unread();
        const actor = memberOf(current.workspace, actorId);
        if (!actor || actor.role !== 'owner') return unread();
        const members = [...current.workspace.members.filter(row => row.id !== member.id), { id: member.id, role: member.role }];
        return save({
          ...current.workspace,
          members,
          record: [...current.workspace.record, { at: now().toISOString(), who: actorId, what: `role ${member.id} ${member.role}` }],
        });
      });
    },
    removeMember(actorId, memberId) {
      return oneAtATime(path, () => {
        if (!ID.test(actorId) || !ID.test(memberId) || actorId === memberId) return unread();
        const current = read();
        if (!current.ok) return current;
        if (!current.workspace) return unread();
        const actor = memberOf(current.workspace, actorId);
        const target = memberOf(current.workspace, memberId);
        if (!actor || actor.role !== 'owner' || !target || target.role === 'owner') return unread();
        return save({
          ...current.workspace,
          members: current.workspace.members.filter(row => row.id !== memberId),
          record: [...current.workspace.record, { at: now().toISOString(), who: actorId, what: `removed ${memberId}` }],
        });
      });
    },
    sees,
    spend(memberId, studioId) {
      return oneAtATime(path, () => {
        const look = sees(memberId, studioId);
        if (!look.allowed) return { allowed: false, reason: look.reason };
        if (!look.sees.includes('spend')) return { allowed: false, reason: 'Your role cannot spend.' };
        const current = read();
        if (!current.ok || !current.workspace) return { allowed: false, reason: 'The company workspace could not be read.' };
        const spent = current.workspace.record.filter(entry => entry.what.startsWith('spent ')).length;
        if (spent >= current.workspace.spendingLimit) return { allowed: false, reason: 'The spending limit is reached.' };
        const saved = save({
          ...current.workspace,
          record: [...current.workspace.record, { at: now().toISOString(), who: memberId, what: `spent ${studioId}` }],
        });
        if (!saved.ok || !saved.workspace) return { allowed: false, reason: 'The company workspace could not be read.' };
        return { allowed: true, reason: 'Within the spending limit.' };
      });
    },
  };
}

/** One read of the workspace, shaped for the studio question. A removed member has no role on the next read. */
export function companyWorkspaceView(store: { sees(memberId: string, studioId: string): CompanyLook }, memberId: string, studioId: string): import('./studio-access-rules.js').CompanyWorkspaceView {
  const look = store.sees(memberId, studioId);
  if (UNREADABLE.has(look.reason)) return { readable: false, reason: look.reason, ...(look.reason === ABSENT ? { absent: true } : {}) };
  if (!look.allowed || !look.role) return { readable: true };
  return { readable: true, role: look.role, sees: look.sees };
}
