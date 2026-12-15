// The receipt ledger is authoritative. The snapshot stamp is published last so
// an interrupted write or out-of-band ledger change triggers a locked rebuild.
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';

type Row = Record<string, unknown>;
type Stage = { s: string; row?: string };
/** REVIEW-REJECT-AUTO-REPAIR-OWNER: who repairs the head (a `repair` row · graphs/policies/review-reject-repair-owner.yaml). */
type RepairStage = Stage & { owner?: string; batch?: string };
export interface ReceiptPrCard {
  card: 'pr-card@1';
  pr: number;
  goal: { id: string | null };
  odi?: string;
  h?: string;
  receipt?: Stage;
  review?: Stage;
  train?: Stage;
  repair?: RepairStage;
  updated?: string;
}

const cardDir = (ledger: string): string => join(dirname(ledger), 'cards');
const indexPath = (ledger: string): string => join(cardDir(ledger), 'index.json');
// Keep the stamp outside cards so publishing it does not change the directory signature.
const stampPath = (ledger: string): string => `${ledger}.cards-snapshot.json`;
const cardPath = (ledger: string, pr: number): string => join(cardDir(ledger), `${pr}.json`);

function signature(file: string): string | undefined {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

export function isValidPr(pr: unknown): pr is number {
  return typeof pr === 'number' && Number.isSafeInteger(pr) && pr > 0;
}

function fold(row: Row, pr: number, previous?: ReceiptPrCard): ReceiptPrCard {
  const h = typeof row.head === 'string' ? row.head.slice(0, 12) : previous?.h;
  const odi = typeof row.odi === 'string' ? row.odi.slice(0, 8) : previous?.odi;
  const goal = { id: typeof row.goal === 'string' || row.goal === null ? row.goal : previous?.goal.id ?? null };
  const card: ReceiptPrCard = { card: 'pr-card@1', pr, goal };
  if (previous && previous.h === h && previous.odi === odi) Object.assign(card, previous, { goal });
  if (h) card.h = h;
  if (odi) card.odi = odi;
  if (typeof row.at === 'string') card.updated = row.at;
  const stage = row.kind === 'pregate' ? 'receipt' : row.kind === 'review' ? 'review' : row.kind === 'train' ? 'train' : row.kind === 'repair' ? 'repair' : null;
  const status = row.status ?? (stage === 'review' ? row.verdict : stage === 'train' ? row.state : undefined);
  if (stage && typeof status === 'string') {
    card[stage] = { s: status, ...(typeof row.id === 'string' ? { row: row.id } : {}),
      ...(stage === 'repair' && typeof row.owner === 'string' ? { owner: row.owner } : {}),
      ...(stage === 'repair' && typeof row.batch === 'string' ? { batch: row.batch } : {}) };
  }
  return card;
}

function summary(card: ReceiptPrCard) {
  return {
    odi: card.odi, h: card.h, s_receipt: card.receipt?.s,
    s_review: card.review?.s, s_train: card.train?.s, ...(card.repair ? { s_repair: card.repair.s } : {}), updated: card.updated,
  };
}
type CardIndex = Record<string, ReturnType<typeof summary>>;

function stamp(ledger: string): void {
  writeJsonAtomic(stampPath(ledger), {
    ledger: signature(ledger), index: signature(indexPath(ledger)), cards: signature(cardDir(ledger)),
  });
}

function current(ledger: string): boolean {
  const saved = readJson<{ ledger?: string; index?: string; cards?: string }>(stampPath(ledger));
  return !!saved?.index && !!saved.cards && saved.index === signature(indexPath(ledger))
    && saved.ledger === signature(ledger) && saved.cards === signature(cardDir(ledger));
}

function readCard(ledger: string, pr: number): ReceiptPrCard | null {
  const card = readJson<ReceiptPrCard>(cardPath(ledger, pr));
  return card?.card === 'pr-card@1' && card.pr === pr && card.goal ? card : null;
}

function rebuild(ledger: string, rows: readonly Row[]): Map<number, ReceiptPrCard> {
  const cards = new Map<number, ReceiptPrCard>();
  for (const row of rows) {
    if (isValidPr(row?.pr)) cards.set(row.pr, fold(row, row.pr, cards.get(row.pr)));
  }
  mkdirSync(cardDir(ledger), { recursive: true });
  for (const file of readdirSync(cardDir(ledger), { withFileTypes: true }).filter(file => file.isFile())) {
    const match = /^([1-9]\d*)\.json$/u.exec(file.name);
    if (match && !cards.has(Number(match[1]))) rmSync(join(cardDir(ledger), file.name));
  }
  for (const [pr, card] of cards) writeJsonAtomic(cardPath(ledger, pr), card);
  writeJsonAtomic(indexPath(ledger), Object.fromEntries([...cards].map(([pr, card]) => [pr, summary(card)])));
  stamp(ledger);
  debug.log('receipt.pr-index', 'rebuilt', { cards: cards.size });
  return cards;
}

/** Called under the receipt lock. A failed projection leaves an invalid stamp. */
export function appendWithPrIndex(ledger: string, row: Row, append: () => void, readRows: () => Row[]): void {
  let index: CardIndex | null = null;
  let previous: ReceiptPrCard | null = null;
  const pr = row.pr;
  try {
    if (current(ledger)) {
      index = readJson<CardIndex>(indexPath(ledger));
      if (isValidPr(pr) && index?.[pr]) previous = readCard(ledger, pr);
    }
  } catch {
    index = null;
  }
  append();
  try {
    if (!index || (isValidPr(pr) && index[pr] && !previous)) {
      if (isValidPr(pr) || signature(indexPath(ledger))) rebuild(ledger, readRows());
      return;
    }
    if (isValidPr(pr)) {
      const card = fold(row, pr, previous ?? undefined);
      writeJsonAtomic(cardPath(ledger, pr), card);
      index[pr] = summary(card);
      writeJsonAtomic(indexPath(ledger), index);
    }
    stamp(ledger);
  } catch (error) {
    debug.log('receipt.pr-index', 'publish-failed', { error: String(error) }, { level: 'warn' });
  }
}

/** Called under the receipt lock. The common path never parses the ledger or the index. */
export function lookupPrCard(ledger: string, pr: number, readRows: () => Row[]): ReceiptPrCard | null {
  if (current(ledger)) {
    // Removing a published card invalidates the directory stamp. A missing
    // card in a current snapshot therefore represents an unknown PR.
    if (!signature(cardPath(ledger, pr))) return null;
    const card = readCard(ledger, pr);
    if (card) return card;
  }
  return rebuild(ledger, readRows()).get(pr) ?? null;
}
