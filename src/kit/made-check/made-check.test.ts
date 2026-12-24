import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMadeFile, readMadePage } from './index.js';

const dir = mkdtempSync(join(tmpdir(), 'made-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bakery = '<!doctype html><html><head><title>빵집</title><style>p{color:red}</style></head><body><h1>동네 빵집</h1><p>매일 아침 여섯 시에 첫 빵이 나옵니다. 밀가루와 물, 소금, 그리고 시간만 씁니다.</p><ul><li>식빵</li><li>단팥빵</li></ul><p>영업시간은 오전 일곱 시부터 오후 여덟 시까지, 월요일은 쉽니다. 골목 끝 파란 문입니다.</p></body></html>';

test('a page with content is filled; a title with form fields, a long script or a hidden comment is a frame', () => {
  expect(readMadePage(bakery).state).toBe('filled');
  for (const frame of [
    '<h1>eln app</h1><textarea placeholder="텍스트를 입력하세요"></textarea><button>실행</button><output></output>',
    `<h1>eln app</h1><script>${'const words = "글";'.repeat(50)}</script>`,
    `<h1>eln app</h1><!-- ${'나중에 채울 글 '.repeat(50)} -->`,
    `<h1>eln app</h1>${'<p> </p>'.repeat(20)}`,
    ...['hidden', 'style="display: none"', 'class="x" style="color:red;visibility:hidden"'].map((how) => `<h1>eln app</h1>${`<p ${how}>매일 아침 굽는 빵을 소개합니다. 매일 아침 굽는 빵을 소개합니다.</p>`.repeat(4)}`),
  ]) expect(readMadePage(frame).state).toBe('frame');
  expect(readMadePage(' \n').state).toBe('empty');
});

test('files: an empty file is empty, another kind of file is not judged, a missing one is nothing, a page drawn by its script is not judged', () => {
  const file = (name: string, text: string) => { const path = join(dir, name); writeFileSync(path, text); return path; };
  expect(readMadeFile(file('a.html', bakery))?.state).toBe('filled');
  expect(readMadeFile(file('b.txt', ''))?.state).toBe('empty');
  expect(readMadeFile(file('c.txt', 'x'))).toBeNull();
  expect(readMadeFile(join(dir, 'none.html'))).toBeNull();
  expect(readMadeFile(file('d.html', '<div id="root"></div><script type="module" src="/main.js"></script>'))).toBeNull();
});
