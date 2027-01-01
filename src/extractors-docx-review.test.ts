import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { extractDocxReview } from './extractors-docx-review.js';

test('review separates non-neighbouring edits, decodes authors and counts formatting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'word-review-'));
  try {
    const zip = new JSZip();
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:r><w:t>Opening </w:t></w:r><w:del w:author="A &amp; B" w:date="today"><w:r><w:delText>old</w:delText></w:r></w:del><w:ins w:author="A &amp; B" w:date="today"><w:r><w:t>new</w:t></w:r></w:ins><w:r><w:t> intervening </w:t></w:r><w:ins w:author="A &amp; B" w:date="today"><w:r><w:t>later</w:t></w:r></w:ins><w:r><w:rPr><w:rPrChange w:id="1" w:author="A"/></w:rPr><w:t> text</w:t></w:r></w:p>
    </w:body></w:document>`);
    const path = join(dir, 'test.docx');
    await writeFile(path, await zip.generateAsync({ type: 'nodebuffer' }));
    const review = await extractDocxReview(path);
    expect(review).toContain('Changed by A & B');
    expect(review).toContain('old "old"; new "new"');
    expect(review).toContain('old "(none)"; new "later"');
    expect(review).toContain('Formatting-only changes: 1');
    expect(review).not.toContain('newlater');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
