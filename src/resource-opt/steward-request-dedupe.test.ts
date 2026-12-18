// RESOURCE-STEWARD-REQUEST-DEDUPE — 12-06 04:19Z/04:21Z: two eln OP stewards mailed the same pregate for six PR heads.
// The ledger, not one process's memory, decides whether a routine request was already sent.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMsgStore } from '../msg/msg-store.js';
import { liveStewardRequests, msgStoreSentLookup, readStewardRequestPolicy } from './steward-live.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function ledger() {
  const dir = mkdtempSync(join(tmpdir(), 'steward-dedupe-')); dirs.push(dir);
  const store = openMsgStore(join(dir, 'messages.db'));
  const posted: string[] = [];
  const post = (mail: Parameters<Parameters<typeof liveStewardRequests>[0]>[0]) => { store.append(mail); posted.push(mail.body); };
  const sent = msgStoreSentLookup((sql, args) => store.db.query(sql).all(...(args as (string | number)[])) as unknown[]);
  return { store, posted, post, sent };
}
const row = (pr: number, head: string) => ({ id: `r${pr}`, kind: 'pregate', seat: 'JUD-A', pr, head } as never);

describe('steward request dedupe (ledger)', () => {
  test('policy file is read and clamped', () => {
    const p = readStewardRequestPolicy();
    expect(p.pregateWindowMs).toBeGreaterThanOrEqual(60_000);
    expect(p.judgeWindowMs).toBeGreaterThanOrEqual(60_000);
  });

  test('two stewards (two TUIs, one sender) mail one pregate per PR head; a new head is a new request', () => {
    const l = ledger();
    const policy = () => ({ pregateWindowMs: 120 * 60_000, judgeWindowMs: 60 * 60_000 });
    const first = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, policy });
    const second = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, policy }); // the duplicate eln OP
    for (const pr of [36898, 40474, 40905]) expect(first.requestPregate!(row(pr, `h${pr}`))).toBe(true);
    for (const pr of [36898, 40474, 40905]) expect(second.requestPregate!(row(pr, `h${pr}`))).toBe(true);
    expect(l.posted).toHaveLength(3);
    // PR 3689 must not match PR 36898 (refs are JSON-quoted)
    second.requestPregate!(row(3689, 'h3689'));
    expect(l.posted).toHaveLength(4);
    second.requestPregate!(row(36898, 'hNEW'));
    expect(l.posted).toHaveLength(5);
    expect(l.posted.at(-1)).toContain('head hNEW');
  });

  test('a request mailed before the head ref existed (body line only) still dedupes; new mail carries head:<sha>', () => {
    const l = ledger();
    l.store.append({ from: 'OP', to: 'JUD-A', kind: 'request', intent: 'request', refs: ['pr:42', 'steward:pregate'],
      body: '[steward] pregate #42 on its current head abc123 (light) — no same-head receipt yet' } as never);
    const s = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, policy: () => ({ pregateWindowMs: 60_000, judgeWindowMs: 60_000 }) });
    s.requestPregate!(row(42, 'abc123'));
    expect(l.posted).toHaveLength(0);
    s.requestPregate!(row(42, 'def456'));
    expect(l.posted).toHaveLength(1);
    const refs = l.store.db.query('SELECT refs_json FROM msg_messages ORDER BY id DESC LIMIT 1').get() as { refs_json: string };
    expect(JSON.parse(refs.refs_json)).toContain('head:def456');
  });

  test('outside the window the request goes out again', () => {
    const l = ledger();
    let now = Date.now();
    const steward = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, now: () => now, policy: () => ({ pregateWindowMs: 60_000, judgeWindowMs: 60_000 }) });
    steward.requestPregate!(row(1, 'h1'));
    now += 2 * 60_000;
    steward.requestPregate!(row(1, 'h1'));
    expect(l.posted).toHaveLength(2);
  });

  test('judge requests dedupe per cell; no dedupe dep = old behaviour', () => {
    const l = ledger();
    const policy = () => ({ pregateWindowMs: 60_000, judgeWindowMs: 60_000 });
    const a = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, policy });
    const judge = { id: 'j', kind: 'judge', cell: 'CELL_A', pr: 7, ageMin: 30 } as never;
    a.requestJudge!(judge); a.requestJudge!(judge);
    expect(l.posted).toHaveLength(1);
    // `_` in a cell id is not a LIKE wildcard: CELLXA is a different cell
    a.requestJudge!({ id: 'k', kind: 'judge', cell: 'CELLXA', ageMin: 1 } as never);
    expect(l.posted).toHaveLength(2);
    const plain = liveStewardRequests(l.post, 'OP');
    plain.requestPregate!(row(9, 'h9')); plain.requestPregate!(row(9, 'h9'));
    expect(l.posted).toHaveLength(4);
  });

  test('a ledger failure fails open (sends) and is logged', () => {
    const l = ledger();
    const events: string[] = [];
    const s = liveStewardRequests(l.post, 'OP', {}, { sent: () => { throw new Error('db locked'); }, log: (e) => { events.push(e); },
      policy: () => ({ pregateWindowMs: 60_000, judgeWindowMs: 60_000 }) });
    s.requestPregate!(row(5, 'h5'));
    expect(l.posted).toHaveLength(1);
    expect(new Set(events)).toEqual(new Set(['steward-dedupe-failed']));
  });

  test('PREGATE-RESUBMIT-ORPHAN-HEAD: with a desk, a pregate row is a desk job (by = seat · UNKNOWN → steward) and no mail', () => {
    const l = ledger();
    const jobs: string[] = [];
    const desk = (j: { pr: number; head: string; by: string }) => { jobs.push(`${j.pr}@${j.head} ${j.by}`); return { key: `k${j.pr}`, status: 'queued', reused: false, requeued: false }; };
    const s = liveStewardRequests(l.post, 'OP', {}, { sent: l.sent, policy: () => ({ pregateWindowMs: 60_000, judgeWindowMs: 60_000 }) }, desk);
    const full = 'a'.repeat(40);
    expect(s.requestPregate!({ id: 'r1', kind: 'pregate', seat: 'JUD-A', pr: 1, head: full.slice(0, 12), headSha: full } as never)).toBe(true);
    expect(s.requestPregate!({ id: 'r2', kind: 'pregate', seat: 'UNKNOWN', pr: 2, head: full.slice(0, 12), headSha: full } as never)).toBe(true);
    expect(jobs).toEqual([`1@${full} JUD-A`, `2@${full} steward`]);
    expect(l.posted).toHaveLength(0);
    // no full head (an old row) → the old mail
    s.requestPregate!(row(3, 'h3'));
    expect(l.posted).toHaveLength(1);
  });
});
