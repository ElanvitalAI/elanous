/**
 * Markdown render config contract — `MARKDOWN_REMARK_PLUGINS` export
 * shape lock. ChatMessage uses this plugin set for ReactMarkdown, so plugin
 * changes surface here.
 */

import { describe, expect, it } from 'bun:test';
import remarkGfm from 'remark-gfm';

import { MARKDOWN_REMARK_PLUGINS, remarkCjkStrong } from './markdown-render';

describe('MARKDOWN_REMARK_PLUGINS', () => {
  it('exports an array (consumed as ReactMarkdown remarkPlugins prop)', () => {
    expect(Array.isArray(MARKDOWN_REMARK_PLUGINS)).toBe(true);
  });

  it('contains remark-gfm — table / strikethrough / autolink / task list 지원', () => {
    expect(MARKDOWN_REMARK_PLUGINS).toContainEqual([remarkGfm, { singleTilde: false }]);
  });

  it('is non-empty (consumer ReactMarkdown 이 빈 array 도 받지만 의도적 shape)', () => {
    expect(MARKDOWN_REMARK_PLUGINS.length).toBeGreaterThan(0);
  });
});

describe('remarkCjkStrong — Korean bold the parser left literal (CUSTOMER-A-REHEARSAL-1208)', () => {
  const run = (children: unknown[]) => {
    const tree = { type: 'root', children: [{ type: 'paragraph', children }] } as never;
    (remarkCjkStrong() as (t: never) => void)(tree);
    return (tree as { children: Array<{ children: unknown[] }> }).children[0]!.children;
  };

  it('turns a literal **…** before a particle into strong, keeping the text around it', () => {
    expect(run([{ type: 'text', value: '과제는 **4개(RB-A·RB-D)**입니다.' }])).toEqual([
      { type: 'text', value: '과제는 ' },
      { type: 'strong', children: [{ type: 'text', value: '4개(RB-A·RB-D)' }] },
      { type: 'text', value: '입니다.' },
    ]);
  });

  it('leaves inline code, lone asterisks and spaced stars alone', () => {
    const code = { type: 'inlineCode', value: '**코드**' };
    expect(run([code])).toEqual([code]);
    expect(run([{ type: 'text', value: '2 ** 3 and a ** b' }])).toEqual([{ type: 'text', value: '2 ** 3 and a ** b' }]);
  });

  it('is in the shared plugin set', () => {
    expect(MARKDOWN_REMARK_PLUGINS).toContain(remarkCjkStrong);
  });
});
