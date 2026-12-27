// Office enrolment door: facts in the world ledger, never a second inventory/config store.
// Observe: world-actor audit rows. Judge: unique identity + active group under the ledger lock.
// Heal: detach orphan membership, retaining previousGroup and a needs-group handoff for reassignment.
import { readResourceLedger, recordWorldEventsWith, resourceLedgerPath } from './resource-ledger.js';
import { foldWorld } from './world-registry.js';
import { mayWrite, type WorldActor } from './world-types.js';
import type { WorldActorEvent, WorldActorFields } from './world-ledger-events.js';

export type OfficeRole = 'sub-captain' | 'member';
export type OfficeCommand =
  | { op: 'add-group'; id: string; tags?: string[] }
  | { op: 'add-device'; id: string; group: string; role: OfficeRole; tags?: string[] }
  | { op: 'tag'; id: string; tags: string[] }
  | { op: 'remove-group'; id: string }
  | { op: 'repair' };

const isOffice = (a: WorldActor) => a.kind === 'office-group' || a.kind === 'office-device';
const activeGroup = (a: WorldActor) => a.kind === 'office-group' && a.registered && a.declaredState !== 'off';
// Identity grammar only, not an operating/policy value. No addresses or credentials belong here.
function identity(value: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u.test(value)) throw Error('Invalid office identity');
  return value;
}
function tags(values: string[] = []): string[] {
  if (!Array.isArray(values)) throw Error('Invalid location tags');
  return [...new Set(values.map(identity))].sort();
}

export function listOffice(path = resourceLedgerPath(), filter: { tag?: string; group?: string } = {}): WorldActor[] {
  return foldWorld(readResourceLedger(path), new Date()).actors.filter(a => isOffice(a)
    && (!filter.tag || (Array.isArray(a.meta.locationTags) && a.meta.locationTags.includes(filter.tag)))
    && (!filter.group || a.meta.groupId === filter.group));
}

/** CLI and future enrolment adapters share this door. `by` is the existing local ledger writer identity,
 * not remote authentication; a remote adapter must authenticate its caller before invoking it. */
export function applyOffice(command: OfficeCommand, by: string, path = resourceLedgerPath()): WorldActorEvent[] {
  if (!by.trim()) throw Error('Office writer required');
  return recordWorldEventsWith(path, events => {
    const now = new Date();
    const actors = foldWorld(events, now).actors;
    const writes: WorldActorEvent[] = [];
    const emit = (actor: WorldActorFields) => writes.push({ event: 'world-actor', at: now.toISOString(), by, actor });
    const own = (a: WorldActor) => { if (!mayWrite(by, a.owner)) throw Error('Office write refused: owner mismatch'); };
    const requireRow = (id: string) => {
      const row = actors.find(a => a.id === identity(id));
      if (!row || !isOffice(row)) throw Error('Office row not found');
      own(row);
      return row;
    };
    if (command.op === 'add-group' || command.op === 'add-device') {
      const id = identity(command.id);
      if (actors.some(a => a.id === id)) throw Error('Duplicate device or group id');
      const locationTags = tags(command.tags);
      let membership: Record<string, unknown> = {};
      if (command.op === 'add-device') {
        if (!['sub-captain', 'member'].includes(command.role)) throw Error('Invalid office role');
        const group = actors.find(a => a.id === identity(command.group) && activeGroup(a));
        if (!group) throw Error('Active office group required');
        own(group);
        membership = { groupId: group.id, role: command.role, repair: null };
      }
      emit({ id, kind: command.op === 'add-group' ? 'office-group' : 'office-device', mode: 'owner',
        registered: true, declaredState: 'live', owner: by, purpose: 'Office roster',
        meta: { locationTags, ...membership } });
    } else if (command.op === 'tag') {
      const row = requireRow(command.id);
      const locationTags = tags(command.tags);
      emit({ id: row.id, kind: row.kind, mode: 'owner', meta: { locationTags } });
    } else if (command.op === 'remove-group') {
      const row = requireRow(command.id);
      if (row.kind !== 'office-group') throw Error('Office group required');
      emit({ id: row.id, kind: row.kind, mode: 'owner', declaredState: 'off' });
    } else if (command.op !== 'repair') throw Error('Unknown office operation');

    if (command.op === 'repair' || command.op === 'remove-group') {
      const groups = new Set(actors.filter(activeGroup).map(a => a.id));
      if (command.op === 'remove-group') groups.delete(command.id);
      for (const row of actors.filter(a => a.kind === 'office-device')) {
        const group = row.meta.groupId;
        if (typeof group !== 'string' || groups.has(group)) continue;
        // A removal must still reject a foreign member of the group being removed.
        // Unrelated orphans are repaired only when this writer may update them.
        if (command.op === 'remove-group' && group === command.id) own(row);
        else if (!mayWrite(by, row.owner)) continue;
        emit({ id: row.id, kind: row.kind, mode: 'owner', meta: {
          groupId: null, role: 'member', previousGroup: group, repair: 'needs-group', repairReason: 'group-removed',
        } });
      }
    }
    return writes;
  }) as WorldActorEvent[];
}
