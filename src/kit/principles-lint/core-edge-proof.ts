import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parse } from 'yaml';
import { contractFromCard, parseGoalContract, type GoalProof } from '../goal-contract/index.js';
import { SIM_WORLD_IDS } from '../../ux-sim/sim-world/types.js';
import type { PrincipleStage, PrincipleSubject } from './index.js';

const ROOT = resolve(import.meta.dir, '../../..');
interface ContractPolicy {
  schema: number;
  core_max: number;
  scenes_max: number;
  synthetic_prefixes: string[];
  edge_catalogue: Record<string, { match: string; cases: Record<string, string> }>;
}

function isFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}

function proofExists(proof: GoalProof, root: string, policy: ContractPolicy): boolean {
  if (proof.kind === 'synthetic') return policy.synthetic_prefixes.some(prefix => proof.ref === prefix || proof.ref.startsWith(prefix + ' '));
  if (proof.kind === 'sim') {
    const parts = /^([^/]+)\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)$/.exec(proof.ref);
    if (!parts) return false;
    const [, world, scene] = parts;
    if (proof.status === 'new') return SIM_WORLD_IDS.some(id => id === world);
    const { simSceneIndex } = require('../requirement-judge/sim-evidence.js') as typeof import('../requirement-judge/sim-evidence.js');
    return simSceneIndex().get(scene!) === world;
  }
  if (isAbsolute(proof.ref) || proof.ref.split(/[\\/]/).includes('..')) return false;
  const path = resolve(root, proof.ref);
  return isFile(path) || (proof.status === 'new' && /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) && isFile(path.replace(/\.(test|spec)(?=\.)/, '')));
}

export function checkCoreEdgeProof(stage: PrincipleStage, subject: PrincipleSubject): { error?: string; suggestions?: string[] } {
  if (subject.subject === 'cell' && subject.contract === undefined && subject.dispatchKind !== 'code' && !(stage === 'claim' && subject.doneCriterion)) return {};
  if (subject.subject === 'cell' && stage === 'cell-door' && subject.contract === undefined && subject.existingCard) return {};
  const result = subject.subject === 'cell' ? contractFromCard(subject) : subject.contract ?? parseGoalContract(undefined);
  if (stage === 'cell-door' && 'legacy' in result && result.legacy) return { error: 'New code cells need an explicit goal contract' };
  try {
    const policy = parse(readFileSync(resolve(ROOT, 'graphs/policies/goal-contract.yaml'), 'utf8')) as ContractPolicy;
    if (policy?.schema !== 1 || !Number.isSafeInteger(policy.core_max) || policy.core_max < 1 || !Number.isSafeInteger(policy.scenes_max) || policy.scenes_max < 1
      || !Array.isArray(policy.synthetic_prefixes) || policy.synthetic_prefixes.some(p => typeof p !== 'string' || !p.trim()) || !policy.edge_catalogue) {
      return { error: 'Invalid goal-contract proof policy' };
    }
    const { core, edges, proof_budget } = 'value' in result ? result.value : { core: [], edges: [], proof_budget: undefined };
    const rows = [...core, ...edges];
    const errors = rows.filter(row => !proofExists(row.proof, subject.repoRoot ?? ROOT, policy)).map(row => `${row.id} proof unavailable: ${row.proof.ref}`);
    if (core.length > policy.core_max) errors.unshift(`At most ${policy.core_max} core rows allowed`);
    const scenes = new Set(rows.filter(row => row.proof.kind === 'sim').map(row => row.proof.ref));
    if (scenes.size > (proof_budget?.scenes_max ?? policy.scenes_max)) errors.push('Sim scenes exceed proof_budget.scenes_max');
    const corpus = subject.goalText ?? core.map(row => row.claim).join('\n');
    const suggestions = Object.entries(policy.edge_catalogue).flatMap(([group, entry]) => {
      if (!new RegExp(entry.match, 'i').test(corpus)) return [];
      return Object.entries(entry.cases).filter(([id, name]) => !edges.some(row => row.from_catalogue === `${group}/${id}` || row.case.toLowerCase().includes(name.toLowerCase())))
        .map(([id, name]) => `${name} (${group}/${id})`);
    });
    if ('error' in result) errors.unshift(result.error);
    return { ...(errors.length ? { error: errors.join('; ') } : {}), suggestions };
  } catch (error) {
    return { error: `Cannot read goal-contract proof policy: ${String(error)}` };
  }
}
