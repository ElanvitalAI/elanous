import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAuthoredGoals } from './authored-goals.js';

const proof = { kind: 'sim', ref: 'fleet/SCENE', status: 'new' };
const contract = { contract: 'goal-contract@1', goal: 'CELL', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: '[proof] content', security4: 'none', proof }], edges: [{ id: 'E1', case: 'empty', expect: 'fixed', proof }], universe: [{ id: 'U1', universe: 'test', event: 'work', proof }] };
const document = (c: unknown = contract) => ['Goal title', '- GoalId: 0123456789abcdef', '- RootIntent: test', '- GoalType: research', '', ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호'].flatMap(x => [`## ${x}`, '- [proof] content', '']), '## CONTRACT', '```yaml', JSON.stringify(c), '```'].join('\n');

test('the captain checks committed goals and refuses lint errors and conditions without scenes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'grid-goal-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); mkdirSync(join(repo, 'docs/goals'), { recursive: true });
    writeFileSync(join(repo, 'start'), 'start'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const file = join(repo, 'docs/goals/GOAL-CELL.md');
    const commit = (text: string) => { writeFileSync(file, text); git('add', '.'); git('commit', '-qm', 'goal'); return git('rev-parse', 'HEAD'); };
    const good = commit(document()); expect(checkAuthoredGoals(repo, base, good)).toBeNull();
    const noScene = commit(document({ ...contract, core: [{ ...contract.core[0], proof: { kind: 'test', ref: 'src/a.test.ts', status: 'exists' } }] }));
    expect(checkAuthoredGoals(repo, base, noScene)).toContain('every condition must name a scene');
    const omitted = commit(document().replace('## ACCEPTANCE CRITERIA\n- [proof] content', '## ACCEPTANCE CRITERIA\n- [proof] content\n- a second condition'));
    expect(checkAuthoredGoals(repo, base, omitted)).toContain('acceptance condition has no matching scene-backed contract row: a second condition');
    const prose = commit(document().replace('## ACCEPTANCE CRITERIA\n- [proof] content', '## ACCEPTANCE CRITERIA\n- [proof] content\nAnother condition.'));
    expect(checkAuthoredGoals(repo, base, prose)).toContain('every acceptance condition must be a single list item');
    const duplicate = commit(document().replace('## REQUIRED EVIDENCE', '## ACCEPTANCE CRITERIA\n- hidden condition\n\n## REQUIRED EVIDENCE'));
    expect(checkAuthoredGoals(repo, base, duplicate)).toContain('expected one acceptance criteria section');
    const bad = commit(document().replace('## PROBLEM', '## OTHER')); expect(checkAuthoredGoals(repo, base, bad)).toContain('goal check:');
    expect(checkAuthoredGoals(repo, 'missing-ref', bad)).toBe('could not list the written goals');
    writeFileSync(file, document()); expect(checkAuthoredGoals(repo, base, bad)).toContain('goal check:');
    mkdirSync(join(repo, 'other/goals'), { recursive: true });
    writeFileSync(join(repo, 'other/goals/draft.md'), 'not a goal'); git('add', '.'); git('commit', '-qm', 'another goal');
    expect(checkAuthoredGoals(repo, bad, git('rev-parse', 'HEAD'))).toContain('other/goals/draft.md: goal contract is missing or incomplete');
    const later = git('rev-parse', 'HEAD'); writeFileSync(join(repo, 'GOAL-draft.txt'), 'not a goal'); git('add', '.'); git('commit', '-qm', 'text goal');
    expect(checkAuthoredGoals(repo, later, git('rev-parse', 'HEAD'))).toContain('GOAL-draft.txt: goal contract is missing or incomplete');
    const textGoal = git('rev-parse', 'HEAD'); mkdirSync(join(repo, 'proposals'), { recursive: true });
    writeFileSync(join(repo, 'proposals/plan.md'), document().replace('## PROBLEM', '## OTHER')); git('add', '.'); git('commit', '-qm', 'unconventionally named goal');
    expect(checkAuthoredGoals(repo, textGoal, git('rev-parse', 'HEAD'))).toContain('proposals/plan.md: goal check:');
    const plan = git('rev-parse', 'HEAD'); writeFileSync(join(repo, 'proposals/manual.md'), `Example:\n\`\`\`\n${document()}\n\`\`\`\n`); git('add', '.'); git('commit', '-qm', 'manual');
    expect(checkAuthoredGoals(repo, plan, git('rev-parse', 'HEAD'))).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
