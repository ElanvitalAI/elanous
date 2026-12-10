// OP-ELAN-TERMINAL-RETIRE T3b — the COS door in organ mode (`seat_reader: organ`): the eln OP tab is gone, so no row may stay in
// OP's box unless the Director (Claude OP) is its reader. Scene: a REAL MsgStore with the REAL shipped door table flipped to organ,
// 5 seeds × 60 mails to OP (hands · coordinators · pass senders · crown · p0 · decisions · info), the steward fresh for the first
// half and stale for the second. Expectations are literals of this file's model (rule 11):
//   every mail is stored exactly once (lost 0) · crown → OP (Director) · a pass sender → OP · fresh steward: every other row → COS
//   (① urgent/p0 = door-tier:urgent) · stale steward: first-class (p0) → OP (Director) · the rest held at COS · OP box = Director only.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../msg/msg-store.js';
import { cosDoorVerdict, readCosDoorPolicy, type CosDoorPolicy } from './cos-door.js';

const shipped = readCosDoorPolicy()!;
const organ: CosDoorPolicy = { ...shipped, seatReader: 'organ' };
const wake = (reason: string) => ({ verdict: 'wake-now' as const, reason });

test('the shipped table reads the organ (T4 · OP-SENDERS-REROUTE: the eln OP tab closed 12-09 14:2x)', () => {
  expect(shipped.seatReader).toBe('organ');
  expect(cosDoorVerdict(shipped, { from: 'HAND-01', to: 'OP' }, wake('p0'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  const tab: CosDoorPolicy = { ...shipped, seatReader: 'tab' };
  expect(cosDoorVerdict(tab, { from: 'HAND-01', to: 'OP' }, wake('p0'), 60_000)).toEqual({ action: 'pass', why: 'urgent (p0)' });
});

test('organ verdicts: crown stays (Director) · ① urgent / unknown wake-now / no verdict → COS urgent · pass senders · stale first-class → Director', () => {
  const post = (from: string, extra: Record<string, unknown> = {}) => ({ from, to: 'OP', refs: [], ...extra });
  expect(cosDoorVerdict(organ, post('HAND-01'), wake('crown'), 60_000)).toEqual({ action: 'pass', why: 'crown → Director (seat box)' });
  expect(cosDoorVerdict(organ, post('HAND-01', { crownDirective: 'crown-1209-1' }), { verdict: 'digest', reason: 'info' }, 60_000)).toEqual({ action: 'pass', why: 'crown → Director (seat box)' });
  expect(cosDoorVerdict(organ, post('HAND-01'), wake('p0'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  expect(cosDoorVerdict(organ, post('HAND-01'), wake('something-new'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  expect(cosDoorVerdict(organ, post('HAND-01'), null, 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  expect(cosDoorVerdict(organ, post('HAND-01'), wake('hand'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'important' });
  expect(cosDoorVerdict(organ, post('HAND-01'), { verdict: 'digest', reason: 'info' }, 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'routine' });
  expect(cosDoorVerdict(organ, post('COS'), wake('p0'), 60_000).action).toBe('pass');
  expect(cosDoorVerdict(organ, post('AUD'), wake('p0'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  expect(cosDoorVerdict(organ, post('HAND-01', { priority: 1 }), wake('p0'), 20 * 60_000).action).toBe('pass');
  expect(cosDoorVerdict(organ, post('HAND-01'), wake('hand'), 20 * 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'held' });
  expect(cosDoorVerdict(organ, post('HAND-01', { to: 'TC' }), wake('p0'), 60_000).action).toBe('pass');
});

const SENDERS = ['HAND-01', 'HAND-04', 'HAND-13', 'TC', 'BRD', 'UX', 'COS', 'CLAUDE-OP'];
const KINDS = ['info', 'status', 'report', 'request', 'question', 'decision', 'coord'];

test('scene: tab gone — 5 seeds × 60 mails to OP through the real store · lost 0 · OP box = Director only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cos-door-organ-'));
  try {
    for (let seed = 1; seed <= 5; seed += 1) {
      let x = seed * 7919;
      const rnd = (): number => { x = (x * 48271) % 2147483647; return x / 2147483647; };
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
      const base = Date.parse('2026-12-09T03:00:00Z') + seed * 86_400_000;
      let clock = base;
      let stewardAge = 60_000;
      const store = new MsgStore(join(dir, `s${seed}.db`), { now: () => new Date(clock), cosDoor: { policy: organ, stewardAgeMs: () => stewardAge } });
      const sent: Array<{ body: string; from: string; crown: boolean; p0: boolean; stale: boolean }> = [];
      try {
        for (let i = 0; i < 60; i += 1) {
          clock = base + i * 30_000;
          const stale = i >= 30;
          stewardAge = stale ? 20 * 60_000 : 60_000; // 20 min > stale_after 15 · < stale_open_after 120
          const from = pick(SENDERS);
          const crown = rnd() < 0.08;
          const p0 = !crown && rnd() < 0.15;
          const body = `s${seed} #${i} ${from}`;
          const env: MessageEnvelope = { from, to: 'OP', kind: pick(KINDS), body, ...(crown ? { crownDirective: `crown-s${seed}-${i}` } : {}), ...(p0 ? { priority: 1 } : {}) } as MessageEnvelope;
          store.post(env);
          sent.push({ body, from, crown, p0, stale });
        }
        const rows = store.db.query('SELECT recipient, body, refs_json AS refs FROM msg_messages').all() as Array<{ recipient: string; body: string; refs: string | null }>;
        let pending = 0; // the machine-digest park table exists only once a row was parked
        try { pending = (store.db.query('SELECT COUNT(*) AS n FROM msg_op_digest_pending').get() as { n: number }).n; } catch { pending = 0; }
        expect(pending).toBe(0);
        for (const s of sent) {
          const at = rows.filter((r) => r.body === s.body || r.body.endsWith(` ${s.body}`));
          expect({ seed, body: s.body, stored: at.length }).toEqual({ seed, body: s.body, stored: 1 }); // lost 0 · no duplicate
          const want = s.crown || s.from === 'COS' || s.from === 'CLAUDE-OP' || (s.stale && s.p0) ? 'OP' : 'COS';
          expect({ seed, body: s.body, at: at[0]!.recipient }).toEqual({ seed, body: s.body, at: want });
          if (want === 'COS' && !s.stale && s.p0) expect(at[0]!.refs ?? '').toContain('"door-tier:urgent"');
          if (want === 'COS' && s.stale) expect(at[0]!.refs ?? '').toContain('"door-tier:held"');
        }
        // OP's box holds only the Director's rows (crown · pass senders' cards · stale-steward first-class)
        const opBox = rows.filter((r) => r.recipient === 'OP').length;
        expect(opBox).toBe(sent.filter((s) => s.crown || s.from === 'COS' || s.from === 'CLAUDE-OP' || (s.stale && s.p0)).length);
      } finally { store.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
