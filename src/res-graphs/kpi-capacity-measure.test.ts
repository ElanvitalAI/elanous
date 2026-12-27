// KPI-MEASURE-GIT-FIRST scene (12-04 18:43 실측: git origin/main 13 lands in the last hour · `eln fed kpi` light «landed/h 0» because the
// pulse throughput row stopped at 08:06Z — op-pulse measure timed out at 120 s on the loaded HQ). The capacity loop must read git first
// and never turn a stopped writer into 0. Literal expectations · fake git runner (no real repo).
import { expect, test } from 'bun:test';
import { gitLandCount } from '../fed-state/kpi';
import { pickMeasured } from './kpi-capacity';

const end = new Date('2026-12-04T09:43:00Z');
const start = new Date('2026-12-04T08:43:00Z');
const log = (n: number) => Array.from({ length: n }, (_, i) => `2026-12-04T09:${String(i + 1).padStart(2, '0')}:00+00:00\0${i.toString(16).padStart(40, '0')}\0feat: thing ${i} (#${42700 + i})\0\0`).join('');

test('git counts all first-parent lands in the window', () => {
  expect(gitLandCount(start, end, () => ({ status: 0, stdout: log(13) }))).toBe(13);
  expect(gitLandCount(start, end, () => ({ status: 0, stdout: '' }))).toBe(0);           // git answered: really zero
  expect(gitLandCount(start, end, () => ({ status: 128, stdout: '' }))).toBe(null);      // git failed: unmeasured, not zero
  expect(gitLandCount(start, end, () => { throw new Error('spawn timeout'); })).toBe(null);
});

test('18:43 scene: pulse row stale (08:06Z) · git 13 → lands 13 from git, greens from the fact ledger', () => {
  const m = pickMeasured({ git: 13, pulse: { lands: 3, greens: null, from: 'land signal rows (1h)' }, factGreens: 4 });
  expect(m).toEqual({ lands: 13, greens: 4, from: 'lands git origin/main 1h · greens fact ledger greens 1h' });
});

test('fresh pulse row: lands still from git (every landing path) · greens from the pulse', () => {
  expect(pickMeasured({ git: 12, pulse: { lands: 9, greens: 6, from: 'pulse 09:06Z' }, factGreens: 3 }))
    .toEqual({ lands: 12, greens: 6, from: 'lands git origin/main 1h · greens pulse 09:06Z' });
});

test('git unreadable → the pulse / land-graph rows · nothing at all → null (the graph reports «unmeasured», never acts on 0)', () => {
  expect(pickMeasured({ git: null, pulse: { lands: 5, greens: null, from: 'land signal rows (1h)' }, factGreens: null }))
    .toEqual({ lands: 5, greens: null, from: 'lands land signal rows (1h) · greens unmeasured' });
  expect(pickMeasured({ git: null, pulse: { lands: null, greens: null, from: 'unmeasured' }, factGreens: null }))
    .toEqual({ lands: null, greens: null, from: 'lands unmeasured · greens unmeasured' });
});
