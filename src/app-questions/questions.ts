import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../instance/cli-bin.js';
import type { BoundedInterviewQuestion } from '../graph-runner/app-build/bounded-interview.js';
import type { AppAnswers } from './answers.js';

type Text = { en: string; ko: string };
type PolicyQuestion = { id: string; prompt: Text; recommended: string; when?: Record<string, string>; options: (Text & { id: string })[] };

export function loadAppQuestions(root = runtimeRoot()): { maxQuestions: number; questions: PolicyQuestion[] } {
  const policy = parse(readFileSync(join(root, 'graphs/policies/app-questions.yaml'), 'utf8')) as { max_questions: number; questions: PolicyQuestion[] };
  if (!policy || !Number.isInteger(policy.max_questions) || policy.max_questions < 1 || !Array.isArray(policy.questions) || !policy.questions.length || policy.questions.length > policy.max_questions) throw new Error('Invalid app questions policy');
  const ids = new Set<string>();
  const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
  for (const q of policy.questions) {
    if (!q || !text(q.id) || ids.has(q.id) || !text(q.prompt?.en) || !text(q.prompt?.ko) || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) throw new Error('Invalid app question');
    ids.add(q.id);
    const choices = new Set<string>();
    for (const option of q.options) {
      if (!option || !text(option.id) || choices.has(option.id) || !text(option.en) || !text(option.ko)) throw new Error(`${q.id}: invalid choice`);
      choices.add(option.id);
    }
    if (!text(q.recommended) || !choices.has(q.recommended)) throw new Error(`${q.id}: recommended choice missing`);
  }
  for (const q of policy.questions) {
    if (q.when !== undefined) {
      if (!q.when || typeof q.when !== 'object' || Array.isArray(q.when) || Object.keys(q.when).length !== 1) throw new Error(`${q.id}: invalid condition`);
      const [parentId, optionId] = Object.entries(q.when)[0]!;
      const parent = policy.questions.find(item => item.id === parentId);
      if (!parent || parent.when || !parent.options.some(option => option.id === optionId) || parent.id === q.id) throw new Error(`${q.id}: invalid condition`);
    }
  }
  return { maxQuestions: policy.max_questions, questions: policy.questions };
}

export function appQuestions(ask: string): readonly BoundedInterviewQuestion[] {
  const lang = /[가-힣]/.test(ask) ? 'ko' : 'en';
  return loadAppQuestions().questions.map(q => ({ id: q.id, prompt: q.prompt[lang], recommendedOptionId: q.recommended, options: q.options.map(o => ({ id: o.id, label: o[lang] })) }));
}

export function conditionalAppQuestions(ask: string): { question: BoundedInterviewQuestion; when: Readonly<Record<string, string>> }[] {
  const policy = loadAppQuestions();
  const translated = appQuestions(ask);
  return policy.questions.flatMap((q, index) => q.when ? [{ question: translated[index]!, when: q.when }] : []);
}

// Translate the display-policy vocabulary to the architecture-rule vocabulary.
const ruleIds: Record<string, string> = { data: 'storage', payments: 'money', concurrency: 'crowd' };
const ruleOptions: Record<string, Record<string, string>> = {
  audience: { everyone: 'public' }, payments: { test: 'yes' }, availability: { on: 'while-on' }, concurrency: { dozens: 'tens', surge: 'burst' },
};
function ruleValue(question: string, value: string): string { return ruleOptions[question]?.[value] ?? value; }
/** Translate sheet answers for the architecture rules without changing the sheet's vocabulary. */
export function ruleAnswers(selections: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(selections).map(([id, value]) => [ruleIds[id] ?? id, ruleValue(id, value)]));
}
export function loadQuestions(root = runtimeRoot()) {
  const policy = loadAppQuestions(root);
  return { max_questions: policy.maxQuestions, questions: policy.questions.map(q => {
    const { when, ...row } = q;
    return { ...row, id: ruleIds[q.id] ?? q.id, recommended: ruleValue(q.id, q.recommended),
      options: q.options.map(o => ({ ...o, id: ruleValue(q.id, o.id) })),
      ...(when ? { when: { question: Object.keys(when)[0]!, option: ruleValue(Object.keys(when)[0]!, Object.values(when)[0]!) } } : {}),
    };
  }) };
}
export function answersInRequest(ask: string): AppAnswers {
  const answers: AppAnswers = {};
  if (/나만\s*(?:쓸|쓰|사용)|only\s+(?:for\s+)?me|just\s+(?:for\s+)?me/i.test(ask)) answers.audience = 'self';
  else if (/누구나|everyone|anyone/i.test(ask)) answers.audience = 'public';
  else if (/링크\s*(?:받은|가진)|people with (?:the )?link/i.test(ask)) answers.audience = 'link';
  if (/결제(?:는|를|가)?\s*(?:안\s*받|받지\s*않|없)|(?:no|without)\s+payments?|do(?:es)? not (?:take|accept) payments/i.test(ask)) answers.money = 'no';
  else if (/결제(?:를|는)?\s*받|받는\s*결제|(?:take|accept(?:s|ing)?)\s+payments?/i.test(ask)) answers.money = 'yes';
  return answers;
}
export function questionSet(ask: string) {
  const policy = loadQuestions();
  const answers = answersInRequest(ask);
  const lang = /[가-힣]/.test(ask) ? 'ko' : 'en';
  const convert = (q: typeof policy.questions[number]): BoundedInterviewQuestion => ({ id: q.id, prompt: q.prompt[lang], options: q.options.map(o => ({ id: o.id, label: o[lang] })), recommendedOptionId: q.recommended, ...(q.when ? { when: q.when } : {}) });
  const explicit = policy.questions.filter(q => answers[q.id as keyof AppAnswers] !== undefined);
  const assumptions = explicit.map(q => ({ statement: q.id === 'audience' && answers.audience === 'self' && lang === 'ko' ? '나만 씀' : q.options.find(o => o.id === answers[q.id as keyof AppAnswers])![lang], source: 'user' as const }));
  const remaining = policy.questions.filter(q => answers[q.id as keyof AppAnswers] === undefined);
  return { max: policy.max_questions, answers, assumptions, questions: remaining.filter(q => !q.when || answers[q.when.question as keyof AppAnswers] === q.when.option).map(convert), conditional: remaining.filter(q => q.when && answers[q.when.question as keyof AppAnswers] === undefined).map(convert) };
}
