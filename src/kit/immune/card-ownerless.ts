import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import immune from '../../../graphs/policies/immune.yaml';
import { debug } from '../../debug/log.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { acquireTickLock } from '../tick-lock/index.js';
import type { ActRunner } from '../landing-audit/live.js';

type Card = Record<string, unknown>;
export const cardKey = (r: Card): string => JSON.stringify(r);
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
    const receipts = cardAssignments(root);
    const assigned = new Set(receipts.map(r => r.key));
    const legacy = new Map(receipts.filter(r => typeof r.key === 'string').map(r => [r.key, r]));
    for (const card of cards) {
      if (card.event !== 'card' || card.synthetic || card.mode === 'shadow' || (Array.isArray(card.to) && card.to.length) || String(card.why ?? '').startsWith('incident mail')) continue;
      const oldKey = JSON.stringify([card.at, card.pr, card.head, card.cls]);
      const receipt = legacy.get(oldKey);
      if (!receipt) continue;
      legacy.delete(oldKey); // The old healer delivered the first eligible row for each old key.
      const key = cardKey(card);
      if (!assigned.has(key)) {
        appendFileSync(join(dir, 'card-assignments.jsonl'), JSON.stringify({ ...receipt, key }) + '\n');
        assigned.add(key);
      }
    }
    if (!cards.some(card => card.event === 'card' && !card.synthetic && card.mode !== 'shadow' && !(Array.isArray(card.to) && card.to.length) && !String(card.why ?? '').startsWith('incident mail') && !assigned.has(cardKey(card)))) return;
    const map = loadLiaisonMap();
    if (!map || !map.actors.has(recipe.owner)) return;
    const decisionsPath = join(dir, 'card-owner-decisions.jsonl');
    const decisions = new Map<string, string>(existsSync(decisionsPath) ? readFileSync(decisionsPath, 'utf8').split('\n').filter(Boolean).map(line => { const r = JSON.parse(line); return [r.key, r.owner]; }) : []);
    for (const card of cards) {
      if (card.event !== 'card' || card.synthetic || card.mode === 'shadow' || (Array.isArray(card.to) && card.to.length)
        || String(card.why ?? '').startsWith('incident mail') || assigned.has(cardKey(card))) continue;
      const key = cardKey(card);
      const eventOwner = map.events.find(e => e.match.test(String(card.cls ?? '')))?.owner;
      const owner = decisions.get(key) ?? (eventOwner && map.actors.has(eventOwner) ? eventOwner : recipe.owner);
      if (!decisions.has(key)) { appendFileSync(decisionsPath, JSON.stringify({ key, owner }) + '\n'); decisions.set(key, owner); }
      const body = `[ledger.card-ownerless] PR ${String(card.pr ?? 'unknown')}: ${String(card.body ?? card.why ?? '')}`;
      const origin = `card-ownerless:${createHash('sha256').update(key).digest('hex')}`;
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
