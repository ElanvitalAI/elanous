// Shared synthetic proof: each boundary runs the real DSP/conductor scene in its own universe.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as fleetScenes } from './dsp-line.js';
import type { SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const boundaries = [
  'DSP-LINE-ORDINARY', 'DSP-LINE-STALE-FRONT-EXPIRES', 'DSP-LINE-LATE-OR-GONE',
  'DSP-LINE-NAMES-CHECKED', 'DSP-LINE-TWO-TICKS', 'DSP-LINE-LIMITS',
  'DSP-LINE-HOLDS-STAND', 'DSP-LINE-ASKS-FOR-SERVERS', 'DSP-LINE-RELAY-FIRST',
  'DSP-LINE-OLD-AND-NEW', 'DSP-LINE-SKIPS-THE-UNCURABLE',
] as const;

export async function proveFleetPlacesByDspLine(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const id of boundaries) {
    const scenario = fleetScenes.find(s => s.id === id);
    if (!scenario) return { ok: false, reason: 'fleet boundary missing', diff: id };
    const universeRoot = join(ctx.universeRoot, id);
    mkdirSync(universeRoot, { recursive: true });
    const result = await scenario.run({ ...ctx, scenarioId: id, universeRoot });
    if (!result.ok) return { ok: false, reason: `fleet boundary ${id} failed`, diff: result.diff };
    ctx.recorder.event('fleet-line-proof.boundary', { id, ok: true });
  }
  return { ok: true };
}
