import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const notes = readFileSync(new URL('./knowhow.md', import.meta.url), 'utf8');

test('records observed PR evidence without inventing a refusal or failing checks', () => {
  expect(notes).toContain('gh pr view 43007 --comments | tail -120');
  expect(notes).toContain("no checks reported on the 'capsule/5890350f-8b0' branch");
  expect(notes).toContain('The refusal reason and failing checks therefore cannot be identified');
  expect(notes).toContain('"mergeStateStatus":"DIRTY"');
  expect(notes).toContain('not a recorded landing-train refusal');
});

test('preserves existing landing guidance', () => {
  expect(notes).toContain('같은 핫파일을 건드리는 PR 은 한 번에 하나씩 착지 줄에 올린다(직렬).');
  expect(notes).toContain('stale base 는 main 병합 뒤 pregate 를 다시 받아야 영수가 유효하다(자기 diff 가 같으면 영수 유지).');
});
