/**
 * DESIGN-EMBEDS — a Markdown document as a drawing: what a board shows where the real renderer cannot stand (an exported picture, a web link, an
 * older version). Same letters, sizes and colours as the page (DESIGN.md); what does not fit into the box is left out below, as on a sheet that scrolls.
 * A picture is drawn only when the caller read it (`pictures`, by the address written in the document); no address is fetched, no link followed.
 */
import { fontStack, letterWidth, type Lettering } from '../free-canvas.js';
import { treeFromMarkdown } from '../docs/out/doc-tree-from-markdown.js';
import type { DocNode } from '../docs/out/doc-tree.js';

interface Run { readonly text: string; readonly bold?: boolean; readonly italic?: boolean; readonly code?: boolean; readonly link?: boolean; readonly gone?: boolean }
interface Piece extends Run { readonly x: number }
const INK = '#1d2751', QUIET = '#5c6585', LINE = '#e3e6ee', SOFT = '#f1f3f8', LINK = '#3556b8'; // DESIGN.md colours
const EDGE = 20, BODY = 14; // not-policy: the padding and the letter size of the same document on the page
const HEADS = [24, 20, 18, 16, 14, 12] as const; // not-policy: headings as MarkdownView sets them
const esc = (s: string): string => s.replace(/[^\t\n\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
const kids = (n: DocNode): DocNode[] => (Array.isArray(n.children) ? n.children as DocNode[] : []);
const faceOf = (r: Run, bold: boolean): Lettering => ({ weight: r.bold || bold ? 700 : 400, family: r.code ? 'JetBrains Mono' : 'Pretendard' });

function runs(nodes: readonly DocNode[], on: Omit<Run, 'text'> = {}): Run[] {
  return nodes.flatMap((n): Run[] => {
    const text = typeof n.value === 'string' ? n.value : '';
    switch (n.type) {
      case 'strong': return runs(kids(n), { ...on, bold: true });
      case 'emphasis': return runs(kids(n), { ...on, italic: true });
      case 'delete': return runs(kids(n), { ...on, gone: true });
      case 'link': return runs(kids(n), { ...on, link: true });
      case 'inlineCode': return [{ ...on, text, code: true }];
      case 'break': return [{ ...on, text: '\n' }];
      case 'picture': return [{ ...on, text: `[${String(n.alt || n.url || '')}]` }];
      case 'footnoteReference': return [{ ...on, text: `[${String(n.identifier ?? '')}]` }];
      default: return kids(n).length ? runs(kids(n), on) : text ? [{ ...on, text: text.replace(/\n/gu, ' ') }] : [];
    }
  });
}

/** Words into lines; a word longer than a line is broken inside. */
function flow(all: readonly Run[], width: number, size: number, bold = false): Piece[][] {
  const lines: Piece[][] = [[]];
  let x = 0;
  const next = (): void => { lines.push([]); x = 0; };
  const put = (r: Run, text: string, w: number): void => {
    const line = lines.at(-1)!, last = line.at(-1);
    if (last && last.bold === r.bold && last.italic === r.italic && last.code === r.code && last.link === r.link && last.gone === r.gone) line[line.length - 1] = { ...last, text: last.text + text };
    else line.push({ ...r, text, x });
    x += w;
  };
  for (const r of all) for (const word of r.text.split(/(\n|\s+)/u)) {
    if (word === '') continue;
    if (word === '\n') { next(); continue; }
    const face = faceOf(r, bold), of = (c: string): number => letterWidth(c, face) * size, w = [...word].reduce((sum, c) => sum + of(c), 0);
    if (/^\s+$/u.test(word)) { if (x > 0) put(r, r.code ? word : ' ', r.code ? w : of(' ')); continue; }
    if (x > 0 && x + w > width) next();
    if (w <= width) { put(r, word, w); continue; }
    for (const c of word) { if (x > 0 && x + of(c) > width) next(); put(r, c, of(c)); }
  }
  return lines;
}

export interface StillPicture { readonly href: string; readonly w: number; readonly h: number }
/** The addresses of the pictures a document shows, in their order. */
export function picturesOf(markdown: string): readonly string[] {
  const out = new Set<string>(), walk = (n: DocNode): void => { if (n.type === 'picture' && typeof n.url === 'string') out.add(n.url); kids(n).forEach(walk); };
  treeFromMarkdown(markdown).children.forEach(walk);
  return [...out];
}

export function markdownStill(markdown: string, w: number, h: number, pictures: ReadonlyMap<string, StillPicture> = new Map()): string {
  const out: string[] = [], clip = (y: number): boolean => y >= h;
  let y = EDGE;
  const text = (lines: Piece[][], x: number, size: number, high: number, colour = INK, bold = false): void => {
    for (const line of lines) {
      if (clip(y)) return;
      const base = Math.round((y + (high + size * 0.7) / 2) * 10) / 10;
      for (const p of line) {
        if (!p.text.trim()) continue;
        out.push(`<text xml:space="preserve" x="${Math.round((x + p.x) * 10) / 10}" y="${base}" font-size="${size}" font-family="${esc(fontStack(p.code ? 'JetBrains Mono' : 'Pretendard'))}" font-weight="${p.bold || bold ? 700 : 400}" fill="${p.link ? LINK : colour}"${p.italic ? ' font-style="italic"' : ''}${p.gone || p.link ? ` text-decoration="${p.gone ? 'line-through' : 'underline'}"` : ''}>${esc(p.text)}</text>`);
      }
      y += high;
    }
  };
  const box = (x: number, top: number, width: number, height: number, fill: string, rx = 0, stroke = ''): string => `<rect x="${x}" y="${top}" width="${Math.max(0, width)}" height="${Math.max(0, height)}" rx="${rx}" fill="${fill}"${stroke ? ` stroke="${stroke}"` : ''}/>`;
  const code = (value: string, x: number, width: number): void => {
    y += 6;
    const at = out.length, top = y;
    y += 12; text(flow(value.replace(/\n$/u, '').split('\n').flatMap((l, i) => [...(i ? [{ text: '\n' }] : []), { text: l.replace(/^ +/u, (s) => '\u00a0'.repeat(s.length)) || '\u00a0', code: true }]), width - 24, 12), x + 12, 12, 18); y += 12;
    out.splice(at, 0, box(x, top, width, y - top, SOFT, 8, LINE)); y += 6;
  };
  const table = (n: DocNode, x: number, width: number): void => {
    const rows = kids(n).map((r) => kids(r).filter((c) => !c.covered)), across = Math.max(1, ...rows.map((r) => r.length));
    const wish = Array.from({ length: across }, (_, i) => Math.max(40, ...rows.map((r) => Math.min(320, [...runs(r[i] ? [r[i]] : []).map((one) => one.text).join('')].reduce((sum, c) => sum + letterWidth(c) * BODY, 0) + 26))));
    const all = wish.reduce((a, b) => a + b, 0), wide = wish.map((one) => (one * Math.max(width, across * 40)) / Math.max(all, 1));
    y += 6;
    rows.forEach((row, ri) => {
      if (clip(y)) return;
      const cells = row.map((c, i) => flow(runs(kids(c)), wide[i]! - 24, BODY, ri === 0)), high = Math.max(1, ...cells.map((c) => c.length)) * 22 + 10, top = y;
      let left = x;
      row.forEach((_c, i) => { out.push(box(left, top, wide[i]!, high, ri === 0 ? SOFT : '#ffffff', 0, LINE)); y = top + 5; text(cells[i]!, left + 12, BODY, 22, INK, ri === 0); left += wide[i]!; });
      y = top + high;
    });
    y += 6;
  };
  const block = (n: DocNode, x: number, width: number, colour = INK): void => {
    if (clip(y)) return;
    switch (n.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(n.level) || 1)), size = HEADS[level - 1]!;
        if (y > EDGE) y += 12;
        text(flow(runs(kids(n)), width, size, true), x, size, Math.round(size * 1.35), level > 4 ? QUIET : INK, true); y += 4;
        if (level === 1) { out.push(box(x, y, width, 1, LINE)); y += 8; }
        return;
      }
      case 'list': {
        let turn = Number(n.start ?? 1) || 1;
        for (const item of kids(n)) {
          if (clip(y)) return;
          const top = y;
          if (item.checked === true || item.checked === false) out.push(box(x + 5, top + 5, 13, 13, item.checked ? INK : '#ffffff', 3, item.checked ? INK : QUIET), item.checked ? `<path d="M${x + 8} ${top + 11.5}l2.5 2.5 4.5-5" fill="none" stroke="#ffffff" stroke-width="1.6"/>` : '');
          else if (n.ordered) { text([[{ text: `${turn}.`, x: 0 }]], x + 2, BODY, 23, QUIET); y = top; } else out.push(`<circle cx="${x + 12}" cy="${top + 11.5}" r="2.4" fill="${QUIET}"/>`);
          for (const child of kids(item)) if (child.type === 'paragraph') text(flow(runs(kids(child)), width - 26, BODY), x + 26, BODY, 23, colour); else block(child, x + 26, width - 26, colour);
          y = Math.max(y, top + 23) + 3; turn += 1;
        }
        y += 5; return;
      }
      case 'blockquote': case 'callout': {
        const at = out.length, top = y + 4; y += 8;
        if (n.type === 'callout') text(flow([{ text: String(n.kind ?? ''), bold: true }], width - 20, BODY), x + 14, BODY, 22, QUIET);
        for (const child of kids(n)) block(child, x + 14, width - 20, QUIET);
        out.splice(at, 0, box(x, top, width, y - top, SOFT), box(x, top, 4, y - top, '#a5abc0')); y += 8; return;
      }
      case 'table': table(n, x, width); return;
      case 'code': code(String(n.value ?? ''), x, width); return;
      case 'diagram': code(String(n.source ?? ''), x, width); return;
      case 'thematicBreak': case 'pageBreak': y += 10; out.push(box(x, y, width, 1, LINE)); y += 12; return;
      default: {
        const own = kids(n);
        if (own.some((c) => ['paragraph', 'list', 'heading'].includes(c.type))) { for (const child of own) block(child, x, width, colour); return; }
        const seen = (c: DocNode): StillPicture | undefined => (c.type === 'picture' ? pictures.get(String(c.url)) : undefined), words = own.filter((c) => !seen(c));
        for (const c of own) {
          const p = seen(c);
          if (!p) continue;
          const wide = Math.min(width, p.w), high = (p.h * wide) / p.w;
          out.push(`<image href="${esc(p.href)}" x="${x}" y="${y + 4}" width="${wide}" height="${high}"/>`); y += high + 12;
        }
        if (own.length && !runs(words).some((r) => r.text.trim())) return;
        text(flow(runs(own.length ? words : [n]), width, BODY), x, BODY, 23, colour); y += 9;
      }
    }
  };
  for (const n of treeFromMarkdown(markdown).children) { if (clip(y)) break; block(n, EDGE, Math.max(20, w - EDGE * 2)); }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><clipPath id="sheet"><rect width="${w}" height="${h}" rx="10"/></clipPath></defs><g clip-path="url(#sheet)">${box(0, 0, w, h, '#ffffff')}${out.join('')}</g>${`<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="9.5" fill="none" stroke="${LINE}"/>`}</svg>`;
}
