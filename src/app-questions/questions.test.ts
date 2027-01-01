import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appQuestions, loadAppQuestions } from './questions.js';

test('loads bilingual policy with one valid recommended choice per question', () => {
  const policy = loadAppQuestions();
  expect(policy.maxQuestions).toBe(5);
  expect(policy.questions.map(q => q.recommended)).toEqual(['link', 'records', 'no', 'on', 'dozens']);
  expect(appQuestions('booking app').map(q => q.prompt)).toEqual(['Who will use it?', 'What will it store?', 'Will it take payments?', 'Must it be available while the computer is off?', 'How many people will use it at once?']);
  expect(appQuestions('예약 앱')[0]?.prompt).toBe('누가 사용하나요?');
});

test('rejects a policy whose recommendation is missing or duplicated', () => {
  const root = mkdtempSync(join(tmpdir(), 'questions-policy-'));
  try {
    const dir = join(root, 'graphs/policies');
    mkdirSync(dir, { recursive: true });
    const policy = readFileSync(join(import.meta.dir, '../../graphs/policies/app-questions.yaml'), 'utf8');
    writeFileSync(join(dir, 'app-questions.yaml'), policy.replace('recommended: link', 'recommended: missing'));
    expect(() => loadAppQuestions(root)).toThrow('audience: recommended choice missing');
    writeFileSync(join(dir, 'app-questions.yaml'), policy.replace('id: self,', 'id: link,'));
    expect(() => loadAppQuestions(root)).toThrow('audience: invalid choice');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing, empty, malformed and invalid conditions fail rather than becoming an empty card', () => {
  const root = mkdtempSync(join(tmpdir(), 'questions-policy-failures-'));
  try {
    expect(() => loadAppQuestions(root)).toThrow();
    const dir = join(root, 'graphs/policies');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'app-questions.yaml');
    for (const text of ['', 'questions: [', 'max_questions: 0\nquestions: []']) {
      writeFileSync(file, text);
      expect(() => loadAppQuestions(root)).toThrow();
    }
    const policy = readFileSync(join(import.meta.dir, '../../graphs/policies/app-questions.yaml'), 'utf8');
    writeFileSync(file, policy.replace('audience: everyone', 'audience: unknown'));
    expect(() => loadAppQuestions(root)).toThrow('concurrency: invalid condition');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
import { loadQuestions, questionSet } from './questions.js';
import { decideApp } from '../app-rules/decide.js';
import { loadAppRules } from '../app-rules/load.js';

test('policy rejects a missing recommendation', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-questions-'));
  try {
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/app-questions.yaml'), `max_questions: 5\nquestions:\n  - id: x\n    prompt: { ko: 질문, en: Question }\n    options:\n      - { id: a, ko: 가, en: A }\n      - { id: b, ko: 나, en: B }\n`);
    expect(() => loadQuestions(root)).toThrow('recommended');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('public in request shows fifth and payment negation is not a positive', () => {
  const set = questionSet('누구나 쓰는 앱, 결제는 안 받아');
  expect(set.questions.map(q => q.id)).toEqual(['storage', 'availability', 'crowd']);
  expect(set.answers).toEqual({ audience: 'public', money: 'no' });
  expect(questionSet('Build a booking app').questions.map(q => q.recommendedOptionId)).toEqual(['link', 'records', 'no', 'while-on']);
});

test('translated policy recommendations feed the architecture rules', () => {
  const set = questionSet('Build a booking app for everyone');
  const selections = Object.fromEntries(set.questions.map(q => [q.id, q.recommendedOptionId]));
  const decision = decideApp({ ...selections, ...set.answers }, loadAppRules());
  expect(selections).toEqual({ storage: 'records', money: 'no', availability: 'while-on', crowd: 'tens' });
  expect(decision.notice).toBeUndefined();
  expect(decision.rule_ids).toContain('database-file');
});
