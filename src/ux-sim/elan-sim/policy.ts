// ELAN-SIM-M0 — the one reader of graphs/policies/elan-sim.yaml (정본 내부 문서 `ELAN-SIM`). A broken or missing file is a
// loud error (absent ≠ default): the runner and the detectors never run on guessed numbers.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const ELAN_SIM_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/elan-sim.yaml');
export const REPO_ROOT = resolve(import.meta.dir, '../../..');

export interface ElanSimDetectorPolicy {
  readonly pingpong: { readonly minRoundTrips: number; readonly verbs: readonly string[] };
  readonly silence: { readonly windowTicks: number };
  readonly runaway: { readonly maxActionsPerTick: number };
  readonly deadlock: { readonly waitVerb: string; readonly releaseVerbs: readonly string[] };
}
export interface ElanSimPolicy {
  readonly scenesRoot: string;
  readonly federationId: string;
  readonly tickMinDefault: number;
  readonly maxTicks: number;
  readonly detectors: ElanSimDetectorPolicy;
  /** ELAN-SIM-POLICY-CHANGE-GATE watch: a policy or trigger file → the scene directory ids (loop agent · world) pregate runs for it ·
   *  beside the card match (agent name = policy basename · a card that names the path). */
  readonly gateWatch: Readonly<Record<string, readonly string[]>>;
}

const posInt = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error(`elan-sim policy: ${at} must be a positive integer`);
  return v;
};
const word = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(v)) throw new Error(`elan-sim policy: ${at} must be a lower-case word`);
  return v;
};
const words = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || !v.length) throw new Error(`elan-sim policy: ${at} must be a non-empty list`);
  return v.map((x, i) => word(x, `${at}[${i}]`));
};

/** Parse the policy text. Pure · throws on anything off. */
export function parseElanSimPolicy(text: string): ElanSimPolicy {
  const d = parseYaml(text) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('elan-sim policy: schema 1 required');
  const root = d.scenes?.root;
  if (typeof root !== 'string' || !/^[A-Za-z0-9_./-]+$/u.test(root) || root.includes('..') || root.startsWith('/')) throw new Error('elan-sim policy: scenes.root must be a repo-relative path');
  const det = d.detectors ?? {};
  return {
    scenesRoot: root,
    federationId: word(d.scenes?.federation_id, 'scenes.federation_id'),
    tickMinDefault: posInt(d.run?.tick_min_default, 'run.tick_min_default'),
    maxTicks: posInt(d.run?.max_ticks, 'run.max_ticks'),
    detectors: {
      pingpong: { minRoundTrips: posInt(det.pingpong?.min_round_trips, 'detectors.pingpong.min_round_trips'), verbs: words(det.pingpong?.verbs, 'detectors.pingpong.verbs') },
      silence: { windowTicks: posInt(det.silence?.window_ticks, 'detectors.silence.window_ticks') },
      runaway: { maxActionsPerTick: posInt(det.runaway?.max_actions_per_tick, 'detectors.runaway.max_actions_per_tick') },
      deadlock: { waitVerb: word(det.deadlock?.wait_verb, 'detectors.deadlock.wait_verb'), releaseVerbs: words(det.deadlock?.release_verbs, 'detectors.deadlock.release_verbs') },
    },
    gateWatch: parseWatch(d.gate?.watch),
  };
}

function parseWatch(v: unknown): Record<string, string[]> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('elan-sim policy: gate.watch must be a mapping (policy path → scene dir ids)');
  const out: Record<string, string[]> = {};
  for (const [path, ids] of Object.entries(v)) {
    if (!/^graphs\/(?:policies|triggers)\/[\w./-]+\.ya?ml$/u.test(path) || path.includes('..')) {
      throw new Error(`elan-sim policy: gate.watch key ${path} must be a YAML path under graphs/policies/ or graphs/triggers/`);
    }
    out[path] = words(ids, `gate.watch.${path}`);
  }
  return out;
}

export const loadElanSimPolicy = (path = ELAN_SIM_POLICY_FILE): ElanSimPolicy => parseElanSimPolicy(readFileSync(path, 'utf8'));
