// CUSTOMER-NAMES-LOST. Observe: a list of customer names was read here once, and neither it nor its last good copy can be read now. Decide: one
// missing file holds no landing, but nothing may leave the house unchecked (scripts/public-export.ts refuses by itself). Act: one letter to the OP
// seat, again after a day, and none once the list is back.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { nameList } from './index.js';

const DAY = 86_400_000;
export function tellLostNames(root: string, now: Date): 'told' | 'lost' | 'read' | 'none' {
  const list = join(root, 'land-graph', 'customer-names.txt'), since = join(root, 'land-graph', 'customer-names-lost.json');
  const { state } = nameList(list, () => {});
  if (state !== 'lost') { rmSync(since, { force: true }); return state; }
  let from = now.toISOString();
  try { from = (JSON.parse(readFileSync(since, 'utf8')) as { since: string }).since; } catch { writeJsonAtomic(since, { since: from }); }
  const key = `customer-names-lost:${from}:${Math.floor((+now - Date.parse(from)) / DAY)}`;
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    return appendOnce(store, key, () => ({ from: 'TRAIN-MANAGER', to: 'OP', intent: 'request', needsAck: true, refs: [key],
      body: `The list of customer names is gone since ${from}, and so is its last good copy. Landings go on without that check. The public copy and its release notes stop until ${list} is back.` })).fresh ? 'told' : 'lost';
  } finally { store.close(); }
}
