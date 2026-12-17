import { withStepEvents } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** SPOT-ONBOARD-CATCHUP-TIMEOUT 첫 조각 (12-17 01:06Z live: seven spots joined, then 55 min of silence — the onboard node was killed
 *  at its 30 min timeout and no row named the hung step). Every step now writes start ⊕ end (rc · ms · stderr tail) as it happens. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-ONBOARD-CATCHUP-PROGRESS',
  title: 'Each onboarding step writes a start and an end row; a hung step is the start without an end',
  async run(ctx) {
    const rows: Array<Record<string, unknown>> = [];
    let t = Date.parse('2026-12-17T01:07:00Z');
    const clock = () => t;
    const act = withStepEvents(async (step) => {
      if (step === 'catchup') { t += 9 * 60_000; return { status: 0, stdout: '', stderr: '' }; }
      if (step === 'auth') { t += 1_000; return { status: 1, stdout: '', stderr: 'gh auth: token refused' }; }
      if (step === 'smoke') { t += 30 * 60_000; return new Promise(() => {}); }   // never returns: the node is killed here
      throw new Error('ssh ETIMEDOUT');
    }, row => rows.push(row), clock);
    await act('catchup', 'spot-sim-1', 'spot-workers');
    await act('auth', 'spot-sim-1', 'spot-workers');
    void act('smoke', 'spot-sim-1', 'spot-workers');
    let threw = false; try { await act('detect', 'spot-sim-2', 'spot-workers'); } catch { threw = true; }
    // r1: a broken event sink never stops the step · a token in stderr is redacted
    const broken = withStepEvents(async () => ({ status: 1, stdout: '', stderr: 'auth failed token=ghp_abcdefghijklmnopqrstuvwxyz0123456789' }), () => { throw new Error('disk full'); }, clock);
    const brokenRc = (await broken('auth', 'spot-sim-3', 'spot-workers')).status;
    const redactRows: Array<Record<string, unknown>> = [];
    await withStepEvents(async () => ({ status: 1, stdout: '', stderr: 'auth failed token=ghp_abcdefghijklmnopqrstuvwxyz0123456789' }), row => redactRows.push(row), clock)('auth', 'spot-sim-4', 'spot-workers');
    const redacted = !String(redactRows.find(r => r.phase === 'end')?.err).includes('ghp_abcdefghijklmnopqrstuvwxyz');
    const ends = rows.filter(r => r.phase === 'end');
    const starts = rows.filter(r => r.phase === 'start');
    const hung = starts.filter(s => !ends.some(e => e.host === s.host && e.step === s.step)).map(s => `${s.host}:${s.step}`);
    const observed = {
      catchupMs: ends.find(e => e.step === 'catchup')?.ms,
      authErr: ends.find(e => e.step === 'auth')?.err,
      hung,
      threwAndEnded: threw && ends.some(e => e.step === 'detect' && e.rc === null && String(e.err).includes('ETIMEDOUT')),
      wallClock: rows.every(r => typeof r.at === 'string'),
      brokenSinkKeepsStep: brokenRc === 1,
      redacted,
    };
    ctx.recorder.event('onboard-steps', observed);
    const expected = { catchupMs: 9 * 60_000, authErr: 'gh auth: token refused', hung: ['spot-sim-1:smoke'], threwAndEnded: true, wallClock: true, brokenSinkKeepsStep: true, redacted: true };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
