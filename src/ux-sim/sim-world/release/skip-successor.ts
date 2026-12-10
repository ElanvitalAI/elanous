import { writeFileSync } from 'node:fs';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { createRun, markDone, skipStep, stepsFor, tickRelease, type ExecDeps, type PlanOptions } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const id = 'RELEASE-GRAPH-SKIP-RUNS-SUCCESSOR-EARLY';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Skipping the restart still waits for publish and rail on the active HQ',
  async run({ universeRoot, recorder }) {
    const version = '0.4.7';
    const now = new Date('2026-12-07T12:00:00Z');
    const hq = 'fixture-hq';
    const facts = resolveFacts({ actors: null, policy: null, hqHost: hq, tagSchema: null });
    const planOptions: PlanOptions = { pregateHosts: ['fixture-gate'], railHqHost: facts.activeHqHost, railHosts: 'fixture-peer' };
    const clock = { rehearsalAt: '2026-12-07T08:00:00Z', cutAt: '2026-12-07T10:00:00Z', publishAt: now.toISOString() };
    const state = createRun(universeRoot, { version, clock, quick: true, profile: 'quick-surgery' }, now, planOptions);
    const steps = stepsFor(state, planOptions);
    for (const step of steps) {
      if (!['publish', 'rail', 'els-restart', 'update-all'].includes(step.id)) {
        markDone(universeRoot, version, step.id, 'fixture', 'Synthetic receipt', now, planOptions);
      }
    }
    skipStep(universeRoot, version, 'els-restart', 'fixture', 'Restart already handled', now, planOptions);
    recorder.event('release.skipped', { step: 'els-restart' });
    const started: string[] = [];
    let railReceipt: string | undefined;
    const deps: ExecDeps = {
      stateRoot: universeRoot, now: () => now, mode: () => 'live', planOptions,
      probes: {} as ExecDeps['probes'], detect: async () => null, post: () => 'fixture',
      alive: () => true,
      start(step, cmd, _log, rc) {
        started.push(step.id);
        recorder.event('release.started', { step: step.id, host: step.host, cmd });
        if (step.id === 'rail') railReceipt = rc;
        return started.length;
      },
    };
    const checkStarts = (expected: string[]) => expected.join(',') === started.join(',');
    await tickRelease(version, deps);
    if (!checkStarts(['publish'])) return { ok: false, diff: `Before publication only publish may start, observed ${started.join(', ')}` };

    markDone(universeRoot, version, 'publish', 'fixture', 'Synthetic publish receipt', now, planOptions);
    recorder.event('release.receipt', { step: 'publish' });
    await tickRelease(version, deps);
    if (!checkStarts(['publish', 'rail']) || !railReceipt) return { ok: false, diff: `Before rail completes expected publish and rail, observed ${started.join(', ')}` };
    const rail = steps.find(step => step.id === 'rail');
    if (rail?.host !== hq || !rail.cmd?.includes("RAIL_HOSTS='fixture-hq fixture-peer'")) {
      return { ok: false, diff: `Rail must target the active HQ and configured peer, observed ${rail?.host}: ${rail?.cmd}` };
    }

    writeFileSync(railReceipt, '0\n');
    recorder.event('release.receipt', { step: 'rail', exit: 0 });
    const result = await tickRelease(version, deps);
    if (result.hardStop || !checkStarts(['publish', 'rail', 'update-all'])) {
      return { ok: false, diff: `After rail completes expected update-all to start once, observed ${started.join(', ')}` };
    }
    return { ok: true };
  },
}];
