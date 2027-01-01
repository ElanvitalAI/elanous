// A made-up person searches PDFs in a temporary project using the shipped viewer.
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const hex = (text: string): string => [...text].map((c) => c.codePointAt(0)!.toString(16).padStart(4, '0')).join('');

/** A small PDF: one line of text a page, any letter. `hostile` adds a script that runs on opening and a link to the internet. */
function pdf(pages: readonly string[], more: { hostile?: boolean; locked?: boolean } = {}): string {
  const letters = [...new Set(pages.join(''))];
  const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /U def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange ${letters.length} beginbfchar ${letters.map((c) => `<${hex(c)}> <${hex(c)}>`).join(' ')} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const stream = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const first = 7; // objects 1..6 are the fixed ones
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${more.hostile ? ' /OpenAction << /S /JavaScript /JS (globalThis.docsPdfRan = true; app.alert\\(1\\)) >>' : ''} >>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /Made /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Made /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /Made /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
    stream(map),
    ...pages.flatMap((text, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> >> /Contents ${first + i * 2 + 1} 0 R${more.hostile && i === 0 ? ' /Annots [<< /Type /Annot /Subtype /Link /Rect [50 690 300 720] /A << /S /URI /URI (https://example.com/out) >> >>]' : ''} >>`,
      stream(`BT /F 20 Tf 50 700 Td <${hex(text)}> Tj ET`),
    ]),
    ...(more.locked ? [`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >>`] : []),
  ];
  let out = '%PDF-1.7\n';
  const at = objects.map((body, i) => { const here = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return here; });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${more.locked ? ` /Encrypt ${objects.length} 0 R /ID [<00> <00>]` : ''} >>\nstartxref\n${table}\n%%EOF\n`;
}

const PAGES = ['예약 시스템', '다른 내용', '예약 안내'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PDF-SEARCH',
  title: 'A Korean word is counted and walked through a PDF',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const client = madeUp(join(ctx.universeRoot, 'project'), { 'docs/text.pdf': pdf(PAGES), 'docs/scan.pdf': pdf(['', '']) });
    const globals = globalThis as unknown as Record<string, unknown>;
    const worker = globals.pdfjsWorker, realFetch = globalThis.fetch;
    globals.pdfjsWorker = await import(requirePwa.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'));
    globalThis.fetch = (async () => { throw new Error('no way out'); }) as unknown as typeof fetch;
    const { default: PdfDoc } = await pagePart('components/design/docs/PdfDoc');
    const page = await screen();
    Object.defineProperty(globalThis.navigator, 'language', { configurable: true, value: 'ko' });
    Object.defineProperty(globalThis.navigator, 'platform', { configurable: true, value: 'Linux' });
    Object.defineProperty(globalThis.navigator, 'userAgent', { configurable: true, value: 'SimKit' });
    try {
      const open = async (path: string) => {
        await page.show('div', {});
        await page.show(PdfDoc, { client, path, onDirty: () => undefined, onOpen: () => undefined });
        const ready = await page.until(() => page.all('[data-el="design.docs.pdf.tools"]').length > 0);
        if (!ready) throw new Error('expected PDF tools, saw none');
        const button = page.all('[data-el="design.docs.pdf.tools"] button').at(-1);
        if (!button) throw new Error('expected search button, saw none');
        await page.press(button);
        const input = page.all('[data-el="design.docs.pdf.search"] input')[0];
        if (!input) throw new Error('expected search input, saw none');
        await page.send(input, 'onChange', { target: { value: '예약' } });
        return input;
      };
      const count = () => page.all('[data-el="design.docs.pdf.count"]')[0]?.textContent ?? '';
      const input = await open('docs/text.pdf');
      await page.until(() => count() === '1/2');
      check('two hits', count(), '1/2');
      await page.send(input, 'onKeyDown', { key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => undefined });
      await page.until(() => count() === '2/2' && page.all('[data-page="3"] mark.pdf-found-here').length > 0);
      check('next hit', count(), '2/2');
      check('page three selected', page.all('[data-el="design.docs.pdf.page"]')[0]?.textContent, '3 / 3');
      check('word marked on page three', page.all('[data-page="3"] mark.pdf-found-here').map((mark) => mark.textContent).join(''), '예약');
      await open('docs/scan.pdf');
      await page.until(() => count() === '글자가 없는 PDF 예요');
      check('scanned PDF', count(), '글자가 없는 PDF 예요');
    } finally {
      await page.close(); globals.pdfjsWorker = worker; globalThis.fetch = realFetch;
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
