// SimKit policy — graphs/policies/simkit.yaml (numbers) ⊕ judging.yaml sim_evidence (seeds · engines the judge accepts).
// A broken or missing simkit.yaml is a loud error (Rule 14: absent ≠ default) — the kit never runs on guessed numbers.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseGraphDecisionNodeSpec, type GraphDecisionNodeSpec } from '../../graph-runner/decision-node.js';
import { loadSimEvidencePolicy, type SimEvidencePolicy } from '../../kit/requirement-judge/sim-evidence.js';

export const SIMKIT_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/simkit.yaml');

export interface SimKitIsolationPolicy {
  readonly portBase: number;
  readonly portBlock: number;
  readonly portSlots: number;
  readonly probeHost: string;
  readonly lockDir: string;
  readonly staleLockMs: number;
  readonly stateDir: string;
}
export interface SimKitSiteFixturePolicy {
  readonly maxBytes: number;
  readonly schemes: readonly string[];
}
export interface SimKitPolicy {
  readonly isolation: SimKitIsolationPolicy;
  readonly siteFixture: SimKitSiteFixturePolicy;
  readonly run: { readonly wallBudgetMs: number; readonly sceneKillMs: number; readonly parallel: number; readonly defaultSeeds: number; readonly engines: readonly string[] };
  readonly ab: { readonly tieBand: number; readonly maxCostRatio: number; readonly decision: GraphDecisionNodeSpec;
    readonly worktreeDir: string; readonly sideTimeoutMs: number };
  readonly newScene: { readonly redReason: string };
  readonly judge: Pick<SimEvidencePolicy, 'runIdBinding' | 'minSeeds' | 'engines' | 'passVerdicts'>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function int(obj: Record<string, unknown>, key: string, path: string, min: number): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new Error(`${path}.${key} must be an integer ≥ ${min}`);
  return v;
}
function num(obj: Record<string, unknown>, key: string, path: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${path}.${key} must be a positive number`);
  return v;
}
function str(obj: Record<string, unknown>, key: string, path: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${path}.${key} must be a non-empty string`);
  return v.trim();
}
function section(root: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = root[key];
  if (!isRecord(v)) throw new Error(`simkit policy: missing section ${key}`);
  return v;
}

/** Parse the SimKit policy text. Throws with the offending path on any malformed field. */
export function parseSimKitPolicy(text: string, judge: SimEvidencePolicy = loadSimEvidencePolicy()): SimKitPolicy {
  const root: unknown = parseYaml(text);
  if (!isRecord(root) || root.version !== 1) throw new Error('simkit policy: version must be 1');
  const iso = section(root, 'isolation');
  const fixture = section(root, 'site_fixture');
  const schemes = fixture.schemes;
  if (!Array.isArray(schemes) || schemes.length === 0 || schemes.some((s) => typeof s !== 'string' || !/^[a-z][a-z0-9+.-]*$/.test(s)))
    throw new Error('simkit policy: site_fixture.schemes must be a non-empty list of scheme names');
  if (schemes.some((scheme: string) => scheme !== 'data' && scheme !== 'file'))
    throw new Error('simkit policy: site_fixture.schemes only supports data and file');
  const maxBytes = int(fixture, 'max_bytes', 'site_fixture', 1);
  const siteFixture: SimKitSiteFixturePolicy = { maxBytes, schemes };
  const run = section(root, 'run');
  const ab = section(root, 'ab');
  const scaffold = section(root, 'new');
  const isolation: SimKitIsolationPolicy = {
    portBase: int(iso, 'port_base', 'isolation', 1024),
    portBlock: int(iso, 'port_block', 'isolation', 1),
    portSlots: int(iso, 'port_slots', 'isolation', 1),
    probeHost: str(iso, 'probe_host', 'isolation'),
    lockDir: str(iso, 'lock_dir', 'isolation'),
    staleLockMs: int(iso, 'stale_lock_ms', 'isolation', 1),
    stateDir: str(iso, 'state_dir', 'isolation'),
  };
  if (isolation.portBase + isolation.portBlock * isolation.portSlots > 65536)
    throw new Error('simkit policy: isolation port range runs past 65535');
  if (int(fixture, 'size_limit', 'site_fixture', 1) !== maxBytes)
    throw new Error('simkit policy: site_fixture.size_limit must match max_bytes');
  const allowedSchemes = fixture.allowed_schemes;
  if (!Array.isArray(allowedSchemes) || allowedSchemes.length !== schemes.length ||
      allowedSchemes.some((scheme, i) => scheme !== schemes[i]))
    throw new Error('simkit policy: site_fixture.allowed_schemes must match schemes');
  const errors: { path: string; message: string }[] = [];
  const decision = parseGraphDecisionNodeSpec(ab.decision, 'ab.decision', errors);
  if (!decision || errors.length > 0 || decision.mode !== 'rule')
    throw new Error(`simkit policy: ab.decision must be a rule decision node (${errors.map((e) => `${e.path}: ${e.message}`).join('; ') || 'mode is not rule'})`);
  const tieBand = num(ab, 'tie_band', 'ab');
  if (tieBand >= 1) throw new Error('simkit policy: ab.tie_band must be below 1');
  return {
    isolation,
    siteFixture,
    run: { wallBudgetMs: int(run, 'wall_budget_ms', 'run', 1), sceneKillMs: int(run, 'scene_kill_ms', 'run', 1), parallel: int(run, 'parallel', 'run', 1), defaultSeeds: judge.minSeeds, engines: judge.engines },
    ab: { tieBand, maxCostRatio: num(ab, 'max_cost_ratio', 'ab'), decision, worktreeDir: str(ab, 'worktree_dir', 'ab'),
      sideTimeoutMs: int(ab, 'side_timeout_ms', 'ab', 1) },
    newScene: { redReason: str(scaffold, 'red_reason', 'new') },
    judge: { runIdBinding: judge.runIdBinding, minSeeds: judge.minSeeds, engines: judge.engines, passVerdicts: judge.passVerdicts },
  };
}

export function loadSimKitPolicy(file: string = SIMKIT_POLICY_FILE): SimKitPolicy {
  return parseSimKitPolicy(readFileSync(file, 'utf8'));
}
