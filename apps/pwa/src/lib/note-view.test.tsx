// DESKTOP-NOTE-MARKDOWN-PREVIEW — an Obsidian-style note goes through the ONE renderer (VaultMarkdown) the way the
// note view feeds it (noteBodyForView + noteImageSrc): headings and tables are elements, no literal «#», frontmatter is
// hidden, ```mermaid is a diagram, [[links]] are links, ![[pictures]] load from the note's folder. Expected values are
// literals (independent of the product code).

import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { VaultMarkdown } from '@/components/vault/VaultMarkdown';
import { isExternalSrc, noteBodyForView, noteImageSrc, noteViewTarget, obsidianEmbedsToMarkdown } from './note-view';

const PICS = ['png', 'jpg', 'svg'];

const OBSIDIAN_NOTE = [
  '---',
  'tags: [plan, q4]',
  'created: 2026-12-04',
  '---',
  '# Launch plan',
  '',
  '## Budget',
  '',
  '| Item | Cost |',
  '| --- | --- |',
  '| Ads | 300 |',
  '',
  'See [[Other note]] and [[Projects/Roadmap|the roadmap]].',
  '',
  '```mermaid',
  'graph TD',
  '  A[Start] --> B[Ship]',
  '```',
  '',
  '![[image.png]]',
  '',
  '![chart](<pics/chart one.svg>)',
  '',
].join('\n');

describe('note view — Obsidian embeds made plain', () => {
  test('a picture embed becomes an image, a note embed a link; aliases and sizes handled', () => {
    expect(obsidianEmbedsToMarkdown('![[image.png]]', PICS)).toBe('![image.png](<image.png>)');
    expect(obsidianEmbedsToMarkdown('![[pics/a b.png|300]]', PICS)).toBe('![a b.png](<pics/a b.png>)');
    expect(obsidianEmbedsToMarkdown('![[a.JPG|A sunset]]', PICS)).toBe('![A sunset](<a.JPG>)');
    expect(obsidianEmbedsToMarkdown('![[Other note]]', PICS)).toBe('[[Other note]]');
    expect(obsidianEmbedsToMarkdown('![[Other note#Part|see]]', PICS)).toBe('[[Other note#Part|see]]');
  });

  test('code stays as written (fences and inline)', () => {
    const fenced = ['```', '![[image.png]]', '```', '~~~md', '![[x.png]]', '~~~', 'after ![[y.png]]'].join('\n');
    expect(obsidianEmbedsToMarkdown(fenced, PICS)).toBe(['```', '![[image.png]]', '```', '~~~md', '![[x.png]]', '~~~', 'after ![y.png](<y.png>)'].join('\n'));
    expect(obsidianEmbedsToMarkdown('write `![[image.png]]` to embed ![[image.png]]', PICS)).toBe('write `![[image.png]]` to embed ![image.png](<image.png>)');
  });

  test('frontmatter is hidden; CRLF notes too', () => {
    expect(noteBodyForView('---\r\ntitle: x\r\n---\r\n# Hi\r\n', PICS)).toBe('# Hi\n');
    expect(noteBodyForView('# No frontmatter\n', PICS)).toBe('# No frontmatter\n');
  });

  test('pictures of the note load from its folder; web pictures as written', () => {
    expect(noteImageSrc('/p', 'Notes/a.md', 'image.png')).toBe('/v1/desktop/notes/asset?folder=%2Fp&from=Notes%2Fa.md&ref=image.png');
    expect(noteImageSrc('/p', 'a.md', 'https://x.test/a.png')).toBe('https://x.test/a.png');
    expect(noteImageSrc('/p', 'a.md', 'data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(isExternalSrc('//cdn.test/a.png')).toBe(true);
    expect(isExternalSrc('pics/a.png')).toBe(false);
  });

  test('the query names the folder and the note', () => {
    expect(noteViewTarget('?folder=%2FUsers%2Fme%2Fproj&path=docs%2Fa.md&embed=desktop')).toEqual({ folder: '/Users/me/proj', path: 'docs/a.md' });
    expect(noteViewTarget('?folder=%2Fx')).toBeNull();
  });
});

describe('note view — the scene: an Obsidian note renders as HTML, not raw text', () => {
  const html = renderToStaticMarkup(
    <VaultMarkdown markdown={noteBodyForView(OBSIDIAN_NOTE, PICS)} imageSrc={(src) => noteImageSrc('/proj', 'Notes/Launch plan.md', src)} />,
  );

  test('headings and a table are elements; no literal «#» or table pipes; frontmatter hidden', () => {
    expect(html).toMatch(/<h1[^>]*>Launch plan<\/h1>/);
    expect(html).toMatch(/<h2[^>]*>Budget<\/h2>/);
    expect(html).toContain('<table');
    expect(html).toMatch(/<td[^>]*>Ads<\/td>/);
    expect(html).not.toContain('# Launch plan');
    expect(html).not.toContain('| Item |');
    expect(html).not.toContain('tags: [plan, q4]');
    expect(html).not.toContain('created: 2026-12-04');
  });

  test('[[links]] are clickable links, mermaid is a diagram, pictures come from the folder', () => {
    expect(html).toMatch(/<button[^>]*>Other note<\/button>/);
    expect(html).toMatch(/<button[^>]*>the roadmap<\/button>/);
    expect(html).not.toContain('[[Other note]]');
    expect(html).toContain('data-elanous-mermaid="loading"');
    expect(html).toContain('src="/v1/desktop/notes/asset?folder=%2Fproj&amp;from=Notes%2FLaunch+plan.md&amp;ref=image.png"');
    expect(html).toContain('src="/v1/desktop/notes/asset?folder=%2Fproj&amp;from=Notes%2FLaunch+plan.md&amp;ref=pics%2Fchart%2520one.svg"');
    expect(html).not.toContain('![[image.png]]');
  });
});
