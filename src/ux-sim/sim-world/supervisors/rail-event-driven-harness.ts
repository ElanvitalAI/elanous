import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainCheck, scene } from './rail-landing-scene-fixture.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { SimWorldScenario } from '../types.js';

const ACTOR = 'graph:rail-on-landing/GUARDIAN';

export interface RailEventDrivenProof {
  readonly green: {
    readonly runId: string;
    readonly installedSha: string;
    readonly atMinute: number;
    readonly actor: string;
  };
  readonly red: {
    readonly verdict: 'red';
    readonly calls: number;
    readonly railEvents: number;
  };
}

function jsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
}

/**
 * Drives the production trigger registry, landing graph, and rail graph.  The
 * only synthetic input is a commit landing in the temporary git repository;
 * installation is routed through the real rail CLI by rail-landing-scene-fixture.
 */
export async function runRailEventDrivenInstallProof(universeRoot: string): Promise<RailEventDrivenProof> {
  mkdirSync(universeRoot, { recursive: true });
  const green = scene(0, true, universeRoot);
  await setOpsValue({ key: 'rail-on-landing.yaml#spacing_min', value: 25, by: 'GUARDIAN', why: 'event-driven install proof' }, { stateRoot: green.dir });
  green.land(0);
  if (await green.tick(24) !== 0) throw new Error('rail installed before the 25 minute debounce');
  if (await green.tick(25) !== 1) throw new Error('the live landing did not dispatch the rail at 25 minutes');

  const fire = green.fires().find(row => row.status === 'done');
  const call = green.calls[0];
  if (!fire?.runId || !call || call.actor !== ACTOR) throw new Error('live rail run evidence is incomplete');
  if (green.calls.length !== 1 || green.results[0] !== 0) throw new Error('live rail did not install exactly once');

  const red = scene(0, false, universeRoot);
  red.land(0);
  mainCheck(red.dir, 'red', red.main());
  if (await red.tick(25) !== 0 || red.calls.length !== 0) throw new Error('a red landing was installed');
  const redEvents = jsonl(join(red.dir, 'loops', 'trigger-events.jsonl')).filter(row => row.topic === 'rail.now');
  if (redEvents.length !== 0) throw new Error('red repair emitted a rail.now event');

  return {
    green: { runId: fire.runId, installedSha: call.sha, atMinute: 25, actor: call.actor },
    red: { verdict: 'red', calls: red.calls.length, railEvents: redEvents.length },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-EVENT-DRIVEN-INSTALL',
  title: 'one operational landing installs the live rail within 25 minutes; a red repair stays red',
  async run(ctx) {
    const proof = await runRailEventDrivenInstallProof(ctx.universeRoot);
    ctx.recorder.event('rail-event-driven-install', {
      liveRunId: proof.green.runId,
      installedSha: proof.green.installedSha,
      actor: proof.green.actor,
      debounceMinutes: proof.green.atMinute,
      repairOff: proof.red.verdict,
      shadowMode: false,
    });
    return { ok: true };
  },
}];
