// ENT-SPACE-HOME — focused coverage for the copilot entry shared by the PWA page (GoalDraftCard), the daemon
// door and the sim scene. The import specifier './copilot-view' stays extensionless so the PWA bundler can
// resolve it; this file pins the entry's exported contracts with independent literals.
import { describe, expect, test } from 'bun:test';
import type { CopilotCheck } from './events.js';
import { acceptedChecks, checkLabel, defaultEntryProject, entryAsks, unsafePath } from './entry.js';
import { changesADrawing, draftDoneWhen, isQuestionLine, noFolderWorld } from './entry-draft.js';
import { loadCopilotPolicy } from './goal.js';
import { saidWith } from '../share/shared-thing.js';

describe('entryAsks', () => {
  test('a conversation without a project asks one project question; one with a project asks none', () => {
    expect(entryAsks(null)).toEqual({ project: true, questions: 1 });
    expect(entryAsks(undefined)).toEqual({ project: true, questions: 1 });
    expect(entryAsks('proj-1')).toEqual({ project: false, questions: 0 });
  });
});

describe('unsafePath', () => {
  test('absolute paths and traversal segments are unsafe; a plain relative path is not', () => {
    expect(unsafePath('/etc/passwd')).toBe(true);
    expect(unsafePath('docs/../secret')).toBe(true);
    expect(unsafePath('docs\\..\\secret')).toBe(true);
    expect(unsafePath('docs/guide.md')).toBe(false);
  });
});

describe('defaultEntryProject', () => {
  test('picks the most recently touched project that has a folder; without one the answer is null', () => {
    expect(defaultEntryProject([
      { id: 'p-old', name: 'Old', primaryFolder: 'docs', updatedAt: '2026-01-01T00:00:00Z' },
      { id: 'p-new', name: 'New', primaryFolder: 'apps/web', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'p-no-folder', name: 'Bare', primaryFolder: null, updatedAt: '2026-12-05T00:00:00Z' },
    ])).toEqual({ id: 'p-new', name: 'New', primaryFolder: 'apps/web', updatedAt: '2026-12-01T00:00:00Z' });
    expect(defaultEntryProject([{ id: 'p-bare', name: 'Bare' }])).toBe(null);
    expect(defaultEntryProject([])).toBe(null);
  });
});

describe('acceptedChecks', () => {
  const draft: readonly CopilotCheck[] = [
    { id: 'file-1', kind: 'file', path: 'docs/plan.md' },
    { id: 'judge-1', kind: 'judge', question: 'Does the plan read well?', paths: ['docs/plan.md'] },
  ];

  test('removing a draft check keeps the rest in order', () => {
    expect(acceptedChecks(draft, ['file-1'], [])).toEqual([
      { id: 'judge-1', kind: 'judge', question: 'Does the plan read well?', paths: ['docs/plan.md'] },
    ]);
  });

  test('an added line becomes a judge check over the draft files and keeps ids unique', () => {
    const out = acceptedChecks(draft, [], ['Is the plan short?']);
    expect(out?.length).toBe(3);
    expect(out?.at(-1)).toEqual({ id: 'added-1', kind: 'judge', question: 'Is the plan short?', paths: ['docs/plan.md'] });
  });

  test('an added line whose id clashes with a kept check grows a tail', () => {
    const withClash: readonly CopilotCheck[] = [...draft, { id: 'added-1', kind: 'file', path: 'x.md' }];
    expect(acceptedChecks(withClash, [], ['Extra?'])?.at(-1)?.id).toBe('added-1x');
  });

  test('an added line with no readable file in the draft is not addable', () => {
    expect(acceptedChecks([{ id: 'cmd-1', kind: 'command', argv: ['bun', 'test'] }], [], ['Extra?'])).toBe(null);
  });

  test('removing every check leaves nothing to accept', () => {
    expect(acceptedChecks(draft, ['file-1', 'judge-1'], [])).toBe(null);
  });
});

describe('checkLabel', () => {
  test('re-exports the one wording the draft and the run done-when list share', () => {
    expect(checkLabel({ id: 'f1', kind: 'file', path: 'docs/plan.md' })).toBe('docs/plan.md exists');
    expect(checkLabel({ id: 'f2', kind: 'file', path: 'docs/plan.md', contains: 'done-when' })).toBe('docs/plan.md contains «done-when»');
    expect(checkLabel({ id: 'c1', kind: 'command', argv: ['bun', 'test'] })).toBe('`bun test` succeeds');
    expect(checkLabel({ id: 'j1', kind: 'judge', question: 'Is it done?', paths: [] })).toBe('Is it done?');
  });
});

// CUSTOMER-A-REHEARSAL-1208 D9 — questions skip the goal draft; work requests still draft.
test('isQuestionLine: questions yes · requests no', () => {
  for (const q of ['로봇사업부 과제 몇 개야?', '지연된 과제는 뭐야', '이번 주 예산 얼마야？', 'How many tasks are delayed?', 'what changed this week', '담당자가 누구지']) expect(isQuestionLine(q)).toBe(true);
  for (const r of ['주간 R&D 취합으로 이번 주 보고 패키지 만들어줘', '어떻게 하면 좋을지 계획 세워줘', '이 폴더 정리해줘', '매주 월요일 8시에 걸어줘', 'Build a landing page for the demo']) expect(isQuestionLine(r)).toBe(false);
});

describe('a change to a drawing', () => {
  const policy = loadCopilotPolicy(), own = () => [{ id: 'b1', title: 'Spring cover' }], shared = [{ id: 'b1', title: 'Spring cover' }];
  test('is a chat line when the drawing is named or shared in the line; no brain is asked', async () => {
    for (const line of ['Spring cover 제목을 더 크게 해 줘', 'Make the title of Spring cover bigger']) expect(changesADrawing(line, policy, [], own)).toBe(true);
    let asked = 0;
    const line = saidWith('제목을 더 크게 바꿔 줘', [{ kind: 'design', title: 'Spring cover', href: '/design/studio?board=b1' }]);
    const answer = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { asked += 1; return '{}'; } });
    expect([answer, asked]).toEqual([{ kind: 'chat', why: 'a change to a drawing' }, 0]);
  });
  test('other work with it stays with the brain', () => {
    expect(changesADrawing('Spring cover 로 홈페이지 만들어 줘', policy, [], own)).toBe(false);
    expect(changesADrawing('매주 월요일 9시에 Spring cover 제목을 바꿔 줘', policy, [], own)).toBe(false);
    expect(changesADrawing('제목을 더 크게 바꿔 줘', policy, [], own)).toBe(false);
    expect(changesADrawing('제목을 더 크게 바꿔 줘', policy, shared, own)).toBe(true);
  });
});
