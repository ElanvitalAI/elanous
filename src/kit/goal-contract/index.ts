import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';

export interface GoalProof {
  kind: 'sim' | 'synthetic' | 'test';
  ref: string;
  command?: string;
  status: 'exists' | 'new';
}
export interface GoalContract {
  contract: 'goal-contract@1';
  /** Stable goal id (cell · goal doc · mission) — the goal life ledger key; core/edge ids are unique within it. */
  goal?: string;
  core: { id: string; claim: string; security4: 'none' | 'secret' | 'authz' | 'exec-approval' | 'data-loss'; proof: GoalProof }[];
  edges: { id: string; case: string; expect: 'fixed' | 'pinned'; proof: GoalProof; from_catalogue?: string }[];
  edges_none_reason?: string;
  proof_budget?: { scenes_max?: number; seeds?: number };
}
export type ContractResult = { value: GoalContract; legacy?: true } | { error: string; missing?: true };
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const oneOf = (v: unknown, choices: readonly string[]) => typeof v === 'string' && choices.includes(v);
const proof = (v: unknown) => record(v) && oneOf(v.kind, ['sim', 'synthetic', 'test']) && text(v.ref) && (v.command === undefined || text(v.command)) && oneOf(v.status, ['exists', 'new']);

export function parseGoalContract(raw: unknown): ContractResult {
  if (typeof raw === 'string') {
    try { raw = parse(raw); }
    catch { return { error: 'Invalid contract YAML' }; }
  }
  if (!record(raw) || raw.contract !== 'goal-contract@1') return { error: 'Expected contract: goal-contract@1' };
  if (raw.goal !== undefined && !text(raw.goal)) return { error: 'goal must be a non-empty goal id' };
  if (!Array.isArray(raw.core) || raw.core.length === 0) return { error: 'Add at least one core row' };
  for (const row of raw.core) {
    if (!record(row) || !text(row.id) || !text(row.claim)) return { error: 'Every core row needs an id and claim' };
    if (!oneOf(row.security4, ['none', 'secret', 'authz', 'exec-approval', 'data-loss'])) return { error: `Core ${row.id} needs explicit security4` };
    if (!proof(row.proof)) return { error: `Core ${row.id} needs proof with kind, ref and status` };
  }
  const edges = raw.edges === undefined ? [] : raw.edges;
  if (raw.edges_none_reason !== undefined && !text(raw.edges_none_reason)) return { error: 'edges_none_reason must be a non-empty reason' };
  if (!Array.isArray(edges)) return { error: 'edges must be a list' };
  if (!edges.length && !text(raw.edges_none_reason)) return { error: 'Add edge rows or explain edges_none_reason' };
  for (const row of edges) {
    if (!record(row) || !text(row.id) || !text(row.case) || !oneOf(row.expect, ['fixed', 'pinned']) || !proof(row.proof)) {
      return { error: 'Every edge needs an id, case, expect (fixed or pinned) and proof' };
    }
    if (row.from_catalogue !== undefined && !text(row.from_catalogue)) return { error: 'from_catalogue must name a catalogue row' };
  }
  const ids = [...raw.core, ...edges].map(row => row.id);
  if (new Set(ids).size !== ids.length) return { error: 'Contract row IDs must be unique' };
  if (raw.proof_budget !== undefined && (!record(raw.proof_budget) || Object.values(raw.proof_budget).some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1))) {
    return { error: 'proof_budget values must be positive integers' };
  }
  return { value: { ...raw, edges } as unknown as GoalContract };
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
  return block && block.index === 0 ? parseGoalContract(block[1]) : { error: 'Expected fenced YAML immediately under ## CONTRACT' };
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
export function legacyProof(done: { universe: string; command: string }): GoalProof {
  const command = done.command.trim();
  if (done.universe === 'sim') {
    const scene = /\b(?:eln|elanous)\s+sim\s+(?:run|new)\s+['"]?([\w.-]+\/[\w.-]+)/.exec(command)?.[1];
    return { kind: 'sim', ref: scene ?? command, command: done.command, status: 'exists' };
  }
  if (done.universe === 'test') {
    const path = /\bbun\s+test\s+['"]?([^\s'"]+\.(?:test|spec)\.[cm]?[jt]sx?)\b/.exec(command)?.[1];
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
