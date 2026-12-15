// RECEIPT-REPAIR-PARK sim: an unverifiable same-head receipt (gate-desk SUMMARY without a digest · pre-#42911) is verified 3 times,
// then parked — no more verification rows until the head or the receipt source changes. A new head is retried; a fresh
// verifiable same-head receipt unparks; a verifiable sibling stands for the chosen unverifiable dir.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePregateReceipt } from '../kit/receipt/index.js';
import {
  createLiveReviewHold, fileRepairParkStore, isParkedRepairWhy, loadReviewHoldPolicy, nextRepairPark, repairParked,
  type RepairParkEntry, type RepairParkStore,
} from './review-hold.js';

const security = { status: 'REVIEW_REQUIRED', candidates: [{ category: 'fixture' }] };

/** A pre-#42911 gate-desk receipt dir: SUMMARY.json names neither the receipt nor its digest. */
function legacyDeskDir(root: string, pr: number, head: string, host: string): string {
  const dir = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${host}`);
  mkdirSync(dir, { recursive: true });
  const fields = { pr, head, host, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE' };
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ ...fields, security }, null, 2));
  writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ ...fields, stages: ['diff-check:0', 'focused:0'] }, null, 2));
  return dir;
}
/** A current gate-desk receipt dir (SUMMARY bound to the receipt digest). */
function boundDir(root: string, pr: number, head: string, host: string): string {
  const dir = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${host}`);
  const fields = { pr, head, host, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE' };
  writePregateReceipt(dir, { ...fields, security }, fields);
  return dir;
}

function harness(root: string) {
  const rows: Array<{ pr: number; head: string; kind: string; why?: string }> = [];
  const parked: Array<{ pr: number; head: string; e: RepairParkEntry }> = [];
  const book = new Map<number, RepairParkEntry>();
  const io = { failWrites: false };
  const writeFailed: Array<{ pr: number; head: string; e: RepairParkEntry | null }> = [];
  const store: RepairParkStore = {
    get: pr => book.get(pr) ?? null,
    set: (pr, e) => { if (io.failWrites) return false; if (e) book.set(pr, e); else book.delete(pr); return true; },
  };
  const hold = createLiveReviewHold({
    stateRoot: root, configRoot: root, accept: () => true,
    carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
    fetchReceiptSource: () => null,
    onReceiptSecurity: (pr, head, r) => rows.push({ pr, head, kind: r.kind, ...(r.kind === 'repair' ? { why: r.why } : {}) }),
    repairPark: store,
    onRepairParked: (pr, head, e) => parked.push({ pr, head, e }),
    onRepairParkWriteFailed: (pr, head, e) => writeFailed.push({ pr, head, e }),
    nowIso: () => '2026-12-06T13:30:00.000Z',
    // CROWN-ABSENCE-DELEGATION-1215: the scene's day sat inside the 11-03 absence window (no review wait) — pin «no absence wait» so the
    // live row on file (its window starts 12-15) never turns these receipt-repair scenes into review waits.
    policy: () => ({ ...loadReviewHoldPolicy(), absenceDelegation: null }),
  });
  const admit = (pr: number, head: string, dir: string, alt: string[] = []) =>
    hold.admission({ number: pr, head, title: 'fixture', files: ['src/land-graph/review-hold.ts'] }, dir, null, alt);
  return { rows, parked, book, admit, io, writeFailed };
}

test('the live YAML parks after 3 identical repairs', () => {
  expect(loadReviewHoldPolicy().securityRepairParkAfter).toBe(3);
});

test('same head failing 5 times → 3 verified attempts, then parked (one parked call · no more rows) · a new head is retried', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-'));
  try {
    const pr = 42192, head = 'a'.repeat(40);
    const dir = legacyDeskDir(root, pr, head, 'msb1');
    const h = harness(root);
    const out = [1, 2, 3, 4, 5].map(() => h.admit(pr, head, dir));
    expect(h.rows.filter(r => r.kind === 'repair')).toHaveLength(3);
    expect(h.rows.every(r => r.why === 'Receipt source could not be verified')).toBe(true);
    expect(h.parked).toHaveLength(1);
    expect(h.parked[0]!.e).toMatchObject({ head, attempts: 3, why: 'Receipt source could not be verified' });
    expect(out.map(a => !a.admit && a.cls)).toEqual(Array(5).fill('receipt-security-repair'));
    expect(out.map(a => isParkedRepairWhy(a.why))).toEqual([false, false, true, true, true]);
    expect(out[4]!.why).toContain('Parked after 3 identical failures: Receipt source could not be verified');

    // New head (author pushed) → verified again, not parked.
    const head2 = 'b'.repeat(40);
    const dir2 = legacyDeskDir(root, pr, head2, 'msb1');
    const again = h.admit(pr, head2, dir2);
    expect(isParkedRepairWhy(again.why)).toBe(false);
    expect(h.rows.filter(r => r.kind === 'repair' && r.head === head2)).toHaveLength(1);
    expect(h.book.get(pr)).toMatchObject({ head: head2, attempts: 1 });
    expect(h.book.get(pr)?.parkedAt).toBeUndefined();
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('a fresh verifiable same-head receipt (source change) unparks the head and reads its security block', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-src-'));
  try {
    const pr = 42032, head = 'c'.repeat(40);
    const bad = legacyDeskDir(root, pr, head, 'gcp3');
    const h = harness(root);
    for (let i = 0; i < 4; i++) h.admit(pr, head, bad);
    expect(h.parked).toHaveLength(1);
    const good = boundDir(root, pr, head, 'aws2');
    const a = h.admit(pr, head, bad, [good]);
    expect(a.admit).toBe(true);
    expect(h.rows).toHaveLength(3);
    expect(h.book.has(pr)).toBe(false);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('a verifiable sibling stands for the chosen unverifiable dir — no repair row at all', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-sib-'));
  try {
    const pr = 42618, head = 'd'.repeat(40);
    const chosen = legacyDeskDir(root, pr, head, 'msb1');
    const sibling = boundDir(root, pr, head, 'gcp3');
    const h = harness(root);
    const a = h.admit(pr, head, chosen, [sibling]);
    expect(a.admit).toBe(true);
    expect(h.rows).toEqual([]);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('pure park book: different why / source resets · park_after 0 never parks · file book round-trips', () => {
  const r = { head: 'e'.repeat(40), why: 'x', source: 's1' };
  let e = nextRepairPark(null, r, 3, 't').entry;
  e = nextRepairPark(e, r, 3, 't').entry;
  expect(nextRepairPark(e, { ...r, why: 'y' }, 3, 't').entry.attempts).toBe(1);
  expect(nextRepairPark(e, { ...r, source: 's2' }, 3, 't').entry.attempts).toBe(1);
  const p = nextRepairPark(e, r, 3, 't');
  expect(p.parkedNow).toBe(true);
  expect(repairParked(p.entry, r.head, 's1')).toBe(true);
  expect(repairParked(p.entry, r.head, 's2')).toBe(false);
  expect(nextRepairPark(p.entry, r, 3, 't').parkedNow).toBe(false); // parked once — one line only
  let z = nextRepairPark(null, r, 0, 't'); for (let i = 0; i < 9; i++) z = nextRepairPark(z.entry, r, 0, 't');
  expect(z.entry.parkedAt).toBeUndefined();
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-file-'));
  try {
    const book = fileRepairParkStore(join(root, 'land-graph', 'security-repair-park.json'));
    expect(book.set(7, p.entry)).toBe(true);
    expect(fileRepairParkStore(join(root, 'land-graph', 'security-repair-park.json')).get(7)).toEqual(p.entry);
    book.set(7, null);
    expect(book.get(7)).toBeNull();
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('review must-fix #43153: a failed park-book write never parks (the head keeps being re-judged) · a later confirmed write parks', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-wfail-'));
  try {
    const pr = 43153, head = 'f'.repeat(40);
    const dir = legacyDeskDir(root, pr, head, 'msb1');
    const h = harness(root);
    // Two recorded repairs, then the book becomes unwritable on the third (the threshold).
    h.admit(pr, head, dir); h.admit(pr, head, dir);
    h.io.failWrites = true;
    const third = h.admit(pr, head, dir);
    expect(third).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
    // Not parked: the tick's parked-repair switch (isParkedRepairWhy) stays off, so re-judge/rehome keep running.
    expect(isParkedRepairWhy(third.why)).toBe(false);
    expect(h.parked).toHaveLength(0);
    expect(h.writeFailed).toHaveLength(1);
    expect(h.writeFailed[0]).toMatchObject({ pr, head, e: { attempts: 3 } });
    expect(h.book.get(pr)?.parkedAt).toBeUndefined();
    // Still unwritable: verified again (a new repair row), still not parked.
    const fourth = h.admit(pr, head, dir);
    expect(isParkedRepairWhy(fourth.why)).toBe(false);
    expect(h.rows.filter(r => r.kind === 'repair')).toHaveLength(4);
    // The book recovers: the next repair is written and only then parks.
    h.io.failWrites = false;
    const fifth = h.admit(pr, head, dir);
    expect(isParkedRepairWhy(fifth.why)).toBe(true);
    expect(h.parked).toHaveLength(1);
    expect(h.book.get(pr)?.parkedAt).toBeDefined();
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('file park book reports a failed write (unwritable path) as false', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-repair-park-ro-'));
  try {
    // The book's parent «directory» is a regular file → mkdir/write fails.
    writeFileSync(join(root, 'land-graph'), 'not a dir');
    const book = fileRepairParkStore(join(root, 'land-graph', 'security-repair-park.json'));
    const e = nextRepairPark(null, { head: 'c'.repeat(40), why: 'x', source: 's' }, 1, 't').entry;
    expect(book.set(9, e)).toBe(false);
    expect(book.get(9)).toBeNull();
  } finally { rmSync(root, { force: true, recursive: true }); }
});
