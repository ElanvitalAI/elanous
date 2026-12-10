import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { messageRouteFor } from '../../loops/msg-address.js';
import { addressVerdict, BUILTIN_MAIL_ADDRESSES_FILE, currentAddressOf, DeadAddressError, mailAddressBookFrom, readMailAddressBook } from './addresses.js';

const book = mailAddressBookFrom({
  fallback: 'SIM-HQ',
  addresses: {
    'SIM-DEAD': { answer: 'none', guide: 'go to SIM-KEEPER', automation: 'SIM-KEEPER', passKinds: ['coord'] },
    'SIM-OLD': { forward: 'SIM-NEW' },
    'SIM-BROKEN': { answer: 'none' },
    'SIM-REVIVED': { answer: 'seat', guide: 'x' },
  },
});

test('rows: none needs a guide · seat removes a row · forward', () => {
  expect([...book.rows.keys()].sort()).toEqual(['SIM-DEAD', 'SIM-OLD']);
  expect(book.problems).toEqual(['address SIM-BROKEN: needs forward: <address> or answer: none with a guide']);
});

test('verdicts', () => {
  expect(addressVerdict(book, { from: 'SIM-HAND', to: 'SIM-DEAD', seatTurn: true })).toEqual({ action: 'refuse', guide: 'go to SIM-KEEPER' });
  expect(addressVerdict(book, { from: 'SIM-HAND', to: 'SIM-DEAD', kind: 'coord', seatTurn: true })).toEqual({ action: 'pass' });
  expect(addressVerdict(book, { from: 'SIM-LOOP', to: 'sim-dead', seatTurn: false })).toEqual({ action: 'forward', to: 'SIM-KEEPER', note: 'nobody answers SIM-DEAD — automatic mail → SIM-KEEPER' });
  expect(addressVerdict(book, { from: 'SIM-KEEPER', to: 'SIM-DEAD', seatTurn: false })).toEqual({ action: 'forward', to: 'SIM-HQ', note: 'nobody answers SIM-DEAD — automatic mail → SIM-HQ' });
  expect(addressVerdict(book, { from: 'SIM-HAND', to: 'SIM-OLD', seatTurn: true })).toEqual({ action: 'forward', to: 'SIM-NEW', note: 'SIM-OLD → SIM-NEW (SIM-OLD 는 옛 주소다 — --to SIM-NEW)' });
  expect(addressVerdict(book, { from: 'SIM-HAND', to: 'SIM-ANY', seatTurn: true })).toEqual({ action: 'pass' });
});

test('the built-in table parses with no problems (RES · REL refused · demoted loops forwarded)', () => {
  const live = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]);
  expect(live.problems).toEqual([]);
  expect(live.rows.get('RES')?.answer).toBe('none');
  expect(live.rows.get('REL')?.passKinds).toEqual(['coord']);
  expect(live.rows.get('WATCHERS-CHECK')?.forward).toBe('GUARDIAN');
});

test('an override row revives an address (answer: seat)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-addr-'));
  const over = join(dir, 'mail-addresses.yaml');
  writeFileSync(over, 'addresses:\n  RES: { answer: seat }\n');
  const b = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE, over]);
  expect(b.rows.has('RES')).toBe(false);
  expect(b.rows.has('REL')).toBe(true);
});

test('store: a seat post is refused (nothing stored) · an automatic post is forwarded with its ref · off without a book', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-addr-store-'));
  const store = new MsgStore(join(dir, 'm.db'), { addressBook: book });
  try {
    expect(() => store.post({ from: 'SIM-HAND', to: 'SIM-DEAD', kind: 'request', body: 'receipt?' }, { dedupe: true })).toThrow(DeadAddressError);
    expect((store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n).toBe(0);
    const m = store.appendWithProvenance({ from: 'SIM-LOOP', to: 'SIM-DEAD', kind: 'request', body: 'proposal' }, 'sim-key-1');
    expect([m.to, m.body, m.refs]).toEqual(['SIM-KEEPER', '[forwarded from SIM-DEAD] proposal', ['forwarded-from:SIM-DEAD']]);
  } finally { store.close(); }
  const plain = new MsgStore(join(dir, 'p.db'));
  try { expect(plain.post({ from: 'SIM-HAND', to: 'RES', kind: 'request', body: 'x' }, { dedupe: true }).to).toBe('RES'); } finally { plain.close(); }
});

test('an alias goes to its declared reader even when the reader is the sender (review r1)', () => {
  expect(addressVerdict(book, { from: 'SIM-NEW', to: 'SIM-OLD', seatTurn: false })).toEqual({ action: 'forward', to: 'SIM-NEW', note: 'SIM-OLD → SIM-NEW (SIM-OLD 는 옛 주소다 — --to SIM-NEW)' });
});

test('a malformed override row keeps the built-in row in force (review r1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-addr-bad-'));
  const over = join(dir, 'mail-addresses.yaml');
  writeFileSync(over, 'addresses:\n  RES: { answer: none }\n  SIM-NEW-DEAD: { answer: none, guide: "ask SIM-X" }\n');
  const b = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE, over]);
  expect(b.rows.get('RES')?.answer).toBe('none');
  expect(b.rows.get('RES')?.automation).toBe('GUARDIAN');
  expect(b.rows.get('SIM-NEW-DEAD')?.guide).toBe('ask SIM-X');
  expect(b.problems).toEqual([`${over}: address RES: needs forward: <address> or answer: none with a guide`]);
});

test('COS-RENAME: the OP chief of staff answers at COS — a seat post to the old STEWARD-MAIL reaches COS with its ref', () => {
  const live = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]);
  expect(live.rows.get('STEWARD-MAIL')?.forward).toBe('COS');
  expect(live.rows.has('COS')).toBe(false); // COS itself is an answering address — no row
  const dir = mkdtempSync(join(tmpdir(), 'mail-addr-cos-'));
  const store = new MsgStore(join(dir, 'm.db'), { addressBook: live });
  try {
    const m = store.post({ from: 'TC', to: 'STEWARD-MAIL', kind: 'request', body: 'runner?' }, { dedupe: true });
    expect([m.to, m.refs]).toEqual(['COS', ['forwarded-from:STEWARD-MAIL']]);
    expect(store.post({ from: 'TC', to: 'loop:steward-mail', kind: 'request', body: 'runner again?' }, { dedupe: true }).to).toBe('COS');
  } finally { store.close(); }
});

// ALIAS-OWNER-WAKE (OP 조직 결정 12-10): the seven demoted cron addresses are read and woken by their owner — the store moves the
// post (a body's own self-addressed incident too), and route/wake answer the owner's loop, not the voiceless body.
test('ALIAS-OWNER-WAKE scene: alias post → owner box · self-post moves too · route/wake = the owner loop', () => {
  const live = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]);
  const owners: Record<string, string> = { AUD: 'JUDGE-BUTLER', AUTOPSY: 'RUN-DOCTOR', 'RUN-SUPERVISOR': 'RUN-DOCTOR', MACROPHAGE: 'GUARDIAN', 'SILENCE-WATCH': 'GUARDIAN', 'WATCHERS-CHECK': 'GUARDIAN', 'FED-ANALYST': 'GUARDIAN' };
  const dir = mkdtempSync(join(tmpdir(), 'mail-alias-owner-'));
  const store = new MsgStore(join(dir, 'm.db'), { addressBook: live });
  try {
    for (const [alias, owner] of Object.entries(owners)) {
      expect(currentAddressOf(alias, live)).toBe(owner);
      expect(store.appendWithProvenance({ from: 'OP', to: alias, kind: 'request', body: 'x' }, `k-${alias}`).to).toBe(owner);
      // the demoted body's own incident post (from === to) no longer stays in the unread alias box
      expect(store.appendWithProvenance({ from: alias, to: alias, kind: 'request', body: 'incident' }, `s-${alias}`).to).toBe(owner);
      const r = messageRouteFor(alias);
      expect(r?.msgAddress).toBe(owner);
      expect(r?.wake).toBe('cron');
    }
    expect(currentAddressOf('SUPERVISOR-AUDITOR', live)).toBe('JUDGE-BUTLER');
  } finally { store.close(); }
  // a non-alias self-post still passes as addressed
  expect(addressVerdict(live, { from: 'GUARDIAN', to: 'GUARDIAN', seatTurn: false })).toEqual({ action: 'pass' });
});
