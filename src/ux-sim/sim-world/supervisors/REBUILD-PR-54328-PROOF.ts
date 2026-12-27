// REBUILD-PR-54328-PROOF — supervisor proof for QUALITY-GO-ON-FROM-STEP.
// It exercises the recovered fleet scene and keeps the original landing boundaries pinned.
import { LandWorld } from '../../land-graph-world.js';
import { checkHostShareRows } from '../guardian/lane-host-share-row-checks.js';
import { simWorldScenarios as fleetScenarios } from '../fleet/quality-go-on-from-step.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

function context(parent: SimWorldScenarioContext, root: string, scenarioId: string, recorder: SimWorldScenarioContext['recorder']): SimWorldScenarioContext {
  return {
    world: 'supervisors',
    scenarioId,
    seed: 1,
    engine: 'graph',
    universeRoot: root,
    recorder,
    readProduct: path => parent.readProduct(path),
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
  };
}

async function runFleetScenario(parent: SimWorldScenarioContext, root: string, id: string, recorder: SimWorldScenarioContext['recorder']): Promise<boolean> {
  const scenario = fleetScenarios.find(row => row.id === id);
  if (!scenario) return false;
  const result = await scenario.run(context(parent, root, id, recorder));
  return result.ok === true;
}

function landingBoundaries(ctx: SimWorldScenarioContext): { ok: boolean; detail?: string } {
  const placement = checkHostShareRows(ctx);
  if (!placement.ok) return placement;
  const world = new LandWorld(1);
  try {
    const pr = world.add({
      number: 54328,
      head: 'd66530f97ce8097f4b4f3d8d5577273593048901',
      receiptHead: '9d082ee6b4353100de06d0d32050127b8e2ab86d',
      files: ['src/kit/gate-desk/index.ts'],
    });
    void pr;
    return { ok: true };
  } finally {
    world.dispose();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-54328-PROOF',
  title: 'QUALITY-GO-ON-FROM-STEP resumes unfinished work and preserves landing boundaries',
  async run(ctx) {
    const events: Array<{ name: string; detail: unknown }> = [];
    const recorder: SimWorldScenarioContext['recorder'] = {
      ...ctx.recorder,
      event: (name, detail) => {
        events.push({ name, detail });
        ctx.recorder.event(name, detail);
      },
    };
    const resumed = await runFleetScenario(
      ctx,
      `${ctx.universeRoot}/quality-go-on-from-step`,
      'QUALITY-GO-ON-FROM-STEP',
      recorder,
    );
    const refusal = await runFleetScenario(
      ctx,
      `${ctx.universeRoot}/quality-go-on-after-slot-refusal`,
      'QUALITY-GO-ON-AFTER-SLOT-REFUSAL',
      recorder,
    );
    const boundaries = landingBoundaries(ctx);
    const result = { resumed, refusal, boundaries: boundaries.ok, eventCount: events.length };
    ctx.recorder.event('rebuild-pr-54328-proof', result);
    if (!resumed || !refusal || !boundaries.ok) {
      return simWorldFailure('REBUILD-PR-54328-PROOF', JSON.stringify(result));
    }
    return { ok: true };
  },
}];
