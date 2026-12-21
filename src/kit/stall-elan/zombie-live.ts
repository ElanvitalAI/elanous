import { renameSync, writeFileSync } from 'node:fs';
import { fedStatePath, readFacts, recordFact } from '../../fed-state/ledger.js';
import { defaultMsgStorePath, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { liveHandPoolScalePolicy } from '../hand-pool-scale/live.js';
import { HAND_POOL_SOURCE, quarantinedSeats } from '../hand-pool-scale/index.js';
import { workProgress } from './zombie.js';

export function zombieObservations(now: number, unackedMin: number) {
  const policy = liveHandPoolScalePolicy();
  const facts = readFacts({ until: new Date(now + 1) }).facts;
  const progress = workProgress(facts);
  const pool = new Map<string, number>();
  for (const fact of facts) {
    if (fact.source !== HAND_POOL_SOURCE || fact.kind !== 'working-without-cell' || !fact.seat || !fact.result) continue;
    if (now - Date.parse(fact.ts) > policy.incidentEveryMin * 60_000) continue;
    const since = Date.parse(fact.result);
    if (Number.isFinite(since)) pool.set(fact.seat.toUpperCase(), since);
  }
  const mail = new Map<string, number>();
  try {
    const store = openMsgStoreReadOnly(defaultMsgStorePath());
    try {
      const rows = store.db.query(`
        SELECT m.recipient, min(m.created_at) AS at FROM msg_messages m
        WHERE (m.kind IN ('assign', 'request', 'mail') OR (m.kind = 'coord' AND m.body LIKE '[% · pull]%')) AND julianday(m.created_at) <= julianday(?)
          AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday(?))
          AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient)
        GROUP BY m.recipient
      `).all(new Date(now - unackedMin * 60_000).toISOString(), new Date(now).toISOString()) as { recipient: string; at: string }[];
      for (const row of rows) mail.set(row.recipient.toUpperCase(), Date.parse(row.at));
    } finally { store.close(); }
  } catch { /* Unreadable mail is not evidence of a stall. */ }
  return { policy, progress, pool, mail, quarantined: quarantinedSeats(facts, now, policy) };
}

export function quarantineZombie(seat: string, now: Date, stateRoot: string): boolean {
  return recordFact({
    ts: now.toISOString(), type: 'hand', state: 'quarantined', kind: 'zombie-working',
    seat, source: 'stall-elan',
  }, fedStatePath(stateRoot));
}

export function liveQuarantinedHands(now: number): ReadonlySet<string> {
  return quarantinedSeats(readFacts({ until: new Date(now + 1) }).facts, now, liveHandPoolScalePolicy());
}


/** Remove a hint only if it still belongs to the hand being released. */
function clearPullHint(root: string, cell: string, seat: string, by: string, nowMs: number): boolean {
  const { readPriorityOrder, priorityOrderPath } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
  const current = readPriorityOrder(root);
  const hint = current.hints?.[cell];
  if (!hint || hint.seat.toUpperCase() !== seat.toUpperCase()) return false;
  const hints = { ...current.hints };
  delete hints[cell];
  const path = priorityOrderPath(root);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...current, hints, by, at: new Date(nowMs).toISOString() })}\n`);
  renameSync(temp, path);
  return true;
}

/** Release a board claim through the existing ritual, then clear any DSP reservation for that same hand. */
export function releaseStalledCell(seat: string, cell: string, now: Date, keepTrees = false) {
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { liveCellBoard } = require('../work-pull/board-walk-live.js') as typeof import('../work-pull/board-walk-live.js');
  const { releaseHandLive } = require('../hand-release/live.js') as typeof import('../hand-release/live.js');
  const { readPriorityOrder } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
  const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
  const root = effectiveInstanceRoot();
  const hint = readPriorityOrder(root).hints?.[cell];
  const { version } = liveCellBoard(cell);
  const item = listChecklist(version).items.find(row => row.id === cell);
  const isSeat = (value?: string) => value?.toUpperCase() === seat.toUpperCase();
  if (item?.status !== 'yellow') return { ok: false, line: `${cell} is no longer open` };
  const held = isSeat(item.owner) || isSeat(item.writer?.seat);
  if (!held && !isSeat(hint?.seat)) return { ok: false, line: `${cell} is no longer assigned to ${seat}` };
  if (held && keepTrees) {
    const { liveHandReleaseDeps } = require('../hand-release/live.js') as typeof import('../hand-release/live.js');
    const deps = liveHandReleaseDeps(require('../hand-release/index.js').loadHandReleasePolicy(), { version });
    const c = deps.claim(cell);
    if (!c || c.status !== 'yellow' || (c.writer && !isSeat(c.writer))) throw Error('Claim changed');
    if (isSeat(c.writer ?? undefined) && deps.clearWriter(c, 'RUN-DOCTOR') !== 'swapped') throw Error('Writer changed');
    if (isSeat(c.owner ?? undefined) && deps.returnOwner(c, null, 'RUN-DOCTOR') !== 'swapped') throw Error('Owner changed');
  } else if (held) {
    const report = releaseHandLive({ seat, cell, event: 'released' });
    const cleared = report?.status !== 'skipped' &&
      (!isSeat(item.owner) || report?.claim?.owner === 'swapped') &&
      (!isSeat(item.writer?.seat) || report?.claim?.writer === 'swapped');
    if (!cleared) return { ok: false, line: `${seat} could not release ${cell}` };
  }
  if (isSeat(hint?.seat)) clearPullHint(root, cell, seat, 'RUN-DOCTOR', now.getTime());
  const current = listChecklist(version).items.find(row => row.id === cell);
  if (isSeat(current?.owner) || isSeat(current?.writer?.seat) || isSeat(readPriorityOrder(root).hints?.[cell]?.seat))
    return { ok: false, line: `${cell} is still assigned to ${seat}` };
  return { ok: true, line: `${seat} returned ${cell} for reassignment` };
}
