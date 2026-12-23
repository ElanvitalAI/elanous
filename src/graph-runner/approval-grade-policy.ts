import { readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, repoRoot } from '../kit/ops-values/reader.js';
import type { GradePolicy } from './approval-grade.js';

/** Read on each use so a missing or invalid policy never silently retains an old permissive copy. */
export function loadApprovalGradePolicy(
  policyPath = join(policiesDir(), 'approval-grade.yaml'),
  autonomyPath = join(policiesDir(), 'errand-autonomy.yaml'),
): GradePolicy | null {
  try {
    const rules = parse(readFileSync(policyPath, 'utf8'));
    const autonomy = parse(readFileSync(autonomyPath, 'utf8'));
    if (!rules?.words || typeof rules.words !== 'object' || Array.isArray(rules.words)
      || !Array.isArray(autonomy?.irreversible_action_kinds) || !autonomy.irreversible_action_kinds.length) return null;
    const entries = Object.entries(rules.words);
    if (!entries.length || entries.some(([key, words]) => !key || !Array.isArray(words) || !words.length
      || words.some(word => typeof word !== 'string' || !word.trim()))) return null;
    if (autonomy.irreversible_action_kinds.some((word: unknown) => typeof word !== 'string' || !word.trim())) return null;
    const knownSteps = rules.known_steps ?? {};
    if (typeof knownSteps !== 'object' || Array.isArray(knownSteps)
      || Object.values(knownSteps).some(steps => !Array.isArray(steps) || steps.some(step => typeof step !== 'string'))) return null;
    return { words: { ...rules.words, autonomy: autonomy.irreversible_action_kinds }, knownSteps } as GradePolicy;
  } catch { return null; }
}

/** The graph's place in this repository, or undefined when the file lies outside it. */
export function repositoryGraphFile(path: string): string | undefined {
  try {
    const file = relative(realpathSync(repoRoot()), realpathSync(path)).split(sep).join('/');
    return file.startsWith('graphs/') ? file : undefined;
  } catch { return undefined; }
}
