// RX-VERIFY-MACHINE-PROBE (B2 · 내부 문서 `TC-SUPER-ELAN` §3 · crown 12-17 03:0x) — «verified» is read by a machine:
//   TEXT        a free-text verify is refused when the row is written (the 12-17 TC rows said «처방 확인됨» and nobody could read it)
//   SELF        an Elan prescribing to itself is refused (self_owned_rx) · an act receipt (own act read back) says so explicitly
//   PROBE       probe:<kind>:<arg> with a declared kind is accepted · an undeclared kind is refused
//   DUE         at due the sweep re-reads the probe: true → verified · false → next succession address · no reader → unmeasured → handoff
//   WRITERS     every shipped writer's verify is machine-readable (organ · intake · COS card · council · host health · knob freeze · KPI tree)
// Expected values are independent literals.
import { describe, expect, test } from 'bun:test';
import { loadElanLedgerPolicy, parseProbe, rxRow, sweepRx, verifyIsMachine } from './index.js';

const NOW = new Date('2026-12-17T03:40:00.000Z');
const p = loadElanLedgerPolicy();
const base = { id: 'tc:x', elan: 'TC', kpi: 'k', symptom: 's', actor: 'DSP', door: 'eln work next', due: '2026-12-17T04:10:00.000Z' };

describe('RX-VERIFY-MACHINE-PROBE', () => {
  test('TEXT: a prose verify is refused when written', () => {
    expect(() => rxRow({ ...base, verify: '처방 확인됨' }, NOW, p)).toThrow('is text');
    expect(() => rxRow({ ...base, verify: 'the parent decides' }, NOW, p)).toThrow('is text');
  });
  test('SELF: an Elan does not prescribe to itself · an act receipt is the named exception', () => {
    expect(() => rxRow({ ...base, actor: 'tc', verify: 'seat_cells_waiting <= 10' }, NOW, p)).toThrow('self_owned_rx');
    const r = rxRow({ ...base, actor: 'TC', verify: 'probe:host-health:w=down' }, NOW, p, { actReceipt: true });
    expect([r.actor, r.actReceipt]).toEqual(['TC', true]);   // the exception is marked on the row (audit)
  });
  test('PROBE: declared kinds pass · an undeclared kind is text', () => {
    expect(verifyIsMachine('probe:door-ran:fleet-goal#mail12', p)).toBe(true);
    expect(verifyIsMachine('probe:pr-ready:47070', p)).toBe(true);
    expect(verifyIsMachine('probe:vibes:good', p)).toBe(false);
    // r1b: an undeclared probe shaped like a predicate is still refused · a declared probe is never read as a KPI
    expect(verifyIsMachine('probe:vibes:x<=5', p)).toBe(false);
    expect(verifyIsMachine('probe:vibes:x measured', p)).toBe(false);
    expect(verifyIsMachine('kpi:lands_per_hour>=30', p)).toBe(true);
    expect(parseProbe('probe:host-health:mshq=up')).toEqual({ kind: 'host-health', arg: 'mshq=up' });
  });
  test('DUE: the sweep re-reads the probe — true → verified · false → handoff · no reader → unmeasured handoff', () => {
    const row = rxRow({ ...base, verify: 'probe:pr-ready:47070' }, NOW, p);
    const early = new Date('2026-12-17T03:50:00.000Z'); const late = new Date('2026-12-17T04:11:00.000Z');
    expect(sweepRx([row], early, () => null, p, pr => pr.kind === 'pr-ready' && pr.arg === '47070').map(s => [s.to, s.row.why])).toEqual([['verified', 'verify holds: probe:pr-ready:47070']]);
    expect(sweepRx([row], early, () => null, p, () => false)).toEqual([]);
    expect(sweepRx([row], late, () => null, p, () => false).map(s => [s.to, s.row.actor])).toEqual([['handoff', 'OP']]);
    expect(sweepRx([row], late, () => null, p).map(s => s.row.why)).toEqual(['due 2026-12-17T04:10:00.000Z passed · probe pr-ready unmeasured · DSP missed']);
  });
  test('SCOPED KPI (r1 must): organ_stalled:<ORGAN> reads as one KPI id', async () => {
    const { parsePredicate } = await import('./index.js');
    expect(parsePredicate('kpi:organ_stalled:JUDGE-BUTLER<=90')).toEqual({ kpi: 'organ_stalled:JUDGE-BUTLER', op: '<=', value: 90 });
    expect(rxRow({ ...base, actor: 'REVIEW-LOOP', elan: 'BOTTLENECK-DOCTOR', verify: 'kpi:organ_stalled:REVIEW-LOOP<=90' }, NOW, p).verify).toBe('kpi:organ_stalled:REVIEW-LOOP<=90');
  });
  test('ROUND-TRIP (r1b): actReceipt survives appendRx → readRx · a probe arg shaped <op><n> is swept by the probe reader', async () => {
    const { appendRx, readRx } = await import('./index.js');
    const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const f = join(mkdtempSync(join(tmpdir(), 'rx-rt-')), 'rx.jsonl');
    appendRx(f, [rxRow({ ...base, actor: 'TC', verify: 'probe:host-health:w=down' }, NOW, p, { actReceipt: true })]);
    expect(readRx(f).map(r => r.actReceipt)).toEqual([true]);
    const row = rxRow({ ...base, verify: 'probe:file:x.json#n<=5' }, NOW, p);
    const seen: string[] = [];
    const steps = sweepRx([row], new Date('2026-12-17T03:50:00.000Z'), () => 0, p, pr => { seen.push(pr.kind); return true; });
    expect([seen, steps.map(s => s.to)]).toEqual([['file'], ['verified']]);
  });
  test('WRITERS: the shipped verify forms are all machine-readable', () => {
    for (const v of ['oldest_cell_wait_min <= 1440', 'seat_cells_waiting <= 200', 'probe:door-ran:fleet-goal#mail403109', 'probe:door-ran:cos-card#TC-X@0.4.18',
      'probe:council-not-red:review-starved', 'probe:host-health:mshq=down', 'probe:decision-row:TC/stage-slots.impl.cap', 'open_faults measured', 'kpi:land_refusals<=5',
      // r1 must: the bottleneck doctor's per-organ stall rows (cos-capacity.yaml receivers) — scoped KPI ids
      'kpi:organ_stalled:REVIEW-LOOP<=90', 'kpi:organ_stalled:TRAIN-MANAGER<=90', 'kpi:organ_stalled:GATE-DESK<=90'])
      expect([v, verifyIsMachine(v, p)]).toEqual([v, true]);
  });
});
