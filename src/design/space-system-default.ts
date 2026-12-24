// Space design locks use the enterprise membership ledger, never caller-supplied roles.
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createMemberStore, type MemberStore } from '../nexus/members/member-store.js';
import { nexusRootDir } from '../nexus/paths.js';
import { libraryDir } from './design-library.js';
import { defaultDesignSystemsDir, listDesignSystems } from './design-systems.js';

export function createSpaceSystemDefaults(members: MemberStore, db: Database, systemExists: (id: string) => boolean) {
  db.exec('CREATE TABLE IF NOT EXISTS space_design_locks (space_id TEXT PRIMARY KEY, system_id TEXT NOT NULL)');
  function authorize(spaceId: string, memberId: string, admin: boolean): string {
    const space = members.getOrg(spaceId);
    if (!space || space.status !== 'active' || !members.activeForAuth(memberId)) throw new Error('Space access denied');
    const membership = members.listOrgsForMember(memberId).find(row => row.orgId === space.id && row.leftAt === null);
    if (!membership || (admin && membership.role !== 'org-admin')) throw new Error('Space access denied');
    return space.id;
  }
  return {
    resolveSpaceSystemDefault(spaceId: string, memberId: string): string | null {
      const id = authorize(spaceId, memberId, false);
      const row = db.query('SELECT system_id FROM space_design_locks WHERE space_id = ?').get(id) as { system_id: string } | null;
      return row?.system_id ?? null;
    },
    canLockSpaceSystem(spaceId: string, memberId: string): boolean {
      const id = authorize(spaceId, memberId, false);
      return members.listOrgsForMember(memberId).some(row => row.orgId === id && row.leftAt === null && row.role === 'org-admin');
    },
    unlockSpaceSystem(spaceId: string, actorId: string): void {
      const id = authorize(spaceId, actorId, true);
      db.query('DELETE FROM space_design_locks WHERE space_id = ?').run(id);
    },
    lockSpaceSystem(spaceId: string, systemId: string, actorId: string): void {
      const id = authorize(spaceId, actorId, true);
      if (!/^[a-z0-9-]+$/.test(systemId) || !systemExists(systemId)) throw new Error('Design system not found');
      db.query('INSERT INTO space_design_locks (space_id, system_id) VALUES (?, ?) ON CONFLICT(space_id) DO UPDATE SET system_id = excluded.system_id').run(id, systemId);
    },
  };
}

function withLiveStore<T>(operation: (store: ReturnType<typeof createSpaceSystemDefaults>) => T): T {
  const members = createMemberStore();
  const dir = join(nexusRootDir(), 'members');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dir, 'space-design-locks.sqlite'), { create: true });
  try {
    return operation(createSpaceSystemDefaults(members, db, id => [defaultDesignSystemsDir(), libraryDir()].some(dir => listDesignSystems(dir).some(system => system.id === id))));
  } finally {
    db.close();
    members.close();
  }
}

export function resolveSpaceSystemDefault(spaceId: string, memberId: string): string | null {
  return withLiveStore(store => store.resolveSpaceSystemDefault(spaceId, memberId));
}
export function lockSpaceSystem(spaceId: string, systemId: string, actorId: string): void {
  withLiveStore(store => store.lockSpaceSystem(spaceId, systemId, actorId));
}
export function unlockSpaceSystem(spaceId: string, actorId: string): void {
  withLiveStore(store => store.unlockSpaceSystem(spaceId, actorId));
}
export function canLockSpaceSystem(spaceId: string, memberId: string): boolean {
  return withLiveStore(store => store.canLockSpaceSystem(spaceId, memberId));
}
