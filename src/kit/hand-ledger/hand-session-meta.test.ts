// HAND-LEDGER session meta projection (DESKTOP-HAND-TAB postmerge slice 1) — §1d `session.updated` payload
// can carry host·title·unread when a producer provides them. Current runner does not provide them; this test
// covers projection only, not pane-row integration. The ledger and event schema remain unchanged.
import { expect, test } from 'bun:test';
import { projectHandLedger } from './index.js';
import type { HandExecutionEvent } from './events.js';

const at = (seq: number) => `2026-12-02T10:${String(seq).padStart(2, '0')}:00.000Z`;
const ev = (seq: number, kind: HandExecutionEvent['kind'], payload: Readonly<Record<string, unknown>>): HandExecutionEvent =>
  ({ event: 'hand-event', at: at(seq), seq, hand: 'ux-r3', sessionId: 'sess-1', turnId: 'turn-0', kind, payload });

test('session.updated payload projects host·title·unread onto the session row', () => {
  const p = projectHandLedger([ev(1, 'session.updated', { state: 'ready', cwd: '/w', host: 'msb1', title: 'UX 세션', unread: 2 })]);
  expect(p.sessions['sess-1']).toMatchObject({ host: 'msb1', title: 'UX 세션', unread: 2 });
});

test('later session.updated refines fields; junk values and absent fields change nothing', () => {
  const p = projectHandLedger([
    ev(1, 'session.updated', { host: 'minim5', title: 'a', unread: 1 }),
    ev(2, 'session.updated', { title: 'b', unread: 'x' }),
    ev(3, 'session.updated', {}),
  ]);
  expect(p.sessions['sess-1']).toMatchObject({ host: 'minim5', title: 'b', unread: 1 });
});

test('a session with no session.updated meta defaults host=""/title=""/unread=0 — replay never invents data', () => {
  const p = projectHandLedger([
    ev(1, 'turn.started', { turnId: 'turn-0' }),
    ev(2, 'turn.terminal', { status: 'completed', disposition: 'reusable' }),
  ]);
  expect(p.sessions['sess-1']).toMatchObject({ host: '', title: '', unread: 0 });
});
