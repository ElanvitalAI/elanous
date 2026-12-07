// kit/block-heal live ports (RUN-DOCTOR-BLOCKS-SELF-HEAL). They wire:
//   - the open blocks (steward/cell-blocks.jsonl);
//   - the federation ladder;
//   - the missing-party check (fed-state/waiting-missing · liaison map ⊕ address book);
//   - the msg store;
//   - the ledger (<stateRoot>/loop-agents/run-doctor/block-heal.jsonl).
// The run doctor's `blockHeal` lane calls liveBlockHeal once per tick.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadBlockHealPolicy, runBlockHeal, type BlockHealPolicy, type HealBlock, type HealRow } from './index.js';

export const blockHealLedgerPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'run-doctor', 'block-heal.jsonl');
export function readHealRows(path: string): HealRow[] {
  if (!existsSync(path)) return [];
  const out: HealRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as HealRow); } catch { /* torn line */ } }
  return out;
}

/** One live tick. Returns null when this process must not touch live ledgers (tests) or when the policy or the blocks cannot be read. */
export function liveBlockHeal(stateRoot: string, now: Date): { line: string; acted: number } | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { cellBlocksPath, openBlocks, readCellBlockRows } = require('../../steward/space/cell-block.js') as typeof import('../../steward/space/cell-block.js');
  const { withCellBlockLedger } = require('../work-pull/block-close.js') as typeof import('../work-pull/block-close.js');
  const { openBlocksAllBoards } = require('../../fed-state/block-clock.js') as typeof import('../../fed-state/block-clock.js');
  const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
  const { missingParty } = require('../../fed-state/waiting-missing.js') as typeof import('../../fed-state/waiting-missing.js');
  const { readMailAddressBook } = require('../mail-door/addresses.js') as typeof import('../mail-door/addresses.js');
  const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  let policy: BlockHealPolicy; try { policy = loadBlockHealPolicy(); } catch { return null; }
  const blocksFile = cellBlocksPath(effectiveInstanceRoot());
  let raw: ReturnType<typeof readCellBlockRows>; try { raw = readCellBlockRows(blocksFile); } catch { return null; }
  const idOf = (r: { version: string; cell: string; at: string }): string => `${r.version}:${r.cell}:${r.at}`;
  const full = new Map(raw.filter(r => r.op === 'block').map(r => [idOf(r), r] as const));
  // a wait park (the hand keeps the cell and asked on purpose) is not a block to heal
  const blocks: HealBlock[] = openBlocksAllBoards(raw).filter(b => full.get(idOf(b))?.park !== true).map((b) => {
    const r = full.get(idOf(b));
    return { version: b.version, cell: b.cell, by: b.by, on: b.on, at: b.at, ...(b.kind ? { kind: b.kind } : {}), ...(r?.about ? { about: r.about } : {}),
      ...(b.cause ? { cause: String(b.cause) } : {}), ...(b.reason ? { reason: b.reason } : {}), ...(b.decisionOwner ? { decisionOwner: b.decisionOwner } : {}) };
  });
  const ledger = blockHealLedgerPath(stateRoot);
  const ladder = loadFederationLadder();
  let book: ReturnType<typeof readMailAddressBook> | null = null;
  try { book = readMailAddressBook(); } catch { book = null; }
  const store = new MsgStore();
  try {
    const r = runBlockHeal(blocks, readHealRows(ledger), now, policy, {
      parentOf: (s) => { try { return ladder.parentOf(s); } catch { return policy.escalate.top; } },
      missingOwner: (s) => { try { const m = missingParty(s, book, new Map(), now); return m ? { to: m.askInstead ?? null, why: m.why } : null; } catch { return null; } },
    }, {
      post: (key, to, kind, body, cell) => {
        try { store.appendWithProvenance({ from: policy.sender, to, kind, intent: kind === 'decision' ? 'decision' : 'info', body, refs: [`cell:${cell}`, 'case:block-heal'] }, key); return true; } catch { return false; }
      },
      repoint: (b, to, why) => {
        try {
          return withCellBlockLedger(blocksFile, (append) => {
            const prev = openBlocks(readCellBlockRows(blocksFile), b.version).get(b.cell);
            if (!prev || prev.at !== b.at || prev.on !== b.on) return false;
            const reason = `re-pointed from ${b.on} by ${policy.sender} (${why.slice(0, 120)})${prev.reason ? ` · ${prev.reason}` : ''}`;
            append({ ...prev, on: to, reason });
            return true;
          });
        } catch { return false; }
      },
      record: (row) => { try { mkdirSync(dirname(ledger), { recursive: true }); appendFileSync(ledger, `${JSON.stringify(row)}\n`); } catch { /* planned again next tick */ } },
    });
    return { line: r.line, acted: r.steps.length };
  } finally { store.close(); }
}
