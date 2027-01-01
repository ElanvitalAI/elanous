import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyWritingStylePrompt, isDraftingRequest } from './apply.js';
import {
  deleteWritingStyleProfile,
  learnWritingStyle,
  readWritingStyleProfile,
  sanitizeWritingSamples,
  updateWritingStyleProfile,
  writingStylePath,
} from './learn.js';

const tempDirs: string[] = [];
function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ws-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('writing-style', () => {
  test('sanitizeWritingSamples excludes pasted text, code, secrets, and others names', () => {
    const { sentences, excluded } = sanitizeWritingSamples([
      '안녕 오늘 확인했어',
      'const a = 1;',
      '```ts\nconsole.log(1)\n```',
      '> quoted pasted line',
      'From: other@example.com',
      'sk-ant-api03-1234567890abcdef1234567890abcdef',
      '박영희님 확인 부탁',
    ], { otherNames: ['박영희'] });
    expect(sentences).toEqual(['안녕 오늘 확인했어']);
    expect(excluded).toBe(6);
  });

  test('learnWritingStyle returns «아직 부족해요» and writes no page when fewer than policy minSentences', async () => {
    const root = makeTempRoot();
    const res = await learnWritingStyle({
      scope: 'work',
      root,
      localSentences: ['안녕하세요 확인했습니다.', '감사합니다.'],
    });
    expect(res).toEqual({
      ok: false,
      reason: 'insufficient',
      message: '아직 부족해요',
      count: 2,
      required: 10,
    });
    expect(readWritingStyleProfile('work', root)).toBeNull();
  });

  test('separately stores editable work and private profiles with 3 examples and applies to mail/message/doc drafts', async () => {
    const root = makeTempRoot();
    const workSentences = Array.from({ length: 12 }, (_, i) => `안녕하세요. ${i + 1}번 안건 확인했습니다.`);
    const privateSentences = Array.from({ length: 12 }, (_, i) => `안녕 ${i + 1}번 바로 보자`);

    const w = await learnWritingStyle({ scope: 'work', root, localSentences: workSentences });
    const p = await learnWritingStyle({ scope: 'private', root, localSentences: privateSentences });
    expect(w.ok).toBe(true);
    expect(p.ok).toBe(true);
    if (!w.ok || !p.ok) return;
    expect(w.profile.examples.length).toBe(3);
    expect(p.profile.examples.length).toBe(3);

    expect(isDraftingRequest('이 메일에 답장 초안 써 줘')).toBe(true);
    expect(isDraftingRequest('친구한테 보낼 메시지 초안 써 줘')).toBe(true);
    expect(isDraftingRequest('회의 공지 문서 초안 작성해 줘')).toBe(true);

    const workPrompt = applyWritingStylePrompt('이 메일에 답장 초안 써 줘', { root });
    expect(workPrompt).toContain('[Writing Style Profile (work)');
    expect(workPrompt).toContain('never send without approval');

    const privatePrompt = applyWritingStylePrompt('친구한테 보낼 메시지 초안 써 줘', { root });
    expect(privatePrompt).toContain('[Writing Style Profile (private)');

    const edited = updateWritingStyleProfile('work', { enabled: false }, root);
    expect(edited?.enabled).toBe(false);
    expect(applyWritingStylePrompt('이 메일에 답장 초안 써 줘', { scope: 'work', root })).toBeUndefined();

    expect(deleteWritingStyleProfile('work', root)).toBe(true);
    expect(readWritingStyleProfile('work', root)).toBeNull();
  });

  test('readWritingStyleProfile throws «could not read» on malformed file instead of returning null', () => {
    const root = makeTempRoot();
    const path = writingStylePath('work', root);
    require('node:fs').mkdirSync(join(root, 'writing-style'), { recursive: true });
    writeFileSync(path, 'broken-not-frontmatter', 'utf8');
    expect(() => readWritingStyleProfile('work', root)).toThrow(/could not read writing style/);
  });
});
