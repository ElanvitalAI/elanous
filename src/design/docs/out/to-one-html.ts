import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { DocNode } from './doc-tree.js';
import type { MarkdownDocument } from './to-one-markdown.js';

const escape = (s: unknown): string => String(s ?? '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
const value = (n: DocNode, key: string) => typeof n[key] === 'string' ? n[key] as string : '';

/** Render all diagrams in an isolated browser: source is data, and all network is blocked. */
async function diagramsOf(documents: readonly MarkdownDocument[]): Promise<Map<DocNode, string>> {
  const diagrams: DocNode[] = [];
  const visit = (node: DocNode) => { if (node.type === 'diagram') diagrams.push(node); node.children?.forEach(visit); };
  documents.forEach(d => d.tree.children.forEach(visit));
  if (!diagrams.length) return new Map();
  if (diagrams.some(d => d.sourceKind !== 'mermaid')) throw new Error('Only Mermaid diagrams can be rendered offline');
  // Keep the optional browser renderer out of Bun's server bundle; load it only for Mermaid output.
  const { chromium } = await import(['playwright', 'core'].join('-')) as typeof import('playwright-core');
  const require = createRequire(import.meta.url);
  const script = await readFile(require.resolve('mermaid/dist/mermaid.min.js'), 'utf8');
  const localChrome = process.env.CHROME_PATH ?? (existsSync(chromium.executablePath()) ? undefined : ['/usr/bin/chromium', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find(existsSync));
  // Chromium's Unix-domain socket has a short path limit; long application TMPDIRs break startup.
  const env = { ...process.env, ...(process.platform !== 'win32' && existsSync('/tmp') ? { TMPDIR: '/tmp' } : {}) } as Record<string, string>;
  const browser = await chromium.launch({ headless: true, env, ...(localChrome ? { executablePath: localChrome } : {}) });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: script });
    const result = new Map<DocNode, string>();
    for (const [index, diagram] of diagrams.entries()) {
      const svg = await page.evaluate(async ({ source, index }) => {
        const mermaid = (globalThis as unknown as { mermaid: { initialize(o: unknown): void; render(id: string, source: string): Promise<{ svg: string }> } }).mermaid;
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', flowchart: { htmlLabels: false } });
        const rendered = await mermaid.render(`diagram-${index}`, source);
        const template = document.createElement('template');
        template.innerHTML = rendered.svg;
        const svg = template.content.querySelector('svg');
        if (!svg) throw new Error('Mermaid did not produce SVG');
        for (const el of [svg, ...svg.querySelectorAll('*')]) {
          if (['script', 'foreignobject', 'iframe', 'image', 'a', 'use', 'animate', 'animatetransform', 'set'].includes(el.localName.toLowerCase())) { el.remove(); continue; }
          for (const attribute of [...el.attributes]) {
            const name = attribute.name.toLowerCase(), val = attribute.value;
            if (name.startsWith('on') || name === 'href' || name.endsWith(':href') || name === 'xmlns' || name.startsWith('xmlns:') || /(?:https?:|data:|javascript:|@import|expression\s*\()/iu.test(val) || /url\(\s*['"]?(?!#)/iu.test(val)) el.removeAttribute(attribute.name);
          }
          if (el.localName.toLowerCase() === 'style' && /(?:https?:|data:|javascript:|@import|expression\s*\(|url\(\s*['"]?(?!#))/iu.test(el.textContent ?? '')) el.remove();
        }
        return svg.outerHTML;
      }, { source: value(diagram, 'source'), index });
      result.set(diagram, svg);
    }
    return result;
  } finally { await browser.close(); }
}

/** One inert, self-contained page; external links and pictures are not loaded. */
export async function toOneHtml(title: string, documents: readonly MarkdownDocument[]): Promise<string> {
  const diagrams = await diagramsOf(documents);
  let headingIndex = 0; // not-policy: stable internal anchors start at zero
  const toc: string[] = [];
  const render = (n: DocNode): string => {
    const children = () => (n.children ?? []).map(render).join('');
    switch (n.type) {
      case 'text': case 'id': return escape(n.value);
      case 'heading': {
        const level = Number(n.level) + 1; // not-policy: the set adds one heading level
        if (!Number.isInteger(level) || level < 2 || level > 6) throw new Error('Heading cannot be shifted'); // not-policy: HTML has six heading levels
        const id = `section-${headingIndex++}`, label = children();
        toc.push(`<li><a href="#${id}">${label}</a></li>`);
        return `<h${level} id="${id}">${label}</h${level}>`;
      }
      case 'paragraph': return `<p>${children()}</p>`;
      case 'strong': return `<strong>${children()}</strong>`;
      case 'emphasis': return `<em>${children()}</em>`;
      case 'delete': return `<del>${children()}</del>`;
      case 'inlineCode': return `<code>${escape(n.value)}</code>`;
      case 'break': return '<br>';
      case 'link': return children();
      case 'picture': return escape(n.alt);
      case 'code': return `<pre><code>${escape(n.value)}</code></pre>`;
      case 'diagram': return diagrams.get(n) ?? '';
      case 'thematicBreak': return '<hr>';
      case 'blockquote': return `<blockquote>${children()}</blockquote>`;
      case 'list': return n.ordered ? `<ol>${children()}</ol>` : `<ul>${children()}</ul>`;
      case 'listItem': return `<li>${typeof n.checked === 'boolean' ? (n.checked ? '☑ ' : '☐ ') : ''}${children()}</li>`;
      case 'table': return `<table>${children()}</table>`;
      case 'row': return `<tr>${children()}</tr>`;
      case 'cell': return n.covered ? '' : `<${n.header ? 'th' : 'td'}>${children()}</${n.header ? 'th' : 'td'}>`;
      default: throw new Error(`HTML export does not yet support ${n.type}`);
    }
  };
  const content = documents.flatMap(({ tree }) => {
    if (Object.keys(tree.head).length || tree.notes.length) throw new Error('HTML export does not yet support front matter or notes');
    return tree.children.map(render);
  }).join('\n');
  return `<!doctype html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title></head><body><h1>${escape(title)}</h1><nav aria-label="Contents"><ol>${toc.join('')}</ol></nav><main>${content}</main></body></html>\n`;
}
