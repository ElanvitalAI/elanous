import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppRule } from './load.js';
import type { AppDecision } from './decide.js';

export interface DecisionFile {
  version: 1;
  answers: Record<string, { value: string; source: 'user' | 'assumed' }>;
  decision: AppDecision;
  fields: Record<string, { rule_id: string; reason: string; leave_when: string }>;
}

export function makeDecisionFile(answers: DecisionFile['answers'], decision: AppDecision, rules: readonly AppRule[]): DecisionFile {
  const fields: DecisionFile['fields'] = {};
  for (const rule of rules) {
    if (!decision.rule_ids.includes(rule.id)) continue;
    for (const field of Object.keys(rule.choose)) fields[field] = { rule_id: rule.id, reason: rule.why.en, leave_when: rule.leave_when };
  }
  return { version: 1, answers, decision, fields };
}

export function writeDecisionFile(project: string, file: DecisionFile): void {
  const dir = join(project, '.elanous');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app-decision.json'), `${JSON.stringify(file, null, 2)}\n`);
}

export function readDecisionFile(project: string): DecisionFile | null {
  let raw: string;
  try { raw = readFileSync(join(project, '.elanous', 'app-decision.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const file = JSON.parse(raw) as DecisionFile;
  if (file.version !== 1 || !file.decision || !file.fields || !file.answers) throw new Error('Invalid app decision file');
  return file;
}

export function formatDecisionFile(file: DecisionFile): string {
  const labels = { form: 'Form', sign_in: 'Sign-in', database: 'Database', place: 'Place', queue: 'Queue', cache: 'Cache' } as const;
  const lines: string[] = [];
  for (const [field, label] of Object.entries(labels)) {
    const detail = file.fields[field];
    if (!detail) {
      if (['form', 'sign_in', 'database', 'place'].includes(field)) throw new Error(`Missing decision reason for ${field}`);
      continue;
    }
    const value = file.decision[field as keyof AppDecision];
    lines.push(`${label}: ${value}. ${detail.reason} [${detail.rule_id}] Change when: ${detail.leave_when}`);
  }
  lines.push('Answers: ' + Object.entries(file.answers).map(([key, answer]) => `${key}=${answer.value} (${answer.source})`).join(', '));
  return lines.join('\n');
}
