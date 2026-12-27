import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorSource, reviewAuthors, authorRatioLine } from './author.js';
import { loadReviewMixPolicy } from './index.js';

test('missing lease and receipt remains unknown despite branch and commit hints', () => {
  const root = mkdtempSync(join(tmpdir(), 'author-evidence-'));
  try {
    const src = authorSource(JSON.stringify({ body: '칸: OPS-71', headRefName: 'hand-agy-1/codex-fix', commits: [{ messageHeadline: 'Co-Authored-By: Codex <noreply@openai.com>' }] }));
    const authors = reviewAuthors(root, 71, src, loadReviewMixPolicy());
    expect(authors).toEqual([]);
    expect(authorRatioLine([authors])).toBe('Author unknown ratio: 1/1 (100.0%)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
