import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import immune from '../../../graphs/policies/immune.yaml';
import { debug } from '../../debug/log.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { acquireTickLock } from '../tick-lock/index.js';
import type { ActRunner } from '../landing-audit/live.js';

type Card = Record<string, unknown>;
export const cardKey = (r: Card): string => JSON.stringify([r.at, r.pr, r.head, r.cls]);
const recipe = (immune as { antigens: Array<{ id: string; owner: string; first_aid: { action: string; grade: string } }> })
  .antigens.find(r => r.id === 'ledger.card-ownerless')!;

/** Repair receipts are the durable assignment memory; original ledger rows remain immutable. */
export function cardAssignments(root: string): Card[] {
  const path = join(root, 'cos', 'card-assignments.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/** Live audit entry: observe empty recipients, resolve through liaison, deliver, then commit the assignment.
 * Failed delivery stays unresolved for the next patrol; incident-owned and already-addressed cards are untouched. */
export function healOwnerlessCards(root: string, cards: readonly Card[], nowMs: number, run: ActRunner, timeoutMs: number): void {
  if (recipe.first_aid.action !== 'assign-owner' || recipe.first_aid.grade !== 'auto') return;
  const dir = join(root, 'cos');
  mkdirSync(dir, { recursive: true });
  const lock = acquireTickLock(dir, new Date(nowMs), { fileName: 'card-ownerless.lock' });
  if (lock.held) return;
  try {
    const map = loadLiaisonMap();
    if (!map || !map.actors.has(recipe.owner)) throw new Error('Ownerless card liaison owner unavailable');
    const assigned = new Set(cardAssignments(root).map(r => r.key));
    for (const card of cards) {
      if (card.event !== 'card' || card.synthetic || card.mode === 'shadow' || (Array.isArray(card.to) && card.to.length)
        || String(card.why ?? '').startsWith('incident mail') || assigned.has(cardKey(card))) continue;
      const key = cardKey(card);
      const eventOwner = map.events.find(e => e.match.test(String(card.cls ?? '')))?.owner;
      const owner = eventOwner && map.actors.has(eventOwner) ? eventOwner : recipe.owner;
      const body = `[ledger.card-ownerless] PR ${String(card.pr ?? 'unknown')}: ${String(card.body ?? card.why ?? '')}`;
      const origin = `card-ownerless:${createHash('sha256').update(key).digest('hex')}:${owner}`;
      const result = run(['--config-dir', root, 'msg', 'post', '--from', recipe.owner, '--to', owner, '--kind', 'request', '--origin-key', origin, '--body', body], timeoutMs);
      debug.log('immune', 'card-ownerless.delivery', { key, owner, rc: result.rc });
      if (result.rc !== 0) continue;
      appendFileSync(join(dir, 'card-assignments.jsonl'), JSON.stringify({ at: new Date(nowMs).toISOString(),
        antigen: recipe.id, key, owner, to: [owner], pr: card.pr, head: card.head, cls: card.cls,
        reason: eventOwner === owner ? 'liaison-event' : 'antigen-owner', rc: result.rc }) + '\n');
      assigned.add(key);
    }
  } finally { lock.release(); }
}
