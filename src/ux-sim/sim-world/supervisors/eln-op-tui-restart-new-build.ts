// ELN-OP-TUI-RESTART-NEW-BUILD (12-19 · the ELN OP screen «⟳ 재기동 필요 (새 판 d85a8a33)» and no restart) — the scene.
// After SEAT-RENAME-DIRECTOR the OP face runs as DIRECTOR; the in-place list named only 'OP', so the DIRECTOR TUI never
// switched (mshq 12-19 debug: 4 stale-install markers · 0 seat.inplace-update rows). The real tick (seatInPlaceTick) and the
// real restore (restoreSeatCarry) over a seat folder in the universe:
// C1 DIRECTOR idle behind the install → go: carry written (draft · notices · durable files), the pane leaves for the launcher,
//    the new build restores the draft and notices with the durable files unchanged.
// E1 a queued person line → wait (queued-person-line) · after it is processed → go (큐 보류분 처리 뒤 자동).
// E2 a running turn → wait (turn-running) · a person typing → wait (person-typing).
// E3 OP (the organ address) still moves in place · a hand seat never does (not-a-coordinator).
// F1 the new entry does not start (--version) twice → stays on the old build with one card · never leaves.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { restoreSeatCarry, seatInPlaceTick, type SeatInPlacePorts } from '../../../tui/seat-inplace-wire.js';
import type { SimWorldScenario } from '../types.js';

const OLD = 'ffdff53cec20aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NEW = '91cf46c3bf8cbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function seat(root: string, name: string, running = OLD) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true });
  const files = { wakeups: join(dir, 'wakeups.json'), autopilot: join(dir, 'autopilot.json') };
  writeFileSync(files.wakeups, JSON.stringify({ entries: [{ id: 'w1', at: '2026-12-19T10:00:00Z', text: 'check land train' }] }));
  writeFileSync(files.autopilot, JSON.stringify({ mode: 'auto', goal: '0.4.20 roster green' }));
  const s = { busy: false, draft: '', lastKey: 0, now: 10_000_000, probeOk: true, queue: [] as { kind: string; text: string; source?: string }[], left: [] as string[], cards: [] as string[] };
  const ports: SeatInPlacePorts = {
    seat: name, sessionId: () => `sess-${name}`, carryRoot: dir, installRoot: dir, runningCommit: running,
    installedCommit: () => NEW, busy: () => s.busy, capsulesActive: () => false,
    draft: () => s.draft, setDraft: (t) => { s.draft = t; }, lastHumanKeyAt: () => s.lastKey,
    queueItems: () => s.queue, enqueuePerson: (t) => { s.queue.push({ kind: 'user', text: t }); },
    enqueueNotice: (t, source) => { s.queue.push({ kind: 'notice', text: t, source }); },
    provider: () => ({ provider: 'openai-codex', model: 'gpt-6.1' }), durableFiles: () => files,
    releaseWindow: () => null, probe: () => s.probeOk, leave: (id) => { s.left.push(id); }, card: (b) => { s.cards.push(b); },
    now: () => s.now, log: () => {},
  };
  return { ports, s };
}
const memo = () => ({ failed: new Set<string>(), probeFailures: new Map<string, number>(), leaving: false });
const reason = (d: { action: string; reason?: string }) => `${d.action}${d.reason ? `:${d.reason}` : ''}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-OP-TUI-RESTART-NEW-BUILD',
  title: 'the OP face (DIRECTOR) moves to a new installed build in place at an idle boundary, keeping draft, notices and durable files',
  async run(ctx) {
    const root = ctx.universeRoot;
    // C1 + E1: DIRECTOR with a queued person line, a held notice and a draft not touched for a minute
    const d = seat(root, 'DIRECTOR');
    d.s.draft = 'next: check #48264 pregate'; d.s.lastKey = d.s.now - 60_000;
    d.s.queue.push({ kind: 'user', text: '착지 상태 알려줘' }, { kind: 'notice', text: 'rail: 0.4.20 d85a8a33 installed', source: 'rail' });
    const m = memo();
    const first = reason(seatInPlaceTick(d.ports, m));
    d.s.queue = d.s.queue.filter((q) => q.kind !== 'user'); // the queued person line was answered
    const second = reason(seatInPlaceTick(d.ports, m));
    // the new build boots in the same folder
    const n = seat(root, 'DIRECTOR', NEW);
    const restored = restoreSeatCarry(n.ports);
    // E2
    const b = seat(root, 'DIRECTOR-BUSY'); b.ports = { ...b.ports, seat: 'DIRECTOR' }; b.s.busy = true;
    const busy = reason(seatInPlaceTick(b.ports, memo()));
    const t = seat(root, 'DIRECTOR-TYPING'); t.ports = { ...t.ports, seat: 'DIRECTOR' }; t.s.draft = 'typing'; t.s.lastKey = t.s.now - 2_000;
    const typing = reason(seatInPlaceTick(t.ports, memo()));
    // E3
    const op = seat(root, 'OP'); const opDecision = reason(seatInPlaceTick(op.ports, memo()));
    const hand = seat(root, 'HAND-CC-4'); const handDecision = reason(seatInPlaceTick(hand.ports, memo()));
    // F1
    const p = seat(root, 'DIRECTOR-PROBE'); p.ports = { ...p.ports, seat: 'DIRECTOR' }; p.s.probeOk = false;
    const pm = memo();
    const probe = [reason(seatInPlaceTick(p.ports, pm)), reason(seatInPlaceTick(p.ports, pm)), reason(seatInPlaceTick(p.ports, pm))];
    const seen = {
      director: { first, second: second.startsWith('go') ? 'go' : second, left: d.s.left, restored: restored.restored, lost: restored.lost,
        draft: n.s.draft, notices: n.s.queue.filter((q) => q.kind === 'notice').map((q) => q.text) },
      busy, typing, op: opDecision.startsWith('go') ? 'go' : opDecision, hand: handDecision,
      probe: { decisions: probe, left: p.s.left.length, cards: p.s.cards.length },
    };
    ctx.recorder.event('eln-op-tui-restart', seen);
    const want = {
      director: { first: 'wait:queued-person-line', second: 'go', left: ['sess-DIRECTOR'], restored: true, lost: [],
        draft: 'next: check #48264 pregate', notices: ['rail: 0.4.20 d85a8a33 installed'] },
      busy: 'wait:turn-running', typing: 'wait:person-typing', op: 'go', hand: 'none:not-a-coordinator',
      probe: { decisions: ['wait:probe-retry', 'stay-card:probe-failed', 'none:already-failed'], left: 0, cards: 1 },
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'in-place restart', diff: JSON.stringify({ seen, want }) };
  },
}];
