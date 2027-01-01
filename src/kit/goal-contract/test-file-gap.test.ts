// GOAL-LINT-TEST-FILE scenes — the 12-10 free-signup goal (gen.py: newFiles without a test) vs the xs5 goal (gen_scale.py: with one).
import { expect, test } from 'bun:test';
import { declaredGoalPaths, testFileGap, withTestFile } from './test-file-gap.js';

const FREE_SIGNUP = [
  '[OP] MEMBER-ENTITLEMENT-SYNC — 회원 플랜 → 기기',
  '## SCQA',
  'S. src/members/tier-store.ts 는 ~/.elanous/member-tier.json 을 읽는 등급 원천인데 이 파일을 쓰는 코드가 0.',
  '## 바꿀 파일',
  'newFiles(신설 · 저장소에 아직 없음): src/members/entitlement-sync.ts · src/ux-sim/sim-world/supervisors/member-entitlement-sync.ts · src/ux-sim/worlds/packs/supervisors/member-entitlement-sync.yaml · src/ux-sim/worlds/expect/supervisors/member-entitlement-sync.json',
  '## 완료 조건',
  '- `eln sim run supervisors/MEMBER-ENTITLEMENT-SYNC --cell` GREEN',
].join('\n');

test('12-10 free-signup scene: code newFiles without a *.test.* file → finding (names the code files)', () => {
  expect(declaredGoalPaths(FREE_SIGNUP)).toEqual([
    'src/members/entitlement-sync.ts', 'src/ux-sim/sim-world/supervisors/member-entitlement-sync.ts',
    'src/ux-sim/worlds/packs/supervisors/member-entitlement-sync.yaml', 'src/ux-sim/worlds/expect/supervisors/member-entitlement-sync.json',
  ]);                                                                    // the SCQA mention of tier-store.ts is context, not a change
  const gap = testFileGap(FREE_SIGNUP, []);
  expect(gap).toContain('no *.test.* file');
  expect(gap).toContain('src/members/entitlement-sync.ts');
});

test('xs5 scene: the same goal with the test file in newFiles (or in files) passes', () => {
  expect(testFileGap(FREE_SIGNUP.replace('src/members/entitlement-sync.ts ·', 'src/members/entitlement-sync.ts · src/members/entitlement-sync.test.ts ·'))).toBeNull();
  expect(testFileGap(FREE_SIGNUP, ['src/members/entitlement-sync.test.ts'])).toBeNull();
});

test('files only: apps code without a test → finding · docs / graphs / scripts-only goals → no finding', () => {
  expect(testFileGap('fix it', ['apps/desktop/src/main.tsx'])).toContain('apps/desktop/src/main.tsx');
  expect(testFileGap('docs', ['docs/manual/MANUAL-x.md', 'graphs/policies/x.yaml'])).toBeNull();
  expect(testFileGap('types', ['src/x/types.d.ts'])).toBeNull();
  expect(testFileGap('no files declared at all', [])).toBeNull();
});

test('a «## 바꿀 파일» section without the newFiles word still counts', () => {
  const doc = FREE_SIGNUP.replace('newFiles(신설 · 저장소에 아직 없음): ', '- ');
  expect(declaredGoalPaths(doc)).toContain('src/members/entitlement-sync.ts');
  expect(testFileGap(doc)).toContain('no *.test.* file');
});

test('scenes only passes by its files, not by its words; other code of the simulator does not', () => {
  const scene = 'src/ux-sim/sim-world/fleet/a.ts';
  expect(testFileGap('fix', [scene, 'src/ux-sim/worlds/packs/fleet/a.yaml', 'graphs/policies/x.yaml'])).toBeNull();
  expect(testFileGap('scenes only', [scene, 'src/x/a.ts'])).toContain('src/x/a.ts');
  expect(testFileGap('fix', ['src/ux-sim/simkit/a.ts'])).toContain('src/ux-sim/simkit/a.ts');
});

test('the test file stands before the contract, beside the first product file; a goal that has one stays as it is', () => {
  const got = withTestFile('Do it\n\n## CONTRACT\nyaml', ['src/ux-sim/sim-world/fleet/a.ts', 'src/x/a.tsx']);
  expect(got?.file).toBe('src/x/a.test.tsx');
  expect(got!.goal.indexOf('newFiles: src/x/a.test.tsx')).toBeLessThan(got!.goal.indexOf('## CONTRACT'));
  expect(testFileGap(got!.goal, [])).toBeNull();
  expect(withTestFile('Do it', ['src/x/a.ts', 'src/x/b.test.ts'])).toBeNull();
  expect(withTestFile('Do it', ['docs/a.md'])).toBeNull();
});
