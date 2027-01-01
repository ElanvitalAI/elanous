// Word's existing reader produces HTML from bytes; only its local text and tables are retained.
import { parseFragment } from 'parse5';
import { boundedOfficeEntries } from '../../extractors-hwpx.js';

type Node = { nodeName: string; value?: string; childNodes?: Node[] };
const children = (node: Node): Node[] => node.childNodes ?? [];
const text = (node: Node): string => node.nodeName === '#text' ? node.value ?? '' : node.nodeName === 'br' ? '\n' : children(node).map(text).join('');
const cell = (node: Node): string => text(node).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The ZIP is validated and bounded before Mammoth reads it; no external files or images are opened. */
export async function officeWordMarkdown(bytes: Buffer): Promise<string> {
  const entries = boundedOfficeEntries(bytes);
  if (!entries.has('word/document.xml') || !entries.has('[Content_Types].xml')) throw new Error('Invalid Word document');
  const { default: mammoth } = await import('mammoth');
  const result = await mammoth.convertToHtml({ buffer: bytes }, {
    externalFileAccess: false,
    convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
  });
  const root = parseFragment(result.value) as unknown as Node;
  const blocks = (node: Node): string[] => children(node).flatMap((part): string[] => {
    if (/^h[1-6]$/.test(part.nodeName)) return [`${'#'.repeat(Number(part.nodeName[1]))} ${text(part)}`];
    if (part.nodeName === 'p') return [text(part)];
    if (part.nodeName === 'table') {
      const rows: Node[] = [];
      const walk = (n: Node) => { if (n.nodeName === 'tr') rows.push(n); else children(n).forEach(walk); };
      walk(part);
      const values = rows.map(row => children(row).filter(c => c.nodeName === 'td' || c.nodeName === 'th').map(cell));
      if (!values.length) return [];
      const width = Math.max(...values.map(row => row.length));
      const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
      return [[line(values[0]!), line(Array.from({ length: width }, () => '---')), ...values.slice(1).map(line)].join('\n')];
    }
    return blocks(part);
  });
  return blocks(root).join('\n\n');
}
