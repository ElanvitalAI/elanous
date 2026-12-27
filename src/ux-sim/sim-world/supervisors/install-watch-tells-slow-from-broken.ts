// Real rail-watch state and decisions; only the build checks and rollback door are synthetic.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickRailWatch, readRailWatch, type RailWatchDeps, type SmokeResult } from '../../../land-graph/rail-watch.js';
import type { SimWorldScenario } from '../types.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const pass = (): SmokeResult[] => [{ id: 'version', ok: true, detail: 'exit 0', elapsedMs: 12 }];
const fail = (detail: string, elapsedMs: number): SmokeResult[] => [{ id: 'version', ok: false, detail, elapsedMs }];

function trial(root: string, checks: SmokeResult[][], auto: boolean, confirmReads: number) {
  let sha = A, moves = 0, previousChecks = 0;
  const deps: RailWatchDeps = {
    stateRoot: root, now: () => new Date('2026-12-26T12:00:00Z'), installedSha: () => sha,
    runSmokes: () => checks.shift() ?? pass(),
    runPreviousSmokes: () => { previousChecks++; return pass(); },
    landedBetween: () => [], post: () => {}, recipients: [], installSource: () => 'rail-edge',
    rollbackPolicy: { enabled: true, auto, confirmReads, maxPerDay: 2, cooldownMin: 60, verifyMin: 10, railSourcePattern: 'rail-edge' },
    rollback: () => { moves++; sha = A; return { ok: true, to: A }; },
  };
  assert.equal(tickRailWatch(deps).status, 'baseline');
  sha = B;
  const result = tickRailWatch(deps);
  return { result, moves, previousChecks, state: readRailWatch(root) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-WATCH-TELLS-SLOW-FROM-BROKEN',
  title: 'Install watch distinguishes latency from a broken build',
  async run(ctx) {
    const slow = trial(join(ctx.universeRoot, 'slow'), [pass(), fail('exit timeout (60 s) · first', 60001), pass()], true, 0);
    assert.equal(slow.result.status, 'flake'); // C1: first timeout, previous passes, new recheck passes
    assert.equal(slow.moves, 0);
    assert.equal(slow.previousChecks, 1);
    const absent = trial(join(ctx.universeRoot, 'absent'), [pass(), fail('exit timeout (60 s) · first', 60001), []], true, 0);
    assert.equal(absent.result.status, 'inconclusive');
    assert.equal(absent.result.reason, 'new-check-missing');
    assert.equal(absent.moves, 0);
    const lateSlow = trial(join(ctx.universeRoot, 'late-slow'), [pass(), fail('exit timeout (60 s) · first', 60001), fail('exit timeout (60 s) · second', 60002), pass()], true, 1);
    assert.equal(lateSlow.result.status, 'flake');
    assert.equal(lateSlow.moves, 0);
    const broken = trial(join(ctx.universeRoot, 'broken'), [pass(), fail('exit timeout (60 s) · first', 60001), fail('exit timeout (60 s) · second', 60002), fail('exit timeout (60 s) · third', 60003), fail('exit timeout (60 s) · fourth', 60004)], true, 2);
    assert.equal(broken.result.status, 'rolled-back'); // C2
    assert.equal(broken.moves, 1);
    assert.deepEqual(broken.state.rx?.[0]?.checks, [ // C3: persisted row, not a reconstructed answer
      { id: 'version', ok: false, detail: 'exit timeout (60 s) · first', elapsedMs: 60001 },
      { id: 'version', ok: false, detail: 'exit timeout (60 s) · second', elapsedMs: 60002 },
      { id: 'version', ok: false, detail: 'exit timeout (60 s) · third', elapsedMs: 60003 },
      { id: 'version', ok: false, detail: 'exit timeout (60 s) · fourth', elapsedMs: 60004 },
    ]);
    const exited = trial(join(ctx.universeRoot, 'exit'), [pass(), fail('exit 1 · broken', 31), fail('exit 1 · broken', 32)], true, 1);
    assert.equal(exited.result.status, 'rolled-back'); // E1
    ctx.recorder.event('install-watch', { slow: slow.result.status, broken: broken.result.status, exit: exited.result.status });
    return { ok: true };
  },
}];
