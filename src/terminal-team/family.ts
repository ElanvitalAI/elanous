// TERMINAL-TEAM — one record for a family of terminals: who opened whom, on which computer, with what share, and how it stands.
// No record, no start: the row is on the disk before a terminal opens. A stop is written first, so nothing new starts while the
// members are ended, the deepest level first; «all stopped» is said only when each one is seen to have ended.
// Today a team has one level under the lead (the chat); the shape is the same for a member that opens its own team later.
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Share { readonly orders: number; readonly minutes: number }
export interface FamilyRow {
  readonly id: string; readonly parent: string | null; readonly root: string; readonly level: number;
  /** chat = this talk · terminal = a person can enter it · unseen = a helper without a terminal. */
  readonly kind: 'chat' | 'terminal' | 'unseen';
  readonly computer: string; readonly agent: string;
  readonly given: Share; used: Share; state: string; terminal?: string; lastSign?: string; readonly does?: string;
  /** Who went on in its place; empty while nobody did. */
  takenOverBy?: string;
}
/** The lead is a role, not the one who began: it asks the person, and it can be handed over. */
export interface Handover { readonly from: string; readonly to: string; readonly why: string; readonly at: string }

/** What stands on the disk. `service` is the number of the process that wrote it: when that one is gone, the team was cut off. */
export interface FamilyRecord { readonly root: string; readonly lead: string; readonly session: string; readonly purpose: string; readonly service: number;
  readonly handed: readonly Handover[]; readonly stopping: boolean; readonly finished: boolean; readonly members: readonly FamilyRow[] }

export class Family {
  private readonly rows = new Map<string, FamilyRow>();
  private stopping = false;
  private finished = false;
  private leadId: string;
  private readonly handed: Handover[] = [];

  constructor(private readonly folder: string, readonly root: string, share: Share, private readonly about: { readonly session: string; readonly purpose: string } = { session: '', purpose: '' }) {
    this.leadId = root;
    this.put({ id: root, parent: null, root, level: 0, kind: 'chat', computer: 'here', agent: 'lead', given: share, used: { orders: 0, minutes: 0 }, state: 'working' });
  }

  get stopped(): boolean { return this.stopping; }
  /** The one who asks the person now. */
  get lead(): string { return this.leadId; }
  list(): readonly FamilyRow[] { return [...this.rows.values()]; }

  /** A child stands in the record before it starts, and its share is never more than its parent's. */
  add(row: Pick<FamilyRow, 'id' | 'kind' | 'agent' | 'given' | 'does'> & { readonly parent: string; readonly computer?: string }): void {
    const parent = this.rows.get(row.parent);
    if (!parent) throw new Error('No parent in the record: it does not start.');
    if (this.stopping) throw new Error('The team was stopped: nothing new starts.');
    if (row.given.orders > parent.given.orders || row.given.minutes > parent.given.minutes) throw new Error('Its share is larger than its parent\'s.');
    this.put({ computer: 'here', ...row, root: this.root, level: parent.level + 1, used: { orders: 0, minutes: 0 }, state: 'idle' });
  }

  update(id: string, change: Partial<Pick<FamilyRow, 'used' | 'state' | 'terminal' | 'takenOverBy'>>): void {
    const row = this.rows.get(id);
    if (!row) throw new Error('Not in the record.');
    this.put(Object.assign(row, change, { lastSign: new Date().toISOString() }));
  }

  handLead(to: string, why: string): void {
    if (!this.rows.has(to)) throw new Error('Not in the record.');
    if (this.stopping) throw new Error('The team was stopped.');
    this.handed.push({ from: this.leadId, to, why, at: new Date().toISOString() });
    this.leadId = to;
    this.write();
  }

  /** Everybody below this one, leaves first. */
  below(id: string): readonly FamilyRow[] {
    const under = (row: FamilyRow): boolean => row.parent === id || (row.parent !== null && under(this.rows.get(row.parent)!));
    return this.list().filter(under).sort((a, b) => b.level - a.level);
  }

  /** The work is over and its answer was given. */
  finish(): void { this.finished = true; this.write(); }

  /** First the mark, then the members, leaves first. */
  stop(): readonly FamilyRow[] {
    this.stopping = true;
    this.write();
    return this.below(this.root);
  }

  private put(row: FamilyRow): void { this.rows.set(row.id, row); this.write(); }
  private write(): void {
    const file = join(this.folder, 'family.json');
    const record: FamilyRecord = { root: this.root, lead: this.leadId, ...this.about, service: process.pid, handed: this.handed, stopping: this.stopping, finished: this.finished, members: this.list() };
    writeFileSync(`${file}.tmp`, JSON.stringify(record, null, 1), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}
