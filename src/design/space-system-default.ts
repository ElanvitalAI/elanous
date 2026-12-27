// Space design locks use the enterprise membership ledger, never caller-supplied roles.
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openMemberServerStore } from '../nexus/members/open-member-store.js';
import type { Later } from '../members/later.js';
import type { MemberServerStore } from '../nexus/members/member-store.js';
import { nexusRootDir } from '../nexus/paths.js';
import { libraryDir } from './design-library.js';
import { defaultDesignSystemsDir, listDesignSystems } from './design-systems.js';

export function createSpaceSystemDefaults(members: MemberServerStore, db: Database, systemExists: (id: string) => boolean) {
  db.exec('CREATE TABLE IF NOT EXISTS space_design_locks (space_id TEXT PRIMARY KEY, system_id TEXT NOT NULL)');
  async function authorize(spaceId: string, memberId: string, admin: boolean): Promise<string> {
    const space = await members.getOrg(spaceId);
    if (!space || space.status !== 'active' || !await members.activeForAuth(memberId)) throw new Error('Space access denied');
    const membership = (await members.listOrgsForMember(memberId)).find(row => row.orgId === space.id && row.leftAt === null);
    if (!membership || (admin && membership.role !== 'org-admin')) throw new Error('Space access denied');
    return space.id;
  }
  return {
    async resolveSpaceSystemDefault(spaceId: string, memberId: string): Promise<string | null> {
      const id = await authorize(spaceId, memberId, false);
      const row = db.query('SELECT system_id FROM space_design_locks WHERE space_id = ?').get(id) as { system_id: string } | null;
      return row?.system_id ?? null;
    },
    async canLockSpaceSystem(spaceId: string, memberId: string): Promise<boolean> {
      const id = await authorize(spaceId, memberId, false);
      return (await members.listOrgsForMember(memberId)).some(row => row.orgId === id && row.leftAt === null && row.role === 'org-admin');
    },
    async unlockSpaceSystem(spaceId: string, actorId: string): Promise<void> {
      const id = await authorize(spaceId, actorId, true);
      db.query('DELETE FROM space_design_locks WHERE space_id = ?').run(id);
    },
    async lockSpaceSystem(spaceId: string, systemId: string, actorId: string): Promise<void> {
      const id = await authorize(spaceId, actorId, true);
      if (!/^[a-z0-9-]+$/.test(systemId) || !systemExists(systemId)) throw new Error('Design system not found');
      db.query('INSERT INTO space_design_locks (space_id, system_id) VALUES (?, ?) ON CONFLICT(space_id) DO UPDATE SET system_id = excluded.system_id').run(id, systemId);
    },
  };
}

async function withLiveStore<T>(operation: (store: ReturnType<typeof createSpaceSystemDefaults>) => Later<T>): Promise<T> {
  const members = openMemberServerStore();
  const dir = join(nexusRootDir(), 'members');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dir, 'space-design-locks.sqlite'), { create: true });
  try {
    return await operation(createSpaceSystemDefaults(members, db, id => [defaultDesignSystemsDir(), libraryDir()].some(dir => listDesignSystems(dir).some(system => system.id === id))));
  } finally {
    db.close();
    members.close();
  }
}

export async function resolveSpaceSystemDefault(spaceId: string, memberId: string): Promise<string | null> {
  return await withLiveStore(async store => await store.resolveSpaceSystemDefault(spaceId, memberId));
}
export async function lockSpaceSystem(spaceId: string, systemId: string, actorId: string): Promise<void> {
  await withLiveStore(async store => await store.lockSpaceSystem(spaceId, systemId, actorId));
}
export async function unlockSpaceSystem(spaceId: string, actorId: string): Promise<void> {
  await withLiveStore(async store => await store.unlockSpaceSystem(spaceId, actorId));
}
export async function canLockSpaceSystem(spaceId: string, memberId: string): Promise<boolean> {
  return await withLiveStore(async store => await store.canLockSpaceSystem(spaceId, memberId));
}
