// WEAVE-PLAY policy — graphs/policies/weave-play.yaml is the only source of Play numbers (sim boundary · edge scenarios).
// A missing or malformed file is a loud error: a Play never runs on guessed numbers.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { EdgeAxis } from '../../nexus/api/weave-play-wire.js';

export const WEAVE_PLAY_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/weave-play.yaml');
const AXES: readonly EdgeAxis[] = ['node-fail', 'node-timeout', 'flaky-boundary', 'empty-trigger', 'clock-skew'];

export interface WeavePlayPolicy {
  /** Informational declaration only; this does not authorize a live firing. */
  readonly liveFirstFiringWindow: { readonly start: string; readonly end: string } | null;
  readonly universes: readonly string[];
  readonly sim: {
    readonly defaultSet: string;
    readonly defaultSeed: number;
    readonly defaultClock: string;
    readonly stepMs: number;
    readonly nodeTimeoutMs: number;
    readonly outsideSendContracts: readonly string[];
    readonly boundaryContracts: readonly string[];
    readonly outputBodyMax: number;
    readonly graphCacheMax: number;
    /** Web preview frames (phone · tablet · desktop). Ids and pixels come only from weave-play.yaml. */
    readonly webSizes: readonly { readonly id: string; readonly widthPx: number; readonly heightPx: number }[];
  };
  readonly edges: {
    readonly defaultCount: number;
    readonly maxCount: number;
    /** Rows one screen-ledger badge plays (clamped to maxCount) — independent of how many axes are listed. */
    readonly ledgerCount: number;
    readonly axes: readonly EdgeAxis[];
    readonly flakyFailFirst: number;
    readonly clockSkewMs: number;
    readonly timeoutOvershootMs: number;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function int(obj: Record<string, unknown>, key: string, path: string, min: number): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) throw new Error(`weave-play.yaml: ${path}.${key} must be an integer ≥ ${min}`);
  return v;
}
function str(obj: Record<string, unknown>, key: string, path: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`weave-play.yaml: ${path}.${key} must be a non-empty string`);
  return v;
}
function strs(obj: Record<string, unknown>, key: string, path: string): string[] {
  const v = obj[key];
  if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`weave-play.yaml: ${path}.${key} must be a non-empty string list`);
  return v as string[];
}

function liveFirstFiringWindow(raw: Record<string, unknown>): WeavePlayPolicy['liveFirstFiringWindow'] {
  if (raw.live === undefined) return null;
  if (!isRecord(raw.live)) throw new Error('weave-play.yaml: live must be a map');
  const window = raw.live.first_firing_window;
  if (!isRecord(window)) throw new Error('weave-play.yaml: live.first_firing_window must be a map');
  const start = str(window, 'start', 'live.first_firing_window');
  const end = str(window, 'end', 'live.first_firing_window');
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const valid = (value: string) => iso.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  if (!valid(start) || !valid(end) || Date.parse(start) >= Date.parse(end)) {
    throw new Error('weave-play.yaml: live.first_firing_window requires ordered UTC ISO timestamps');
  }
  return { start, end };
}

export function parseWeavePlayPolicy(raw: unknown): WeavePlayPolicy {
  if (!isRecord(raw) || raw.version !== 1) throw new Error('weave-play.yaml: version 1 is required');
  if (!isRecord(raw.sim) || !isRecord(raw.edges)) throw new Error('weave-play.yaml: sim and edges are required');
  const sim = raw.sim;
  const edges = raw.edges;
  const defaultClock = str(sim, 'default_clock', 'sim');
  if (!Number.isFinite(Date.parse(defaultClock))) throw new Error('weave-play.yaml: sim.default_clock must be an ISO time');
  const axes = strs(edges, 'axes', 'edges');
  const unknown = axes.filter(a => !(AXES as readonly string[]).includes(a));
  if (unknown.length) throw new Error(`weave-play.yaml: edges.axes has unknown axis ${unknown.join(', ')}`);
  const defaultCount = int(edges, 'default_count', 'edges', 1);
  const maxCount = int(edges, 'max_count', 'edges', 1);
  if (defaultCount > maxCount) throw new Error('weave-play.yaml: edges.default_count must be ≤ edges.max_count');
  return {
    liveFirstFiringWindow: liveFirstFiringWindow(raw),
    universes: strs(raw, 'universes', ''),
    sim: {
      defaultSet: str(sim, 'default_set', 'sim'),
      defaultSeed: int(sim, 'default_seed', 'sim', 0),
      defaultClock,
      stepMs: int(sim, 'step_ms', 'sim', 1),
      nodeTimeoutMs: int(sim, 'node_timeout_ms', 'sim', 1),
      outsideSendContracts: strs(sim, 'outside_send_contracts', 'sim'),
      boundaryContracts: strs(sim, 'boundary_contracts', 'sim'),
      outputBodyMax: int(sim, 'output_body_max', 'sim', 1),
      graphCacheMax: int(sim, 'graph_cache_max', 'sim', 1),
      webSizes: webSizes(sim),
    },
    edges: {
      defaultCount, maxCount, axes: axes as EdgeAxis[],
      ledgerCount: Math.min(maxCount, int(edges, 'ledger_count', 'edges', 1)),
      flakyFailFirst: int(edges, 'flaky_fail_first', 'edges', 1),
      clockSkewMs: int(edges, 'clock_skew_ms', 'edges', 1),
      timeoutOvershootMs: int(edges, 'timeout_overshoot_ms', 'edges', 1),
    },
  };
}


function webSizes(sim: Record<string, unknown>): { id: string; widthPx: number; heightPx: number }[] {
  const raw = sim.web_sizes;
  if (!Array.isArray(raw) || raw.length < 3) throw new Error('weave-play.yaml: sim.web_sizes must list phone, tablet and desktop');
  const seen = new Set<string>();
  return raw.map((row, i) => {
    if (!isRecord(row)) throw new Error(`weave-play.yaml: sim.web_sizes[${i}] must be a map`);
    const id = str(row, 'id', `sim.web_sizes[${i}]`);
    if (seen.has(id)) throw new Error(`weave-play.yaml: sim.web_sizes id ${id} is repeated`);
    seen.add(id);
    return { id, widthPx: int(row, 'width_px', `sim.web_sizes[${i}]`, 1), heightPx: int(row, 'height_px', `sim.web_sizes[${i}]`, 1) };
  });
}

let cached: { readonly text: string; readonly policy: WeavePlayPolicy } | undefined;
export function loadWeavePlayPolicy(path = WEAVE_PLAY_POLICY_FILE): WeavePlayPolicy {
  // Re-read before using the cache: a live declaration may change or become unreadable.
  const text = readFileSync(path, 'utf8');
  if (path === WEAVE_PLAY_POLICY_FILE && cached?.text === text) return cached.policy;
  const policy = parseWeavePlayPolicy(parseYaml(text));
  if (path === WEAVE_PLAY_POLICY_FILE) cached = { text, policy };
  return policy;
}
