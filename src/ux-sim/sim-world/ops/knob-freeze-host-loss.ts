// KNOB-FREEZE-HOST-LOSS (P0 · OP 12-14 14:4x): the land stage's up-step 10 → 29 was measured on minim5 ⊕ msb1; msb1 went dark at
// 04:31Z, so «no effect ×2» froze the stage (04:31:38Z), a room-0 tick took the cap 10 → 0 at 04:37Z and the freeze then cancelled
// every up-step for two hours («그대로 · 구조 처방 대기») while spot workers brought the lane room to 74. impl sat frozen at 0 the same way.
// Replay on the shipped stage-slots.yaml ⊕ elan-ledger.yaml, the file knob ledger (appendKnob / readKnobs) and gateStageSlots:
//   C1 — the freeze's own host leaves the lane (registry health down) → one `kept` host-loss row names it · the up-step goes through
//        as a new knob row on the lane without it · no parent Rx
//   C2 — a frozen cap that fell below the freeze's last working value climbs back to it as room returns (never above)
//   E1 — hosts still in the lane (closed only as not needed) → frozen as before, cap held
//   U1 — the ledger rows are read back from the knob file each tick (the stage-slots node's own ledger door)
import { join } from 'node:path';
import { appendKnob, loadElanLedgerPolicy, readKnobs } from '../../../kit/elan-ledger/index.js';
import type { StageSlotsSnapshot } from '../../../kit/stage-slots/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'KNOB-FREEZE-HOST-LOSS';
const minute = 60_000; // unit conversion for the simulated clock
const t0 = Date.parse('2026-12-14T04:04:00Z');

type Lane = { open: Array<{ host: string; room: number }>; room: number; roomAll: number; closed: Array<{ host: string; why: string }>; dropped: [] };
const lane = (open: Array<[string, number]>, closed: Array<[string, string]> = []): Lane => ({ open: open.map(([host, room]) => ({ host, room })),
  room: open.reduce((n, [, r]) => n + r, 0), roomAll: open.reduce((n, [, r]) => n + r, 0), closed: closed.map(([host, why]) => ({ host, why })), dropped: [] });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: scene, title: 'A freeze measured on a host that left the lane lifts as host loss; a frozen cap climbs back to its last working value', async run(ctx) {
    const policy = liveStageSlotsPolicy(); const ep = loadElanLedgerPolicy();
    const run = (name: string) => {
      const file = join(ctx.universeRoot, name, 'elan', 'guardian', 'knobs.jsonl');
      return (prev: number, cap: number, queueDepth: number, l: Lane, min: number) => {
        const snapshot = { at: new Date(t0 + min * minute).toISOString(), line: 'land',
          stages: { land: { wired: true, prev, cap, delta: cap - prev, why: `대기 ${queueDepth} ÷ 슬롯 ${prev}`, queueDepth, doneInWindow: 0, lastGoodCap: cap, lane: l } } } as unknown as StageSlotsSnapshot;
        const g = gateStageSlots({ snapshot, policy, ledger: readKnobs(file), elan: 'GUARDIAN', parent: 'OP', now: new Date(t0 + min * minute), elanPolicy: ep });
        appendKnob(file, g.rows);
        return { cap: (g.snapshot.stages.land as { cap: number }).cap, rows: g.rows, held: g.held, rx: g.escalations.length, why: (g.snapshot.stages.land as { why: string }).why };
      };
    };
    const both = lane([['minim5', 18], ['msb1', 11]]);
    // The setup needs a genuine host-bound freeze. Spare room at verification now keeps the step.
    const busy = lane(both.open.map(({ host }) => [host, 1]));
    const freeze = (tick: ReturnType<typeof run>) => {
      tick(4, 10, 80, both, 0);                       // 04:04 4 → 10
      tick(10, 20, 81, busy, 10);                     // verify 4→10 (no land) · 10 → 20
      return tick(20, 29, 81, busy, 20);              // verify 10→20 (no land) → frozen · own up-step held
    };
    // C1 · U1 — msb1 leaves (registry health down) · spot hosts open
    const lost = run('lost');
    const f = freeze(lost);
    const down = lane([['minim5', 18], ['spot-a', 8], ['spot-b', 8]], [['msb1', 'unhealthy (registry health down)']]);
    const lifted = lost(20, 34, 75, down, 30);
    // C2 — same freeze, the cap fell to 0 on a room-0 tick, hosts unchanged → climbs back to the freeze's last working value
    const ceil = run('ceiling');
    const fc = freeze(ceil);
    const back = ceil(0, 29, 75, both, 30);
    const above = ceil(back.cap, 29, 75, both, 35);
    // E1 — msb1 only closed as not needed → frozen as before
    const stays = run('stays');
    freeze(stays);
    const held = stays(20, 29, 75, lane([['minim5', 18]], [['msb1', 'not needed for the slot count']]), 30);
    const measured = {
      frozen: f.rows.map(r => r.status), frozenHosts: f.rows.find(r => r.status === 'frozen')?.hosts ?? null,
      lifted: lifted.rows.map(r => `${r.status}:${r.from}->${r.to}`), liftWhy: lifted.rows[0]?.why ?? null, liftedCap: lifted.cap, liftedRx: lifted.rx, newHosts: lifted.rows[1]?.hosts ?? null,
      ceilingFrozen: fc.rows.some(r => r.status === 'frozen'), back: back.cap, backHeld: back.held, above: above.cap,
      stays: [held.cap, held.held, held.rows.length],
    };
    ctx.recorder.event('knob.freeze-host-loss', measured);
    const ok = measured.frozen.join() === 'reverted,frozen' && JSON.stringify(measured.frozenHosts) === '["minim5","msb1"]'
      && measured.lifted.join() === 'kept:20->20,applied:20->34' && String(measured.liftWhy).includes('host loss: msb1') && measured.liftedCap === 34 && measured.liftedRx === 0
      && JSON.stringify(measured.newHosts) === '["minim5","spot-a","spot-b"]'
      && measured.ceilingFrozen && measured.back === 10 && measured.backHeld.join() === 'land' && measured.above === 10
      && JSON.stringify(measured.stays) === '[20,["land"],0]';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  } },
];
