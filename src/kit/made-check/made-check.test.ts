import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMadeArtifactPath, readMadeFile, readMadePage } from './index.js';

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

test('artifacts are made only when their kind can be opened, including empty and corrupt edges', () => {
  const file = (name: string, bytes: string | Buffer) => { const path = join(dir, name); writeFileSync(path, bytes); return path; };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  expect(readMadeFile(file('picture.png', png))?.state).toBe('filled');
  expect(readMadeFile(file('model.gltf', JSON.stringify({ asset: { version: '2.0' }, meshes: [] })))?.state).toBe('filled');
  expect(readMadeFile(file('script.js', 'const answer = 42;'))?.state).toBe('filled');
  const executable = file('tool', '#!/bin/sh\nprintf ok'); chmodSync(executable, 0o755);
  expect(readMadeFile(executable)?.state).toBe('filled');
  expect(readMadeFile(file('empty.png', Buffer.alloc(0)))?.state).toBe('empty');
  expect(readMadeFile(file('broken.png', 'not an image'))).toBeNull();
  expect(readMadeFile(join(dir, 'missing.py'))).toBeNull();
});

test('«could not open» is never said of a good file', () => {
  const file = (name: string, bytes: string | Buffer, mode = 0o644) => { const path = join(dir, name); writeFileSync(path, bytes); chmodSync(path, mode); return path; };
  const accused = (path: string) => { const page = readMadeFile(path); return (!page || page.state === 'empty') && isMadeArtifactPath(path); };
  const stl = Buffer.alloc(84 + 50); stl.writeUInt32LE(1, 80);
  for (const path of [
    file('large.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2_100_000)])), // larger than what is read
    file('report.docx', 'PK word', 0o777), file('LICENSE', 'MIT', 0o777), // on a Windows folder every file carries the executable bit
    file('logo.svg', '<?xml version="1.0"?>\n<!-- made here -->\n<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>\n'),
    file('part.stl', stl), file('photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9, 7, 7])), file('room.blend', Buffer.from(Bun.gzipSync(Buffer.from('BLENDER-v300 data')))),
    file('scene.blend', Bun.zstdCompressSync(Buffer.from('BLENDER-v400 data'))), file('weights.bin', 'data'), file('App.js', 'export default () => <p>hello</p>;'),
  ]) expect([path, accused(path)]).toEqual([path, false]);
  for (const path of [file('text.png', 'not an image'), file('cut.ts', 'const a = ('), file('cut.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2])), file('cut.blend', Buffer.from([0x1f, 0x8b, 8, 0])), file('zip.glb', Buffer.from(Bun.gzipSync(Buffer.from('BLENDER')))),
    file('tool-empty', '', 0o755), file('tool-broken', 'printf', 0o755), join(dir, 'gone.png')]) expect([path, accused(path)]).toEqual([path, true]);
});
