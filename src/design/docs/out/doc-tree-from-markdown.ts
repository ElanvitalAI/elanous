// One JSON-only representation of the markdown surface. No picture or link is fetched.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { parseFragment } from 'parse5';
import { parse as parseYaml } from 'yaml';
import type { DocNode, DocTree, TreeOptions } from './doc-tree.js';

type Md = { type: string; value?: string; children?: Md[]; depth?: number; url?: string; title?: string | null; alt?: string | null; lang?: string | null; ordered?: boolean | null; start?: number | null; checked?: boolean | null; identifier?: string; label?: string | null; align?: (string | null)[]; position?: { start: { offset?: number }; end: { offset?: number } } };
type Html = { nodeName: string; value?: string; childNodes?: Html[]; attrs?: { name: string; value: string }[] };
const parser = unified().use(remarkParse).use(remarkGfm);
const attr = (n: Html, name: string) => n.attrs?.find((a) => a.name === name)?.value;
const htmlText = (n: Html): string => n.nodeName === '#text' ? n.value ?? '' : n.nodeName === 'br' ? '\n' : (n.childNodes ?? []).map(htmlText).join('');
const text = (n: Md): string => n.value ?? (n.children ?? []).map(text).join('');
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/gu, '-');
const marked = (value: string): DocNode[] => {
  const parts = value.split(/\b((?:REQ|API|SVC)-[\p{L}\p{N}][\p{L}\p{N}_-]*)\b/gu);
  return parts.flatMap((v, i) => v ? [i % 2 ? { type: 'id', value: v } : { type: 'text', value: v }] : []);
};

export function treeFromMarkdown(markdown: string, options: TreeOptions = {}): DocTree {
  let source = markdown.replace(/^\ufeff/u, '');
  let head: Record<string, unknown> = {};
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(source);
  if (front) {
    try { const parsed: unknown = parseYaml(front[1]!); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) head = JSON.parse(JSON.stringify(parsed)); } catch { /* retain raw front matter */ head = { raw: front[1] }; }
    source = source.slice(front[0].length);
  }
  const root = parser.parse(source) as Md;
  const headings = new Map<string, number>();
  const inline = (nodes: Md[] = []): DocNode[] => nodes.flatMap((n, index): DocNode[] => {
    if (n.type === 'html' && /^<\//u.test(n.value ?? '') && nodes.slice(0, index).some(x => x.type === 'html' && /^<[A-Za-z]/u.test(x.value ?? ''))) return [];

    switch (n.type) {
      case 'text': return marked(n.value ?? '');
      case 'strong': case 'emphasis': case 'delete': return [{ type: n.type, children: inline(n.children) }];
      case 'inlineCode': return [{ type: 'inlineCode', value: n.value ?? '' }];
      case 'link': return [{ type: 'link', url: n.url ?? '', title: n.title ?? null, children: inline(n.children) }];
      case 'image': return [{ type: 'picture', url: n.url ?? '', title: n.title ?? null, alt: n.alt ?? '' }];
      case 'break': return [{ type: 'break' }];
      case 'footnoteReference': return [{ type: 'footnoteReference', identifier: n.identifier ?? '' }];
      case 'html': return /^<br\s*\/?>$/iu.test(n.value ?? '') ? [{ type: 'break' }] : [{ type: 'htmlFragment', value: htmlText(parseFragment(n.value ?? '') as unknown as Html) }];
      default: return n.children ? inline(n.children) : [{ type: n.type, value: n.value ?? '' }];
    }
  });
  const htmlTable = (node: Html): DocNode => {
    const rows: DocNode[] = [];
    const visit = (n: Html, header = false) => {
      if (n.nodeName === 'tr') {
        rows.push({ type: 'row', header, children: (n.childNodes ?? []).filter(c => c.nodeName === 'td' || c.nodeName === 'th').map(c => ({ type: 'cell', header: header || c.nodeName === 'th', colspan: positive(attr(c, 'colspan')), rowspan: positive(attr(c, 'rowspan')), align: attr(c, 'align') ?? null, children: marked(htmlText(c)) })) });
      } else for (const c of n.childNodes ?? []) visit(c, header || n.nodeName === 'thead');
    };
    visit(node);
    return { type: 'table', children: rows };
  };
  const blocks = (nodes: Md[] = [], top = false): DocNode[] => nodes.flatMap((n): DocNode[] => {
    switch (n.type) {
      case 'heading': {
        const base = slug(text(n)); const count = headings.get(base) ?? 0; headings.set(base, count + 1); // not-policy: first heading has no duplicate suffix
        return [{ type: 'heading', level: n.depth, id: count ? `${base}-${count}` : base, children: inline(n.children) }];
      }
      case 'paragraph': return [{ type: 'paragraph', children: inline(n.children) }];
      case 'list': return [{ type: 'list', ordered: !!n.ordered, start: n.start ?? null, children: blocks(n.children) }];
      case 'listItem': return [{ type: 'listItem', checked: n.checked ?? null, children: blocks(n.children) }];
      case 'blockquote': {
        const first = n.children?.[0]; const match = /^\[!([^\]]+)\]([+-])?/u.exec(first?.children?.[0]?.value ?? '');
        if (match && first?.children?.[0]) {
          const copy = structuredClone(n.children!); copy[0]!.children![0]!.value = copy[0]!.children![0]!.value!.slice(match[0].length).replace(/^\s/u, '');
          return [{ type: 'callout', kind: match[1], folded: match[2] === '-', children: blocks(copy) }];
        }
        return [{ type: 'blockquote', children: blocks(n.children) }];
      }
      case 'table': {
        const rows = (n.children ?? []).map((r, ri) => ({ type: 'row', header: ri === 0, children: (r.children ?? []).map((c, ci) => ({ type: 'cell', header: ri === 0, align: n.align?.[ci] ?? null, colspan: 1, rowspan: 1, children: inline(c.children) })) })); // not-policy: first row is the markdown table header
        // Markers extend a preceding cell; retain the rectangular row positions as covered cells.
        for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r]!.children.length; c++) {
          const cell = rows[r]!.children[c]!; const v = cell.children.map(x => x.value ?? '').join('').trim();
          if (v !== '^' && v !== '<') continue;
          let rr = r, cc = c; if (v === '^') rr--; else cc--;
          while (rr >= 0 && cc >= 0 && (rows[rr]?.children[cc] as { covered?: boolean } | undefined)?.covered) { if (v === '^') rr--; else cc--; }
          const origin = rows[rr]?.children[cc]; if (!origin) continue;
          if (v === '^') origin.rowspan++; else origin.colspan++;
          Object.assign(cell, { covered: true, children: [] });
        }
        return [{ type: 'table', children: rows }];
      }
      case 'code': return n.lang === 'mermaid' || n.lang === 'plantuml' ? [{ type: 'diagram', sourceKind: n.lang, source: n.value ?? '', picture: null }] : [{ type: 'code', language: n.lang ?? null, value: n.value ?? '' }];
      case 'thematicBreak': return [{ type: top && options.thematicBreakIsPageBreak && source.slice(n.position?.start.offset, n.position?.end.offset).trim() === '---' ? 'pageBreak' : 'thematicBreak' }];
      case 'footnoteDefinition': return [{ type: 'footnote', identifier: n.identifier ?? '', children: blocks(n.children) }];
      case 'html': {
        if (/^\s*<!--\s*pagebreak\s*-->\s*$/iu.test(n.value ?? '')) return [{ type: 'pageBreak' }];
        const parsed = parseFragment(n.value ?? '') as unknown as Html;
        return (parsed.childNodes ?? []).flatMap((h): DocNode[] => h.nodeName === 'table' ? [htmlTable(h)] : h.nodeName === '#text' && !htmlText(h).trim() ? [] : [{ type: 'htmlFragment', value: htmlText(h) }]);
      }
      default: return [{ type: n.type, ...(n.value !== undefined ? { value: n.value } : {}), ...(n.children ? { children: blocks(n.children) } : {}) }];
    }
  });
  const children = blocks(root.children, true);
  const heading = children.find(n => n.type === 'heading');
  return { title: typeof head.title === 'string' ? head.title : heading ? textOf(heading) : options.title ?? '', head, children, notes: options.notes ?? [] };
}
function textOf(n: DocNode): string { return typeof n.value === 'string' ? n.value : Array.isArray(n.children) ? n.children.map(textOf).join('') : ''; }
function positive(value: string | undefined): number { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : 1; } // not-policy: HTML span defaults to one cell
