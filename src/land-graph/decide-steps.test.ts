// LAND-DECIDE-HOT-PATH: the decide step clock — named segments add up · per-reader ms/calls · `this` and values kept · absent stays absent.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDecideStepClock, timedDecideDeps } from './decide-steps.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

test('phases add up per name, readers count calls and ms, the top line names both', () => {
  let t = 0; const clock = () => t;
  const s = createDecideStepClock(clock);
  t = 5; s.mark('ledger'); t = 25; s.mark('loop'); t = 30; s.mark('ledger');
  s.charge('receipt', 7); s.charge('receipt', 3); s.charge('prNow', 1);
  const snap = s.snapshot();
  expect(snap.phases).toEqual({ ledger: 10, loop: 20 });
  expect(snap.deps).toEqual({ receipt: { n: 2, ms: 10 }, prNow: { n: 1, ms: 1 } });
  expect(snap.top).toBe('phase loop 20 ms · reader receipt 10 ms/2');
});

test('timed deps keep this · values · throws · async results; an absent reader stays absent', async () => {
  let t = 0; const clock = () => t;
  const s = createDecideStepClock(clock);
  const d = {
    stateRoot: '/x',
    receipt(this: { stateRoot: string }, n: number) { t += 4; return { dir: `${this.stateRoot}/${n}` }; },
    async prNow(n: number) { t += 2; return n === 1 ? null : { number: n }; },
    security() { t += 1; throw new Error('boom'); },
    incremental: { mainSha: () => { t += 3; return 'm'; }, mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => 'fp' },
  } as unknown as LandDeps;
  const w = timedDecideDeps(d, s, clock);
  expect(w.receipt(9, 'h')).toEqual({ dir: '/x/9' } as never);
  expect(await w.prNow(2)).toEqual({ number: 2 } as never);
  expect(() => w.security(1, 'h')).toThrow('boom');
  expect(w.incremental!.mainSha()).toBe('m');
  expect(w.terra).toBeUndefined();
  expect(w.nameGuard).toBeUndefined();
  expect(s.snapshot().deps).toEqual({ receipt: { n: 1, ms: 4 }, 'incremental.mainSha': { n: 1, ms: 3 }, prNow: { n: 1, ms: 2 }, security: { n: 1, ms: 1 } });
  expect(d.incremental!.mainSha).not.toBe(w.incremental!.mainSha); // the caller's object is never rewritten
});

// #46580 r1 (core): the step clock is its own clock — never the injected budget clock `d.clock`. A budget clock that moves on every read
// (the stepping test clock) must see the same reads with step timings on or off: same decisions, same budget-parked count.
test('step timings on/off: the stepping budget clock is read the same number of times · same decisions · same deferred count', async () => {
  const prs: PrInfo[] = Array.from({ length: 48 }, (_, i) => ({ number: 72_000 + i, head: `${'c'.repeat(30)}${String(72_000 + i).padStart(10, '0')}`, base: 'main', draft: false,
    state: 'OPEN', title: `feat: step clock #${i}`, author: 'HAND-FIXTURE', files: [`src/s-${i}/index.ts`] }));
  const run = async (decideStepClock: LandDeps['decideStepClock']) => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'decide-steps-clock-')); roots.push(stateRoot);
    let t = 0; let reads = 0;
    const res = await tickLand({
      now: () => new Date('2026-12-15T00:00:00.000Z'), stateRoot, mode: 'shadow', slots: 4,
      listPrs: async () => prs.map(p => ({ ...p })), prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n, head) => (n % 3 === 0 ? { dir: join(stateRoot, String(n)), head, host: 'fixture', focused: ['a.test.ts'], rawDir: '' } : null),
      olderReceiptHead: () => null, focused: () => ({ pass: 2, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      decideBudgetSec: 180, clock: () => { reads++; t += 7_000; return t; }, decideStepClock,
    });
    return { reads, deferred: res.budget?.deferredDecides ?? 0, decisions: res.decisions.map(d => `${d.pr} ${d.action} ${d.cls ?? ''} ${d.why}`), steps: res.decideSteps };
  };
  const off = await run(null);
  let s = 0;
  const on = await run(() => (s += 13_000));
  const onDefault = await run(undefined);
  expect(off.deferred).toBeGreaterThan(0); // the fixture does reach the budget
  expect(off.steps).toBeUndefined();
  expect(on.steps?.phases.loop).toBeGreaterThan(0);
  for (const r of [on, onDefault]) {
    expect(r.reads).toBe(off.reads);
    expect(r.deferred).toBe(off.deferred);
    expect(r.decisions).toEqual(off.decisions);
  }
});
