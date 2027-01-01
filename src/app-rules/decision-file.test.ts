import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from '../graph-runner/app-build/bounded-interview.js';
import { decideApp } from './decide.js';
import { loadAppRules } from './load.js';
import { formatDecisionFile, makeDecisionFile, readDecisionFile, writeDecisionFile } from './decision-file.js';

test('decision snapshot preserves rules, answers and old-file distinction', () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-'));
  try {
    expect(readDecisionFile(root)).toBeNull();
    const rules = loadAppRules();
    const decision = decideApp({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' }, rules);
    const file = makeDecisionFile({ audience: { value: 'link', source: 'user' }, storage: { value: 'records', source: 'assumed' } }, decision, rules);
    writeDecisionFile(root, file);
    expect(readDecisionFile(root)).toEqual(file);
    const text = formatDecisionFile(file);
    for (const field of ['form', 'sign_in', 'database', 'place']) {
      expect(text).toContain(file.fields[field]!.reason);
      expect(text).toContain(file.fields[field]!.leave_when);
      expect(text).toContain(file.fields[field]!.rule_id);
    }
    expect(text).toContain('audience=link (user)');
    expect(text).toContain('storage=records (assumed)');
    writeFileSync(join(root, '.elanous', 'app-decision.json'), '{');
    expect(() => readDecisionFile(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('interview tracks selected and recommended answers separately', async () => {
  const card = buildBoundedInterviewCard({ ask: 'booking', assumptions: [], mode: 'bounded' });
  const result = await runBoundedInterview({ ask: 'booking', card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'self' } }) });
  expect(result.selectionSources.audience).toBe('user');
  expect(result.selectionSources.data).toBe('assumed');
});
