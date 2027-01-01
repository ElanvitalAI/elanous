import { expect, test } from 'bun:test';
import JSZip from 'jszip';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractDocx } from '../src/extractors.js';

const main = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Payment </w:t></w:r><w:commentRangeEnd w:id="0"/><w:del w:author="A" w:date="2026-01-01"><w:r><w:delText>old</w:delText></w:r></w:del><w:ins w:author="A" w:date="2026-01-01"><w:r><w:t>new</w:t></w:r></w:ins></w:p></w:body></w:document>`;
const comments = `<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Reviewer" w:date="2026-01-02"><w:p><w:r><w:t>Check this.</w:t></w:r></w:p></w:comment></w:comments>`;

async function doc(contents: string, commentXml?: string) {
  const root = await mkdtemp(join(tmpdir(), 'docx-review-'));
  const path = join(root, 'contract.docx');
  const zip = new JSZip();
  zip.file('word/document.xml', contents);
  if (commentXml) zip.file('word/comments.xml', commentXml);
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return { path, before: await readFile(path) };
}

test('extractDocx appends review details and does not modify the source', async () => {
  const fixture = await doc(main, comments);
  const result = await extractDocx(fixture.path);
  expect(result.text).toContain('Payment new');
  expect(result.text).toContain('Changed by A');
  expect(result.text).toContain('old "old"; new "new"');
  expect(result.text).toContain('Comment by Reviewer');
  expect(result.text).toContain('anchored text "Payment "');
  expect((await readFile(fixture.path)).equals(fixture.before)).toBe(true);
});

test('plain docx output remains Mammoth output without a review suffix', async () => {
  const fixture = await doc(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Plain text.</w:t></w:r></w:p></w:body></w:document>`);
  const result = await extractDocx(fixture.path);
  expect(result.text).toBe('Plain text.\n\n');
  expect((await readFile(fixture.path)).equals(fixture.before)).toBe(true);
});
