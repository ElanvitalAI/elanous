// Replays the 50-receipt stale-mirror fixture through the real tick, with fake receipt hosts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { hotPathFixture } from '../supervisors/GOAL-LAND-DECIDE-HOT-PATH-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-HOT-PATH',
  title: 'Landing decide stays within budget with timed stages',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'parity');
    const fixture = hotPathFixture(root);
    const cold = await tickLand(fixture.deps());
    const coldCalls = fixture.asked();
    const warm = await tickLand(fixture.deps());
    const warmCalls = fixture.asked() - coldCalls;
    const last = JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')) as {
      phases?: { decideMs?: number }; decideSteps?: { phases?: Record<string, number>; deps?: Record<string, { n: number; ms: number }>; top?: string };
    };
    const codes = (ds: typeof cold.decisions) => [...ds].sort((a, b) => a.pr - b.pr).map(d =>
      d.action === 'land' ? 'L' : d.cls === 'focused-unreadable' ? 'U' : d.cls === 'baseline-failing-focused' ? 'F' : '?').join('');
    // Recorded cold-path verdicts, including failed tests and missing host raws, not generated from the run.
    const expected = 'LLLFLLLLLLFLLLLLLFLLUUUUUUUUUUUUUUULLLFLLLLLLFLLLL';
    const errors: string[] = [];
    if (codes(cold.decisions) !== expected || codes(warm.decisions) !== expected) errors.push('50-PR recorded decision parity failed');
    if (coldCalls !== 50 || warmCalls !== 0) errors.push(`host reads: cold ${coldCalls}, warm ${warmCalls}`);
    if (!(typeof last.phases?.decideMs === 'number' && last.phases.decideMs < 180_000)) errors.push('decide exceeded 180 seconds or was not recorded');
    const steps = last.decideSteps;
    if (typeof steps?.phases?.order !== 'number' || typeof steps.phases.loop !== 'number' ||
        steps.deps?.focused?.n !== 50 || typeof steps.deps.focused.ms !== 'number' || !steps.top) errors.push('stage timings missing');

    const cached = hotPathFixture(join(ctx.universeRoot, 'cache'));
    const incremental: IncrementalDecideDeps = {
      mainSha: () => 'main-fixture', mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `${n}:${h}`, holdFingerprint: () => 'hold:0',
    };
    await tickLand(cached.deps({ incremental }));
    const moved = cached.prs[7]!;
    moved.head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const after = await tickLand(cached.deps({ incremental }));
    const decision = after.decisions.find(d => d.pr === 71007);
    if (after.incremental?.reasons?.['head-changed'] !== 1 || after.incremental?.reused !== 34 ||
        decision?.head !== 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' || decision.action === 'land') errors.push('changed head reused a cached verdict');
    ctx.recorder.event('simkit.metric', { coldCalls, warmCalls, decideMs: last.phases?.decideMs, steps, reused: after.incremental?.reused });
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];
