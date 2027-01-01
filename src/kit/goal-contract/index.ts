import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { SIM_WORLD_IDS, type SimWorldPackId } from '../../ux-sim/sim-world/types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../../ux-sim/sim-world/world-registry.js';

export interface GoalProof {
  kind: 'sim' | 'synthetic' | 'test' | 'device';
  ref: string;
  command?: string;
  status: 'exists' | 'new';
  /** The original scene name, retained when the door or judge resolves it, when `ref` is read as the scene that shipped. */
  planned?: string;
}
export interface GoalContract {
  contract: 'goal-contract@1';
  red_test?: string;
  /** The recorded red that this cell ends (a failure record, a main check). Only with it may a row ask that the scene was red without the change. */
  repairs_red?: string;
  /** Stable goal id (cell · goal doc · mission) — the goal life ledger key; core/edge ids are unique within it. */
  goal?: string;
  /** Explicit operator reason for intentionally using a branch registered on another host. */
  duplicateOverrideReason?: string;
  core: { id: string; claim: string; security4: 'none' | 'secret' | 'authz' | 'exec-approval' | 'data-loss' | 'unknown'; proof: GoalProof }[];
  edges: { id: string; case: string; expect: 'fixed' | 'pinned'; proof: GoalProof; from_catalogue?: string }[];
  sim?: { device: SimWorldPackId; status: GoalProof['status'] };
  universe?: { id: string; universe: 'test' | 'ops-synthetic'; event: string; proof: GoalProof }[];
  edges_none_reason?: string;
  /** The promise of this cell is one recorded fault, and the record names no boundary: no edge row is owed. Written by `amendRows`, and for a failing test by `mainRedGoalContract`. */
  fault_without_edge?: string;
  /** What synthetic proof cannot stand for: a real run or device. `none` = declared absent · no field = not declared (never inferred). */
  live_proof?: 'none' | { kind: string; what: string }[];
  /** Tools beyond the usual ones that a helper needs for this goal; only those in `when_named` (capsule-isolation.yaml) are given. */
  tools?: string[];
  proof_budget?: { scenes_max?: number; seeds?: number };
}
export type ContractResult = { value: GoalContract; legacy?: true; incomplete?: ContractBlock[] } | { error: string; missing?: true };
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const oneOf = (v: unknown, choices: readonly string[]) => typeof v === 'string' && choices.includes(v);
const proof = (v: unknown) => record(v) && oneOf(v.kind, ['sim', 'synthetic', 'test', 'device']) && text(v.ref) && (v.command === undefined || text(v.command)) && oneOf(v.status, ['exists', 'new']);

export type ContractBlock = 'sim' | 'edges' | 'universe';

/** The customer package leaves the folder of the scenes out, so a goal there is proven by a test file or a command. It is asked for no device; one that
 *  names a scene all the same is refused for the missing scene. Everywhere else (a checkout, a server of ours) the scenes are there and are asked for. */
export const scenesInstalled = (): boolean => existsSync(DEFAULT_SIM_WORLD_PACK_ROOT);

export function missingContractBlocks(contract: GoalContract, scenes: boolean = scenesInstalled()): ContractBlock[] {
  const missing: ContractBlock[] = [];
  if (!contract.sim && scenes) missing.push('sim');
  if (!contract.fault_without_edge && (!contract.edges.length || contract.edges_none_reason)) missing.push('edges');
  if (!contract.universe?.length) missing.push('universe');
  return missing;
}

export function parseGoalContract(raw: unknown, scenes: boolean = scenesInstalled()): ContractResult {
  if (typeof raw === 'string') {
    try { raw = parse(raw); }
    catch { return { error: 'Invalid contract YAML' }; }
  }
  if (!record(raw) || raw.contract !== 'goal-contract@1') return { error: 'Expected contract: goal-contract@1' };
  if (raw.red_test !== undefined && !text(raw.red_test)) return { error: 'red_test must be non-empty text' };
  if (raw.repairs_red !== undefined && !text(raw.repairs_red)) return { error: 'repairs_red must name a recorded red' };
  if (raw.tools !== undefined && !(Array.isArray(raw.tools) && raw.tools.every(text))) return { error: 'tools must be a list of tool names' };
  if (raw.goal !== undefined && !text(raw.goal)) return { error: 'goal must be a non-empty goal id' };
  if (!Array.isArray(raw.core) || raw.core.length === 0) return { error: 'Add at least one core row' };
  for (const row of raw.core) {
    if (!record(row) || !text(row.id) || !text(row.claim)) return { error: 'Every core row needs an id and claim' };
    // `unknown` (GOAL-CONTRACT-AT-REGISTRATION) = explicitly not declared — a drafted contract · scored post-land, never inferred
    if (!oneOf(row.security4, ['none', 'secret', 'authz', 'exec-approval', 'data-loss', 'unknown'])) return { error: `Core ${row.id} needs explicit security4` };
    if (!proof(row.proof)) return { error: `Core ${row.id} needs proof with kind, ref and status` };
  }
  const edges = raw.edges === undefined ? [] : raw.edges;
  if (raw.edges_none_reason !== undefined && !text(raw.edges_none_reason)) return { error: 'edges_none_reason must be a non-empty reason' };
  if (!Array.isArray(edges)) return { error: 'edges must be a list' };
  if (raw.fault_without_edge !== undefined && (!text(raw.fault_without_edge) || edges.length || raw.edges_none_reason !== undefined)) return { error: 'fault_without_edge must be a non-empty reason, beside no edge row and no edges_none_reason' };
  for (const row of edges) {
    if (!record(row) || !text(row.id) || !text(row.case) || !oneOf(row.expect, ['fixed', 'pinned']) || !proof(row.proof)) {
      return { error: 'Every edge needs an id, case, expect (fixed or pinned) and proof' };
    }
    if (row.from_catalogue !== undefined && !text(row.from_catalogue)) return { error: 'from_catalogue must name a catalogue row' };
  }
  if (raw.sim !== undefined && (!record(raw.sim) || !(scenes ? oneOf(raw.sim.device, SIM_WORLD_IDS) : text(raw.sim.device)) || !oneOf(raw.sim.status, ['exists', 'new']))) {
    return { error: 'sim needs a registered device and status (exists or new)' };
  }
  const universe = raw.universe === undefined ? [] : raw.universe;
  if (!Array.isArray(universe) || universe.some(row => !record(row) || !text(row.id) ||
    !oneOf(row.universe, ['test', 'ops-synthetic']) || !text(row.event) || !proof(row.proof) || (row.proof as GoalProof).kind === 'test')) {
    return { error: 'Every universe row needs an id, universe (test or ops-synthetic), event and sim or synthetic proof' };
  }
  const ids = [...raw.core, ...edges, ...universe].map(row => row.id);
  if (new Set(ids).size !== ids.length) return { error: 'Contract row IDs must be unique' };
  if (raw.proof_budget !== undefined && (!record(raw.proof_budget) || Object.values(raw.proof_budget).some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1))) {
    return { error: 'proof_budget values must be positive integers' };
  }
  if (raw.live_proof !== undefined && raw.live_proof !== 'none' && (!Array.isArray(raw.live_proof) || !raw.live_proof.length ||
    raw.live_proof.some(row => !record(row) || !text(row.kind) || !text(row.what)))) {
    return { error: 'live_proof must be none, or a list of rows with kind and what' };
  }
  const value = { ...raw, edges } as unknown as GoalContract;
  if (value.sim?.status === 'new') {
    const { device } = value.sim;
    const build: GoalContract['core'][number] = {
      id: 'C0', claim: `build sim device ${device}`, security4: 'none',
      proof: { kind: 'sim', ref: `${device}/BUILD-SIM-DEVICE`, status: 'new' },
    };
    const existing = value.core.find(row => row.id === build.id);
    if (existing ? !isDeepStrictEqual({ ...existing, proof: { ...existing.proof, status: 'new' } }, build) : ids.includes(build.id)) return { error: 'C0 is reserved for building the sim device' };
    if (!existing) value.core = [build, ...value.core];
  }
  const incomplete = missingContractBlocks(value, scenes);
  return { value, ...(incomplete.length ? { incomplete } : {}) };
}

export function contractFromDocument(document: string): ContractResult {
  const sections: number[] = [];
  let fence: string | undefined;
  let offset = 0;
  for (const line of document.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const token = marker[1]!;
      if (!fence) fence = token;
      else if (fence[0] === token[0] && token.length >= fence.length && !marker[2]!.trim()) fence = undefined;
    } else if (!fence && line.trimEnd() === '## CONTRACT') sections.push(offset + line.length);
    offset += line.length + 1;
  }
  if (!sections.length) return { error: 'Add one ## CONTRACT section with fenced YAML', missing: true };
  if (sections.length > 1) return { error: 'Only one ## CONTRACT section is allowed' };
  const body = document.slice(sections[0]);
  const block = /^\s*```ya?ml[ \t]*\r?\n([\s\S]*?)^\s*```[ \t]*\r?$/m.exec(body);
  // A CRLF document leaves a lone \r after the last YAML line (the closing fence ate its \n) — yaml reads it as a scalar.
  return block && block.index === 0 ? parseGoalContract(block[1]!.replace(/\r$/u, '')) : { error: 'Expected fenced YAML immediately under ## CONTRACT' };
}

/** Fleet rows carry the contract object; prompts can carry the same object as a fenced block. */
export function contractFromGoal(row: { goal: string; contract?: unknown }): ContractResult {
  const embedded = contractFromDocument(row.goal);
  if (row.contract === undefined) return embedded;
  const keyed = parseGoalContract(row.contract);
  if ('error' in keyed || ('error' in embedded && embedded.missing)) return keyed;
  if ('value' in embedded && isDeepStrictEqual(keyed.value, embedded.value)) return keyed;
  return { error: 'The goals-file contract and embedded ## CONTRACT must agree' };
}

/** A legacy card proof keeps its universe: sim → the named scene · test → the test path · anything else → the synthetic command. */
function testFileToken(command: string): string | undefined {
  const at = /\bbun\s+test\b/.exec(command);
  if (!at) return undefined;
  const tokens = [...command.slice(at.index + at[0].length).matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]!);
  return tokens.find(token => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(token));
}

export function legacyProof(done: { universe: string; command: string }): GoalProof {
  const command = done.command.trim();
  if (done.universe === 'sim') {
    const scene = /\b(?:eln|elanous)\s+sim\s+(?:run|new)\s+['"]?([\w.-]+\/[\w.-]+)/.exec(command)?.[1];
    return { kind: 'sim', ref: scene ?? command, command: done.command, status: 'exists' };
  }
  if (done.universe === 'test') {
    // options may precede the path (`bun test --timeout 120000 src/x.test.ts`) — the first test-file token after `bun test`
    const path = testFileToken(command);
    return { kind: 'test', ref: path ?? command, command: done.command, status: 'exists' };
  }
  return { kind: 'synthetic', ref: command, command: done.command, status: 'exists' };
}

export function contractFromCard(row: { contract?: unknown; doneCriterion?: string; doneProof?: { universe: string; command: string } }): ContractResult {
  if (row.contract !== undefined) return parseGoalContract(row.contract);
  if (!text(row.doneCriterion) || !text(row.doneProof?.command) || !['sim', 'test', 'ops-synthetic'].includes(row.doneProof.universe)) {
    return { error: 'Add a goal contract with a core claim and proof' };
  }
  return {
    legacy: true,
    incomplete: ['sim', 'edges', 'universe'],
    value: {
      contract: 'goal-contract@1',
      core: [{ id: 'C1', claim: row.doneCriterion, security4: 'none', proof: legacyProof(row.doneProof) }],
      edges: [],
      edges_none_reason: 'Legacy card recorded only a completion criterion and proof',
    },
  };
}

export function contractDocumentBlock(contract: GoalContract): string {
  return '## CONTRACT\n```yaml\n' + JSON.stringify(contract, null, 2) + '\n```';
}

export { settledFromContract, settlementGaps, type SettlementEvidence } from './settled.js';
