import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SIGNUP-PROVISIONING',
  title: 'Handle claim cannot commit without an active space owned by the same member',
  run: ({ universeRoot, seed }) => runSignupProvisioning(universeRoot, seed),
}];

export async function runSignupProvisioning(universeRoot: string, seed: number): Promise<SimWorldScenarioOutcome> {
  const path = join(universeRoot, 'members.sqlite');
  const store = createMemberStore({ path });
  const db = new Database(path);
  try {
    const signup = (sub: string) => store.register({
      sub, email: `${sub}@example.test`, emailVerified: true, name: sub,
    }, { consents: { privacy: 'v1', terms: 'v1' } });
    const alice = signup(`alice${seed}`);
    const bob = signup(`bob${seed}`);
    const original = `first_${seed}`;
    const target = `next${seed}`;
    store.claimHandle(alice.id, original);
    const before = store.fileSpaceForHandle(original);
    if (before?.memberId !== alice.id || before.status !== 'active' || signup(alice.name).id !== alice.id)
      return { ok: false, diff: 'ordinary signup or repeat login changed' };

    // A restored space ledger can precede the corresponding handle reservation.
    db.query(`INSERT INTO member_file_spaces
      (handle, member_id, private_prefix, public_prefix, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(target, bob.id, `members/${target}/private`,
        `members/${target}/public`, before.createdAt, before.updatedAt);
    for (const conflict of ['foreign', 'deleted']) {
      if (conflict === 'deleted') db.query(`UPDATE member_file_spaces SET member_id = ?,
        status = 'revoked', revoked_reason = 'member-deleted' WHERE handle = ?`).run(alice.id, target);
      const blocked = store.fileSpaceForHandle(target);
      try {
        store.claimHandle(alice.id, target);
        return { ok: false, diff: `committed over ${conflict} space` };
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'member ID already taken') throw error;
      }
      if (store.handleForMember(alice.id) !== original || store.memberForHandle(target) !== null ||
          store.fileSpaceForHandle(original)?.status !== 'active' ||
          db.query('SELECT 1 FROM member_public_user_slugs WHERE user_slug = ?').get(target) ||
          JSON.stringify(store.fileSpaceForHandle(target)) !== JSON.stringify(blocked))
        return { ok: false, diff: `partial rollback for ${conflict} space` };
    }
    return { ok: true };
  } finally {
    db.close();
    store.close();
  }
}
