// VaultMarkdown — ```mermaid 펜스는 «코드 상자»가 아니라 MermaidDiagram 으로 간다 (2026-10-08).
// renderToStaticMarkup 은 effect 를 안 돌리므로 MermaidDiagram 은 «그리는 중» 자리(소스 보존)로 찍힌다 —
// 여기서 재는 것은 «배선»이다(실제 SVG 는 브라우저 실물 확인 몫).

import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { safeAddress } from './MarkdownText';
import { MarkdownView, mermaidSourceFromPre, ownAddress } from './MarkdownView';
import { isDarkColorScheme, mermaidCardClassName } from '../vault/MermaidDiagram';

const MERMAID_NOTE = ['# 노트', '', '```mermaid', 'graph TD', '  A[시작] --> B[끝]', '```', ''].join('\n');

describe('MarkdownView mermaid 배선', () => {
  test('```mermaid 펜스는 MermaidDiagram 자리로 렌더된다(일반 <pre> 상자 아님)', () => {
    const html = renderToStaticMarkup(<MarkdownView markdown={MERMAID_NOTE} />);
    expect(html).toContain('data-elanous-mermaid="loading"');
    expect(html).toContain('language-mermaid');
    expect(html).toContain('A[시작] --&gt; B[끝]');
    // 바깥 코드 상자(<pre class="my-3 ...">)에 갇히지 않는다
    expect(html).not.toContain('<pre class="my-3');
  });

  test('노트 안 init 지시는 MermaidDiagram 소스로 그대로 전달된다', () => {
    const directive = "%%{init: {theme: 'forest'}}%%";
    const html = renderToStaticMarkup(<MarkdownView markdown={`\`\`\`mermaid\n${directive}\ngraph TD\nA-->B\n\`\`\``} />);
    expect(html).toContain(directive.replaceAll("'", '&#x27;'));
    expect(html).toContain('data-elanous-mermaid="loading"');
  });

  test('다른 언어 펜스·인라인 코드는 그대로다', () => {
    const md = ['```ts', 'const a = 1;', '```', '', '인라인 `mermaid` 글자'].join('\n');
    const html = renderToStaticMarkup(<MarkdownView markdown={md} />);
    expect(html).toContain('<pre class="my-3');
    expect(html).toContain('language-ts');
    expect(html).not.toContain('data-elanous-mermaid');
  });

  test('mermaidSourceFromPre — 끝 개행만 떼고 소스를 그대로 낸다', () => {
    const node = {
      type: 'element',
      tagName: 'pre',
      children: [{
        type: 'element',
        tagName: 'code',
        properties: { className: ['language-mermaid'] },
        children: [{ type: 'text', value: 'sequenceDiagram\n  A->>B: hi\n' }],
      }],
    };
    expect(mermaidSourceFromPre(node)).toBe('sequenceDiagram\n  A->>B: hi');
    expect(mermaidSourceFromPre({ ...node, children: [{ ...node.children[0], properties: { className: ['language-js'] } }] })).toBeNull();
    expect(mermaidSourceFromPre(undefined)).toBeNull();
  });

  test('다크 화면에서 밝은 Mermaid 테마는 도식 카드만 밝게 만든다', () => {
    expect(mermaidCardClassName(true, 'default')).toContain('bg-white');
    expect(mermaidCardClassName(true, 'forest')).toContain('bg-white');
    expect(mermaidCardClassName(true, 'dark')).not.toContain('bg-white');
    expect(mermaidCardClassName(false, 'default')).not.toContain('bg-white');
  });

  test('isDarkColorScheme — 테마의 color-scheme 첫 값으로 가른다', () => {
    expect(isDarkColorScheme('dark')).toBe(true);
    expect(isDarkColorScheme('dark light')).toBe(true);
    expect(isDarkColorScheme('light')).toBe(false);
    expect(isDarkColorScheme('normal')).toBe(false);
    expect(isDarkColorScheme('')).toBe(false);
    expect(isDarkColorScheme(undefined)).toBe(false);
  });
});

describe('MarkdownView [[wikilink]] (DESKTOP-NOTE-MARKDOWN-PREVIEW)', () => {
  test('a [[link]] is a button (its wikilink: href survives the URL filter); unsafe schemes are still dropped', async () => {
    const markdownUrl = (url: string) => safeAddress(url, ownAddress);
    expect(markdownUrl('wikilink:Other%20note')).toBe('wikilink:Other%20note');
    expect(markdownUrl('javascript:alert(1)')).toBe('');
    expect(markdownUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('');
    expect(renderToStaticMarkup(<MarkdownView markdown="![Capture](data:image/png;base64,YWJj)" />)).toContain('src="data:image/png;base64,YWJj"');
    expect(markdownUrl('https://x.test/a')).toBe('https://x.test/a');
    const html = renderToStaticMarkup(<MarkdownView markdown="See [[Other note]]." />);
    expect(html).toMatch(/<button[^>]*>Other note<\/button>/);
    expect(html).not.toContain('href=""');
  });

  test('split plugins render a callout and wiki link while plain Markdown stays plain', () => {
    const html = renderToStaticMarkup(<MarkdownView markdown={'> [!note] Plan\n> Review the draft.\n\nSee [[Other note]].'} />);
    expect(html).toContain('callout-title note');
    expect(html).toContain('Review the draft.');
    expect(html).toMatch(/<button[^>]*>Other note<\/button>/);

    const plain = renderToStaticMarkup(<MarkdownView markdown="A **plain** note." />);
    expect(plain).toContain('A <strong>plain</strong> note.');
    expect(plain).not.toContain('callout-title');
    expect(plain).not.toContain('<button');
  });
});
