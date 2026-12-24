import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import type { TriggerDecl } from './trigger-declaration.js';

type Subject = Pick<TriggerDecl, 'supervisor' | 'loopAgent' | 'ops'>;
const liaison = () => require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
let addresses: Map<string, string> | undefined;

export function supervisorActor(row: Subject): string | undefined {
  const id = row.supervisor ?? row.ops?.supervisor ?? row.loopAgent;
  if (!id) return;
  addresses ??= new Map(liaison().readLoopAgentFacts().map(a => [a.id, a.address]));
  return addresses.get(id) ?? id.toUpperCase();
}

export function cardTarget(row: Subject, to: string): string {
  const actor = supervisorActor(row);
  if (!actor || actor !== to.toUpperCase()) return to;
  const up = liaison().liveEscalationTarget(actor, to);
  // GRAPH-TRIGGER-FAIL-1221: the liaison parent of a supervisor is OP, but op-inbound-budget.yaml gives GRAPH-TRIGGER
  // per_day 0 to OP (loop exceptions → decision-routing owner, TC). Escalate past the supervisor without breaking that budget.
  try {
    const b = require('../kit/mail-door/op-inbound-budget.js') as typeof import('../kit/mail-door/op-inbound-budget.js');
    if (!b.opMailAllowed('GRAPH-TRIGGER', up)) {
      const routed = b.exceptionOwner('GRAPH-TRIGGER', up).to;
      if (routed.toUpperCase() !== actor) return routed;
    }
  } catch { /* fail-open: the liaison parent */ }
  return up;
}

export function startGroup(row: Subject & { owner: string; group?: string }): string {
  const [actor, organ] = (row.group ?? supervisorActor(row) ?? row.owner ?? 'UNASSIGNED').trim().split('/');
  return actor!.toUpperCase() + (organ ? '/' + organ.toLowerCase() : '');
}

export function validateGroup(row: Subject, value: string) {
  if (!/^[a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)?$/i.test(value)) throw Error('Invalid trigger group');
  if (!value.includes('/')) return;
  const [actor, organ] = value.split('/');
  const { resolveLiaisonPolicy, LIAISON_MAP_PATH } = liaison();
  const actors = resolveLiaisonPolicy(readFileSync(LIAISON_MAP_PATH, 'utf8')).actors as Record<string, { organs?: string[] }>;
  if (actor !== supervisorActor(row) || !actors[actor!]?.organs?.includes(organ!)) throw Error('Unknown supervisor subgroup ' + value);
}

export function validateOwner(row: Subject, value: string) {
  if (!liaison().loadLiaisonMap()?.actors.has(value)) throw Error('Unknown liaison actor ' + value);
  if (supervisorActor(row) === value) throw Error('Self escalation refused for ' + value);
}

export interface Reason { field: string; value: string; by: string; why: string; at: string }

export function recordChange(db: Database, id: string, change: Reason) {
  const { field, value, by, why, at } = change;
  if (!by.trim() || !why.trim()) throw Error('Both --by and --why are required');
  db.query('INSERT INTO trigger_changes(graph_id,field,value,actor,why,at) VALUES (?,?,?,?,?,?)')
    .run(id, field, value, by, why, at);
}

export function effective(db: Database, decl: TriggerDecl) {
  const changes = db.query("SELECT 1 FROM sqlite_master WHERE name='trigger_changes'").get()
    ? db.query<Reason, [string]>(`SELECT field,value,actor AS "by",why,at FROM trigger_changes
      WHERE seq IN (SELECT MAX(seq) FROM trigger_changes WHERE graph_id=? GROUP BY field) ORDER BY seq DESC`).all(decl.graphId) : [];
  const owner = changes.find(c => c.field === 'owner')?.value ?? decl.owner;
  const group = changes.find(c => c.field === 'group')?.value ?? decl.group;
  return { owner, group: startGroup({ ...decl, owner, group }), declaredOwner: decl.owner,
    declaredGroup: decl.group ?? null, lastReason: changes[0] ?? null };
}

export async function incident(db: Database, key: string, body: string | null, post: (seat: string, body: string) => Promise<string>) {
  const clear = () => db.query('DELETE FROM trigger_incidents WHERE id=?').run(key);
  if (!body) { clear(); return; }
  if (!db.query('INSERT OR IGNORE INTO trigger_incidents VALUES (?)').run(key).changes) return;
  try {
    const receipt = await post('TRIGGER-STEWARD', body);
    if (receipt.startsWith('card-post-failed')) throw Error(receipt);
  } catch (error) { clear(); throw error; }
}
