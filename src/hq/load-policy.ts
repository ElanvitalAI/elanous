import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface HqLoadPolicy {
  readonly essential: readonly string[];
  readonly anywhere: readonly string[];
  readonly processes: ReadonlyMap<string, RegExp>;
  readonly maxPerCpu: number;
  readonly windowMs: number;
  readonly maxGapMs: number;
}

function names(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.some(name => typeof name !== 'string' || !name.trim())) {
    throw new Error('HQ load policy requires nonempty workload lists');
  }
  return value;
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('Invalid HQ load threshold');
  return value;
}

export function parseHqLoadPolicy(text: string): HqLoadPolicy {
  const load = parse(text)?.load;
  const essential = names(load?.essential);
  const anywhere = names(load?.anywhere);
  if (new Set([...essential, ...anywhere]).size !== essential.length + anywhere.length) {
    throw new Error('HQ workloads must have one placement class');
  }
  const processes = new Map(anywhere.map(workload => {
    const pattern = load.process_patterns?.[workload];
    if (typeof pattern !== 'string' || !pattern.trim()) throw new Error(`Missing process signature for ${workload}`);
    return [workload, new RegExp(pattern, 'u')] as const;
  }));
  return {
    essential, anywhere, processes, maxPerCpu: positive(load.max_per_cpu),
    windowMs: positive(load.window_minutes) * 60_000, maxGapMs: positive(load.max_sample_gap_minutes) * 60_000,
  };
}

let shipped: HqLoadPolicy | null | undefined;
export function liveHqLoadPolicy(): HqLoadPolicy | null {
  if (shipped === undefined) {
    try {
      shipped = parseHqLoadPolicy(readFileSync(new URL('../../graphs/policies/hq-load.yaml', import.meta.url), 'utf8'));
    } catch {
      shipped = null;
    }
  }
  return shipped;
}
