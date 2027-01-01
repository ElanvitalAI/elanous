import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { ruleDecisionFacts } from './decision-facts.js';

test('only an approved matching rule receives bounded decision metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-decisions-'));
  const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), stateRoot = process.env.ELANOUS_STATE_DIR;
  setElanousConfigDir(root); process.env.ELANOUS_STATE_DIR = root;
  try {
    mkdirSync(join(root, 'decisions'), { recursive: true });
    const path = join(root, 'decisions', 'decisions.jsonl');
    const rows = Array.from({ length: 12 }, (_, n) => ({ type: 'raised', entry: { id: `d${n}`, title: `Waiting ${n}`, dueAt: n === 0 ? '2027-01-01T09:00:00Z' : null,
      status: 'open', category: 'other', raisedBy: { agent: 'scene' }, refs: [], history: [], scqa: { s: 'PRIVATE CONTENT' }, options: [] } }));
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    expect(ruleDecisionFacts('weather today', true)).toBeUndefined();
    expect(ruleDecisionFacts('기다리는 결정 알려줘', false)).toBe('[Decisions are available in the app. Do not guess what they are.]');
    expect(ruleDecisionFacts('기다리는 결정 알려줘', true)).toContain('Waiting 0');
    expect(ruleDecisionFacts('pending decisions', false)).toBe('[Decisions are available in the app. Do not guess what they are.]');
    const original = readFileSync(path, 'utf8');
    const facts = ruleDecisionFacts('pending decisions', true)!;
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(ruleDecisionFacts('pending decisions', true)).toBe(facts);
    expect(readFileSync(path, 'utf8')).toBe(original);
    const parsed = JSON.parse(facts.split('\n')[1]!);
    expect(parsed.decisions).toHaveLength(10);
    expect(parsed.decisions[0]).toEqual({ title: 'Waiting 0', dueAt: '2027-01-01T09:00:00Z', question: '/headquarters/#decision-d0' });
    expect(facts).not.toContain('PRIVATE CONTENT');
    writeFileSync(path, 'broken');
    expect(ruleDecisionFacts('pending decisions', false)).toContain('available in the app');
    expect(() => ruleDecisionFacts('pending decisions', true)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe('broken');
    rmSync(path);
    mkdirSync(path);
    expect(() => ruleDecisionFacts('pending decisions', true)).toThrow();
    rmSync(path, { recursive: true });
    writeFileSync(path, '');
    const empty = ruleDecisionFacts('내가 볼 것', true)!;
    expect(JSON.parse(empty.split('\n')[1]!)).toEqual({ decisions: [] });
    expect(empty).toContain('if empty, answer exactly “없어요”');
  } finally {
    if (stateRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = stateRoot;
    if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
