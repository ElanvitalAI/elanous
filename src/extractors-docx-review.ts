import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';

interface Piece {
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo';
  author: string;
  date: string;
  id: string;
  text: string;
  paragraph: number;
  opening: string;
  order: number;
  formatOnly: boolean;
}
interface Paragraph {
  number: number;
  text: string;
  allText: string;
}
interface CommentInfo {
  author: string;
  date: string;
  text: string;
}

const tag = (name: string) => new RegExp(`(?:^|:)${name}$`);
const attr = (source: string, name: string): string => {
  const match = source.match(new RegExp(`(?:^|\\s)(?:w:)?${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return xmlText(match?.[1] ?? '');
};
function xmlText(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    if (entity.toLowerCase() === 'amp') return '&';
    if (entity.toLowerCase() === 'lt') return '<';
    if (entity.toLowerCase() === 'gt') return '>';
    if (entity.toLowerCase() === 'quot') return '"';
    if (entity.toLowerCase() === 'apos') return "'";
    const code = entity[0]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : _;
  });
}
function clean(value: string): string { return value.replace(/\s+/g, ' ').trim(); }
function firstWords(value: string): string { return clean(value).split(/\s+/).slice(0, 8).join(' '); }
function dateLabel(value: string): string { return value || 'unknown time'; }
function person(value: string): string { return value || 'unknown person'; }

function parseComments(xml: string | undefined): Map<string, CommentInfo> {
  const result = new Map<string, CommentInfo>();
  if (!xml) return result;
  const commentRe = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/gi;
  for (const match of xml.matchAll(commentRe)) {
    const body = match[2] ?? '';
    result.set(attr(match[1] ?? '', 'id'), {
      author: attr(match[1] ?? '', 'author'), date: attr(match[1] ?? '', 'date'),
      text: clean([...body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi)].map(item => xmlText(item[1] ?? '')).join('')),
    });
  }
  return result;
}

/** Read Word review markup without changing the source archive. */
export async function extractDocxReview(path: string): Promise<string> {
  const zip = await JSZip.loadAsync(await readFile(path));
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) return '';
  const comments = parseComments(await zip.file('word/comments.xml')?.async('string'));
  const pieces: Piece[] = [];
  const paragraphs: Paragraph[] = [];
  const anchored = new Map<string, { text: string; paragraph: number }>();
  const activeComments = new Map<string, { text: string; paragraph: number }>();
  const changes: Array<Piece & { text: string }> = [];
  const stack: Array<{ name: string; attrs: string; change?: Piece }> = [];
  let paragraph: Paragraph | undefined;
  let paragraphNumber = 0;
  let order = 0;
  let formattingChanges = 0;

  const currentChange = (): Piece | undefined => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]?.change) return stack[i]!.change;
    return undefined;
  };
  const addText = (value: string) => {
    const text = xmlText(value);
    if (!text) return;
    if (paragraph && !currentChange() && text.trim()) order++;
    if (paragraph) {
      paragraph.allText += text;
      const change = currentChange();
      // Deletions and move-from are not part of the text as it will be.
      if (!change || (change.kind !== 'del' && change.kind !== 'moveFrom')) paragraph.text += text;
      for (const comment of activeComments.values()) comment.text += text;
      if (change) change.text += text;
    }
  };
  const tokens = documentXml.match(/<[^>]*>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      const parent = stack[stack.length - 1]?.name ?? '';
      if (tag('t').test(parent) || tag('delText').test(parent)) addText(token);
      continue;
    }
    if (/^<\//.test(token)) {
      const name = token.match(/^<\/\s*([^\s>]+)/)?.[1] ?? '';
      const item = stack.pop();
      if (tag('p').test(name)) {
        if (paragraph) paragraphs.push(paragraph);
        paragraph = undefined;
      }
      if (item?.change && item.change.text === '') item.change.formatOnly = true;
      continue;
    }
    if (/^<\?/.test(token) || /^<!/.test(token)) continue;
    const match = token.match(/^<\s*([^\s/>]+)([\s\S]*?)(\/?)>$/);
    if (!match) continue;
    const [, name, attrs = '', selfClosing] = match;
    if (tag('p').test(name)) {
      paragraphNumber++;
      paragraph = { number: paragraphNumber, text: '', allText: '' };
    }
    if (tag('commentRangeStart').test(name)) {
      const id = attr(attrs, 'id');
      activeComments.set(id, { text: '', paragraph: paragraphNumber });
    }
    if (tag('commentRangeEnd').test(name)) {
      const id = attr(attrs, 'id');
      const item = activeComments.get(id);
      if (item) { anchored.set(id, item); activeComments.delete(id); }
    }
    let change: Piece | undefined;
    if (['rPrChange', 'pPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'sectPrChange'].some(kind => tag(kind).test(name))) formattingChanges++;
    if (['ins', 'del', 'moveFrom', 'moveTo'].some(kind => tag(kind).test(name))) {
      change = {
        kind: name.split(':').pop() as Piece['kind'], author: attr(attrs, 'author'), date: attr(attrs, 'date'),
        id: attr(attrs, 'id'), text: '', paragraph: paragraphNumber, opening: '', order: order++, formatOnly: false,
      };
      pieces.push(change);
      changes.push(change);
    }
    stack.push({ name, attrs, change });
    if (selfClosing) stack.pop();
  }
  if (paragraph) paragraphs.push(paragraph);
  for (const item of activeComments) anchored.set(item[0], item[1]);
  for (const piece of pieces) piece.opening = firstWords(paragraphs.find(p => p.number === piece.paragraph)?.text || paragraphs.find(p => p.number === piece.paragraph)?.allText || '');

  const output: string[] = [];
  const used = new Set<Piece>();
  const byMove = new Map<string, { from?: Piece; to?: Piece }>();
  for (const piece of pieces) if (piece.kind === 'moveFrom' || piece.kind === 'moveTo') {
    const move = byMove.get(piece.id) ?? {};
    move[piece.kind === 'moveFrom' ? 'from' : 'to'] = piece;
    byMove.set(piece.id, move);
  }
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!;
    if (used.has(piece)) continue;
    if (piece.formatOnly) { formattingChanges++; continue; }
    if (piece.kind === 'moveFrom' || piece.kind === 'moveTo') {
      const pair = byMove.get(piece.id);
      if (pair?.from && pair.to) {
        used.add(pair.from); used.add(pair.to);
        output.push(formatChange(pair.from.author || pair.to.author, pair.from.date || pair.to.date, pair.from.text, pair.to.text,
          pair.from.paragraph, pair.from.opening || pair.to.opening, pair.from.formatOnly && pair.to.formatOnly));
      } else {
        used.add(piece); output.push(formatChange(piece.author, piece.date, piece.kind === 'moveFrom' ? piece.text : '', piece.kind === 'moveTo' ? piece.text : '', piece.paragraph, piece.opening, piece.formatOnly));
      }
      continue;
    }
    // Word often splits one person's edit across adjacent runs. Coalesce the
    // complete neighbouring run, retaining the order of old and new words.
    const run = [piece];
    while (index + run.length < pieces.length) {
      const candidate = pieces[index + run.length]!;
      const previous = run[run.length - 1]!;
      if (candidate.kind !== 'ins' && candidate.kind !== 'del') break;
      if (candidate.author !== piece.author || candidate.paragraph !== piece.paragraph || candidate.order !== previous.order + 1) break;
      run.push(candidate);
    }
    for (const item of run) used.add(item);
    const oldText = run.filter(item => item.kind === 'del').map(item => item.text).join('');
    const newText = run.filter(item => item.kind === 'ins').map(item => item.text).join('');
    output.push(formatChange(piece.author, run.map(item => item.date).find(Boolean) ?? '', oldText, newText,
      piece.paragraph, piece.opening, run.every(item => item.formatOnly)));
    index += run.length - 1;
  }
  for (const [id, info] of comments) {
    const anchor = anchored.get(id);
    if (!anchor) continue;
    output.push(`- Comment by ${person(info.author)} on ${dateLabel(info.date)} (paragraph ${anchor.paragraph}, opening "${firstWords(paragraphs.find(p => p.number === anchor.paragraph)?.text || '')}"): anchored text "${anchor.text}"; comment "${info.text}"`);
  }
  if (formattingChanges) output.push(`- Formatting-only changes: ${formattingChanges}`);
  return output.length ? `Review details:\n${output.join('\n')}` : '';
}

function formatChange(author: string, date: string, oldText: string, newText: string, paragraph: number, opening: string, formatOnly: boolean): string {
  const oldWords = oldText || (formatOnly ? '(formatting only)' : '(none)');
  const newWords = newText || (formatOnly ? '(formatting only)' : '(none)');
  return `- Changed by ${person(author)} on ${dateLabel(date)} (paragraph ${paragraph}, opening "${opening}"): old "${oldWords}"; new "${newWords}"`;
}
