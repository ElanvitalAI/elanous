import type { AppRule } from './load.js';

import type { AppAnswers } from '../app-questions/answers.js';
export type { AppAnswers } from '../app-questions/answers.js';

export interface AppDecision {
  form: string;
  sign_in: string;
  database: string;
  step: string;
  place: string;
  always_on: boolean;
  rules: Array<Pick<AppRule, 'id' | 'why' | 'card'>>;
  queue: boolean;
  cache: boolean;
  limits: string[];
  cost: string[];
  leave_when: string[];
  rule_ids: string[];
  notice?: string;
  refusal?: string;
  /** The reason of a refusal in each language of the rule; the caller shows the person's own. */
  refusalWhy?: { ko: string; en: string };
}

const domains: Record<string, readonly string[]> = {
  audience: ['self', 'link', 'public'],
  storage: ['none', 'records', 'personal', 'sensitive'],
  money: ['no', 'yes'],
  availability: ['while-on', 'always'],
  crowd: ['tens', 'thousands', 'burst'],
};

/** Pure decision; policy is loaded and checked separately from this function. */
export function decideApp(answers: { [K in keyof AppAnswers]?: string }, rules: readonly AppRule[]): AppDecision {
  const fallback: AppDecision = {
    form: 'one-page', sign_in: 'none', database: 'none', step: 'a', place: 'own-computer', always_on: false, rules: [], queue: false, cache: false,
    limits: ['Unassessed'], cost: [], leave_when: [], rule_ids: [], notice: 'No rule decided this.',
  };
  for (const key of ['audience', 'storage', 'money', 'availability'] as const) {
    if (!domains[key]!.includes(answers[key] ?? '')) return fallback;
  }
  if ((answers.audience === 'public' && !domains.crowd!.includes(answers.crowd ?? '')) ||
      (answers.crowd !== undefined && !domains.crowd!.includes(answers.crowd))) return fallback;
  const fired = rules.filter(rule => Object.entries(rule.when).every(([key, values]) =>
    Array.isArray(values) && values.includes(answers[key as keyof AppAnswers])));
  const chosen: Record<string, unknown> = {};
  const owners: Record<string, string> = {};
  for (const rule of fired) for (const [field, value] of Object.entries(rule.choose)) {
    if (owners[field]) throw new Error(`Conflicting app rules: ${owners[field]} and ${rule.id} choose ${field}`);
    owners[field] = rule.id;
    chosen[field] = value;
  }
  if (!['form', 'sign_in', 'database', 'step', 'place', 'always_on'].every(field => owners[field])) return fallback;
  return {
    form: chosen.form as string, sign_in: chosen.sign_in as string, database: chosen.database as string,
    step: chosen.step as string, place: chosen.place as string, always_on: chosen.always_on === true,
    rules: fired.map(rule => ({ id: rule.id, why: { ...rule.why }, card: rule.card })),
    queue: chosen.queue === true, cache: chosen.cache === true,
    limits: [...new Set(fired.map(rule => rule.limits))],
    cost: [...new Set(fired.flatMap(rule => rule.cost))],
    leave_when: [...new Set(fired.map(rule => rule.leave_when))],
    rule_ids: fired.map(rule => rule.id),
    ...(chosen.refuse === true ? { refusal: fired.find(rule => rule.choose.refuse === true)!.why.en, refusalWhy: fired.find(rule => rule.choose.refuse === true)!.why } : {}),
  };
}
