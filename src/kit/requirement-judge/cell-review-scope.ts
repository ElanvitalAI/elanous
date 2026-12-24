import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createHash } from 'node:crypto';
import { policiesDir } from '../ops-values/reader.js';
import type { GoalContract } from '../goal-contract/index.js';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';

/** The one model whose answer counts, named by the shipped policy. Without a name no answer counts. */
export const CELL_SECURITY_MODEL: string = (() => {
  const policy = parse(readFileSync(join(policiesDir(), 'cell-review-scope.yaml'), 'utf8')) as { classifier_model?: unknown } | null;
  if (typeof policy?.classifier_model !== 'string' || !policy.classifier_model) throw new Error('cell-review-scope.yaml names no classifier_model');
  return catalogRouteModelId(policy.classifier_model);
})();
export interface CellSecurityKind {
  answer: GoalContract['core'][number]['security4'];
  quote: string;
  files: string[];
  model: string;
  askedAt: string;
  promiseHash: string;
}
export interface CellReviewScopeInput {
  cell: string;
  title?: string;
  body?: string;
  doneCriterion?: string;
  contract?: GoalContract;
  files: readonly string[];
  source: 'command' | 'judge';
  stage: 'prepare' | 'read';
  securityKind?: unknown;
  personRead?: boolean;
}
export function cellPromiseRows(contract: GoalContract, doneCriterion?: string): string[] {
  return [...contract.core.map(r => r.claim), ...contract.edges.map(r => r.case), ...(contract.universe?.map(r => r.event) ?? []), ...(doneCriterion ? [doneCriterion] : [])];
}
export function cellPromiseHash(contract: GoalContract, doneCriterion?: string): string {
  return createHash('sha256').update(JSON.stringify(cellPromiseRows(contract, doneCriterion))).digest('hex');
}

/** One scope decision for the writer and reader. Preparation may ask about unknown, never a declared security kind. */
export function cellReviewScope(input: CellReviewScopeInput): { eligible: boolean; needsSecurityKind: boolean; reasons: string[] } {
  const { contract } = input;
  const reasons: string[] = [];
  const needsSecurityKind = !!contract?.core.some(r => r.security4 === 'unknown');
  const sensitive = input.source === 'command'
    ? /security[- ]?4|\b(?:money|payments?|billing|delet(?:e|ion))\b|보안|결제|금전|삭제/iu
    : /\b(?:money|payment|billing|finance|financial|delete|deletion|destroy)\b|결제|금융|삭제/iu;
  const text = input.source === 'command'
    ? [input.cell, input.title, input.body, input.doneCriterion, JSON.stringify(contract, (key, value) => key === 'security4' ? undefined : value)].join(' ')
    : [input.cell, input.title, input.doneCriterion, JSON.stringify(contract)].join(' ');
  const promises = contract ? cellPromiseRows(contract, input.doneCriterion) : [input.doneCriterion ?? ''];
  if (/\bcustomers?\b|고객/iu.test(promises.join(' '))) reasons.push('refused customer promise or done row');
  if (sensitive.test(text)) reasons.push('refused security-4, money, deletion or customer cell');
  // Keep each door's existing changed-path matcher and the shared security4 path table.
  const { security4Hits } = require('../../judge-butler/done-when.js') as typeof import('../../judge-butler/done-when.js');
  const pathSensitive = input.source === 'command'
    ? /(?:^|[\/_.-])(?:money|payment|billing|delete|deletion|customer)(?:[\/_.-]|$)/iu
    : /\b(?:money|payment|billing|finance|financial|customer|delete|deletion|destroy)\b|결제|금융|고객|삭제/iu;
  if (security4Hits(input.files).length || input.files.some(path => pathSensitive.test(path))) reasons.push('refused security-4, money, deletion or customer paths');
  if (contract?.core.some(r => r.security4 !== 'none' && r.security4 !== 'unknown')) reasons.push('declared security-4 kind');
  if (needsSecurityKind && input.stage === 'read' && contract) {
    const k = input.securityKind as Partial<CellSecurityKind> | null | undefined;
    if (!k || k.answer !== 'none' || k.model !== CELL_SECURITY_MODEL || typeof k.askedAt !== 'string' || !Number.isFinite(Date.parse(k.askedAt)) ||
      k.promiseHash !== cellPromiseHash(contract, input.doneCriterion) || typeof k.quote !== 'string' || !k.quote.trim() ||
      !cellPromiseRows(contract).some(row => row === k.quote || row.split(/(?<=[.!?。！？])\s+/u).includes(k.quote!)) ||
      !Array.isArray(k.files) || !k.files.length || !k.files.every(file => typeof file === 'string' && input.files.includes(file))) reasons.push('unknown security kind needs a current terra none answer with promise and changed-file quotes');
  }
  if (!reasons.length && needsSecurityKind && input.stage === 'read' && input.source === 'judge' && input.personRead !== true) reasons.push('a person reads this first');
  return { eligible: reasons.length === 0, needsSecurityKind, reasons };
}

/** A missing or malformed policy keeps the initial human read. The explicit false switch ends the first-five rollout. */
export function cellReviewPersonRead(repo: string, cell: string): boolean {
  try {
    const value: unknown = parse(readFileSync(join(repo, 'graphs/policies/cell-review-scope.yaml'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const policy = value as Record<string, unknown>;
    return policy.person_reads_first === false || (policy.person_reads_first === true && Array.isArray(policy.read_by_person) &&
      policy.read_by_person.every(id => typeof id === 'string') && policy.read_by_person.includes(cell));
  } catch { return false; }
}
