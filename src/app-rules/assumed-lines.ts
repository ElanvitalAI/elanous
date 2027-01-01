import { decideApp, type AppAnswers } from './decide.js';
import type { AppRule } from './load.js';

/** Explain only decisions actually made by the rules, never fallback values. */
export function assumedLines(answers: AppAnswers, rules: readonly AppRule[]) {
  const decision = decideApp(answers, rules);
  if (decision.notice) return [];
  const labels = { form: 'Form', sign_in: 'Sign-in', database: 'Database', step: 'Deployment location' } as const;
  return (['form', 'sign_in', 'database', 'step'] as const).map(field => {
    const rule = rules.find(item => decision.rule_ids.includes(item.id) && field in item.choose);
    if (!rule) throw new Error(`No deciding rule for ${field}`);
    return { statement: `${labels[field]}: ${decision[field]}`, source: 'assumed' as const,
      why: rule.why.en, leaveWhen: rule.leave_when };
  });
}
