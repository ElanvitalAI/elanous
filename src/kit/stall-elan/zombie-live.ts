import { renameSync, writeFileSync } from 'node:fs';
import { fedStatePath, readFacts, recordFact } from '../../fed-state/ledger.js';
import { defaultMsgStorePath, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { liveHandPoolScalePolicy } from '../hand-pool-scale/live.js';
import { HAND_POOL_SOURCE, quarantinedSeats } from '../hand-pool-scale/index.js';
import { workProgress } from './zombie.js';

/** STALL-READS-ITS-ROWS: the ledger has 970,000 rows (12-24). The quarantine and pool rules look back a few hours, and the last sign of work needs
 *  only `work` and `turn` rows: 7.6 s for the whole ledger as objects at every run-doctor tick, 1.7 s for these two reads, the same answers. */
const recentFacts = (now: number, minutes: number) => readFacts({ since: new Date(now - minutes * 60_000), until: new Date(now + 1) }).facts;

export function zombieObservations(now: number, unackedMin: number, seats: readonly string[]) {
  const policy = liveHandPoolScalePolicy();
  const facts = recentFacts(now, Math.max(policy.quarantineH * 60, policy.incidentEveryMin));
  const progress = workProgress(readFacts({ until: new Date(now + 1), only: { types: ['work', 'turn'] } }).facts);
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
      // only the mail of the hands that are judged, by the recipient index (4.3 s for every address, 1.2 s for these)
      const wanted = new Set(seats.map(s => s.toUpperCase()));
      const recipients = (store.db.query('SELECT DISTINCT recipient FROM msg_messages').all() as { recipient: string }[]).map(r => r.recipient).filter(r => wanted.has(r.toUpperCase()));
      const rows = store.db.query(`
        SELECT m.recipient, min(m.created_at) AS at FROM msg_messages m
        WHERE m.recipient IN (SELECT value FROM json_each(?)) AND (m.kind IN ('assign', 'request', 'mail') OR (m.kind = 'coord' AND m.body LIKE '[% · pull]%')) AND julianday(m.created_at) <= julianday(?)
          AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday(?))
          AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient)
        GROUP BY m.recipient
      `).all(JSON.stringify(recipients), new Date(now - unackedMin * 60_000).toISOString(), new Date(now).toISOString()) as { recipient: string; at: string }[];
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
  const policy = liveHandPoolScalePolicy();
  return quarantinedSeats(recentFacts(now, policy.quarantineH * 60), now, policy);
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
