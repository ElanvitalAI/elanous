import type { Gen3dEngine, Gen3dAvailability } from './contract.js';
import { meshyAvailability, meshyEngine } from './meshy.js';
import { runpodAvailability, runpodEngine } from './runpod.js';
import { resolveGpuSource } from '../compute-grant/client.js';

// provider-pick seam
export const resolve = (_job: 'gen3d', ctx: Parameters<typeof resolveGpuSource>[1]) => resolveGpuSource('image-to-3d', ctx);

export async function pickEngine<Context>(
  order: readonly string[], engines: readonly Gen3dEngine<Context>[], ctx: Context, selected?: string,
): Promise<{ engine: Gen3dEngine<Context> | null; availability: Gen3dAvailability }> {
  let unavailable: Gen3dAvailability | undefined;
  let seat: { engine: Gen3dEngine<Context>; availability: Gen3dAvailability } | undefined;
  for (const id of selected === undefined ? order : [selected]) {
    if (!order.includes(id)) continue;
    const engine = engines.find(candidate => candidate.id === id);
    if (!engine) continue;
    const availability = await engine.availability(ctx);
    if (availability.ok) {
      if (selected !== undefined || availability.source === 'own-key') return { engine, availability };
      seat ??= { engine, availability };
      continue;
    }
    unavailable ??= availability;
  }
  return seat ?? { engine: null, availability: unavailable ?? { ok: false, need: 'setup', line: 'status.gen3dConnect' } };
}

export { meshyEngine };

export type EngineOptions = Parameters<typeof runpodEngine>[0] & Parameters<typeof meshyEngine>[0];

const registry = {
  runpod: { create: runpodEngine, availability: runpodAvailability },
  meshy: { create: meshyEngine, availability: meshyAvailability },
};

export function registeredEngines(opts: EngineOptions): Gen3dEngine<EngineOptions>[] {
  return Object.values(registry).map(entry => entry.create(opts));
}

export type EngineAvailability = Partial<Record<string, Gen3dAvailability>>;

export async function engineAvailability(ctx: Omit<EngineOptions, 'outPath'>): Promise<EngineAvailability> {
  return Object.fromEntries(await Promise.all(Object.entries(registry).map(async ([id, entry]) =>
    [id, await entry.availability(ctx)] as const)));
}
