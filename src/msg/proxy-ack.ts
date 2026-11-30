// PROXY-ACK — the one door through which a loop agent closes mail in ANOTHER seat's queue (OP-CHIEF-OF-STAFF · 대표 11-30 06:1x
// «OP 비서실장»). The OP chief of staff (graphs/loop-agents/steward-mail) answers, folds or briefs what sits in OP's inbox; the
// original then must leave OP's queue — but never silently and never as if OP read it.
//
// A: `proxyAck` writes the recipient's per-id ack row (msg-store ackMessage · the cursor never moves) AND one audit row
//    «handled-by:<actor>» (rule · ref · the ack state before) to <stateRoot>/msg/proxy-acks.jsonl. `undoProxyAck` puts the ack
//    row back exactly (msg-store restoreAck). A crown mail (대표 · delegated · a person) is refused here — the door itself
//    holds the line, whatever the caller decided.
//
// 세 얼굴: 관측 = proxy-acks.jsonl ⊕ debug.log('msg', 'proxy-ack') · `handledBy(id)` / 판단 근거 = the caller's rule id on every
//   row / 수복과 인계 = a failed ack writes no audit row (nothing half-done) · every row carries its undo (prior state).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Message, MsgStore } from './msg-store.js';

export interface ProxyAckRow {
  readonly at: string;
  readonly id: number;
  readonly recipient: string;
  /** handled-by — the loop agent's address (never the recipient). */
  readonly by: string;
  /** The rule / class id that closed it (the agent's pack). */
  readonly rule: string;
  /** Where the content went (reply · card · brief mail id), when it went somewhere. */
  readonly ref?: string;
  /** The explicit ack state before (the undo). */
  readonly prior: 'acked' | 'done' | null;
}

export const proxyAckFile = (stateRoot: string): string => join(stateRoot, 'msg', 'proxy-acks.jsonl');

const isCrown = (m: Pick<Message, 'crownDirective' | 'origin'>): boolean =>
  Boolean(m.crownDirective) || m.origin?.kind === 'human' || m.origin?.delegatedByCrown === true;

/** Close `ids` in `recipient`'s queue as `by` (handled-by). Returns one row per closed id; refused / missing ids are skipped. */
export function proxyAck(store: MsgStore, input: { recipient: string; ids: readonly number[]; by: string; rule: string; ref?: string; stateRoot: string; now?: Date }): { closed: ProxyAckRow[]; refused: Array<{ id: number; why: string }> } {
  const at = (input.now ?? new Date()).toISOString();
  const recipient = input.recipient.trim().toUpperCase();
  const by = input.by.trim().toUpperCase();
  const closed: ProxyAckRow[] = []; const refused: Array<{ id: number; why: string }> = [];
  if (!by || by === recipient) throw new Error('proxy-ack: by must be another seat than the recipient (handled-by)');
  for (const id of input.ids) {
    const m = store.getMessage(id);
    if (!m) { refused.push({ id, why: 'no such mail' }); continue; }
    if (isCrown(m)) { refused.push({ id, why: 'crown mail — only the recipient closes it' }); continue; }
    const prior = store.explicitAck(recipient, id);
    if (prior !== null) { refused.push({ id, why: `already ${prior}` }); continue; }
    try { store.ackMessage(recipient, id, 'acked'); } catch (e) { refused.push({ id, why: e instanceof Error ? e.message : String(e) }); continue; }
    closed.push({ at, id, recipient, by, rule: input.rule, ...(input.ref ? { ref: input.ref } : {}), prior });
  }
  if (closed.length) {
    const file = proxyAckFile(input.stateRoot);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, closed.map(r => `${JSON.stringify(r)}\n`).join(''));
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('msg', 'proxy-ack', { recipient, by, rule: input.rule, ids: closed.map(r => r.id), ...(input.ref ? { ref: input.ref } : {}) });
    } catch { /* observation is fail-open */ }
  }
  return { closed, refused };
}

/** The exact undo of one proxy-ack row (the ack row goes back to what it was). */
export function undoProxyAck(store: MsgStore, row: Pick<ProxyAckRow, 'recipient' | 'id' | 'prior'>): boolean {
  return store.restoreAck(row.recipient, row.id, row.prior);
}

/** The proxy-ack rows (oldest first) — optionally for one id. */
export function readProxyAcks(stateRoot: string, id?: number): ProxyAckRow[] {
  const file = proxyAckFile(stateRoot);
  if (!existsSync(file)) return [];
  const out: ProxyAckRow[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as ProxyAckRow; if (id === undefined || r.id === id) out.push(r); } catch { /* torn line */ }
  }
  return out;
}

/** Who closed this mail by proxy (the last row) — null = nobody. */
export const handledBy = (stateRoot: string, id: number): ProxyAckRow | null => readProxyAcks(stateRoot, id).at(-1) ?? null;
