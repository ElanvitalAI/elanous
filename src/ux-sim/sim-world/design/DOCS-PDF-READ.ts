// A PDF is read in a tab: the shipped viewer over the real route and a real file, with the pdf.js the app ships. The PDFs are made here by hand.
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

const PAGES = ['예약 시스템 요구사항', '손님은 휴대폰으로 예약합니다', '하루 전에 알려 줍니다'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PDF-READ',
  title: 'A Korean PDF shows its pages with letters that can be selected, and nothing in a PDF runs or is fetched',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const client = madeUp(join(ctx.universeRoot, 'project'), { 'docs/plain.pdf': pdf(PAGES), 'docs/hostile.pdf': pdf(PAGES, { hostile: true }), 'docs/locked.pdf': pdf(PAGES, { locked: true }), 'docs/broken.pdf': 'not a PDF at all' });
    const asked: string[] = [], outside: string[] = [];
    const seen = { fetchResponse: (path: string, init?: RequestInit) => { asked.push(path); return client.fetchResponse(path, init); } };
    const globals = globalThis as unknown as Record<string, unknown>;
    // In a browser the worker is a file of the app; here the same code of the shipped package is handed to pdf.js.
    const worker = globals.pdfjsWorker, realFetch = globalThis.fetch;
    globals.pdfjsWorker = await import(requirePwa.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'));
    globalThis.fetch = (async (input: unknown) => { outside.push(String(input)); throw new Error('no way out'); }) as unknown as typeof fetch;
    const { default: PdfDoc } = await pagePart('components/design/docs/PdfDoc');
    const page = await screen();
    try {
      const open = async (path: string) => {
        await page.show('div', {});
        await page.show(PdfDoc, { client: seen, path, onDirty: () => undefined, onOpen: () => undefined });
      };
      const letters = () => page.all('.pdf-text').map((layer) => (layer.textContent ?? '').trim());
      await open('docs/plain.pdf');
      await page.until(() => letters().filter(Boolean).length === 3);
      check('three pages', page.all('[data-el="design.docs.pdf"] [data-page]').length, 3);
      check('the Korean letters stand over the pages as text', letters(), PAGES);

      // In a window with a size the paper is fitted to its width. That is no reason to begin in the middle of the page.
      const shape = (globals.HTMLElement as typeof HTMLElement).prototype, sizes = ['clientWidth', 'clientHeight', 'scrollTop', 'scrollLeft'] as const;
      const were = sizes.map((name) => Object.getOwnPropertyDescriptor(shape, name));
      for (const [at, name] of sizes.entries()) Object.defineProperty(shape, name, { configurable: true, writable: true, value: [1200, 600, 0, 0][at] });
      try {
        await open('docs/plain.pdf');
        await page.until(() => letters().filter(Boolean).length === 3);
        const paper = page.all('[data-el="design.docs.pdf"] [data-page]')[0]!.parentElement!.parentElement!;
        check('it is fitted to the window', Number.parseFloat((page.all('[data-el="design.docs.pdf"] [data-page]')[0] as HTMLElement).style.width) > 600, true);
        check('it opens at its first line', paper.scrollTop, 0);
      } finally { for (const [at, name] of sizes.entries()) { const was = were[at]; if (was) Object.defineProperty(shape, name, was); else Reflect.deleteProperty(shape, name); } }

      await open('docs/hostile.pdf');
      await page.until(() => page.all('[data-el="design.docs.pdf.link"]').length === 1 && letters().filter(Boolean).length === 3);
      check('a link shows its address and is not a link', [page.all('[data-el="design.docs.pdf.link"]').map((l) => l.getAttribute('title')), page.all('a[href]').length], [['https://example.com/out'], 0]);
      check('nothing in it ran', globals.docsPdfRan, undefined);
      check('nothing was fetched from outside', [outside.filter((url) => url.includes('example.com')), asked.filter((path) => !path.startsWith('/v1/design/docs'))], [[], []]);

      const refusal = () => page.all('[data-el="design.docs.pdf.refused"]')[0]?.textContent ?? '';
      await open('docs/locked.pdf');
      await page.until(() => refusal() !== '');
      check('a locked PDF says so', /password|암호|비밀번호/u.test(refusal()), true);
      await open('docs/broken.pdf');
      await page.until(() => /damaged|손상/u.test(refusal()));
      check('a broken PDF says so', /damaged|손상/u.test(refusal()), true);
    } finally {
      await page.close();
      globals.pdfjsWorker = worker;
      globalThis.fetch = realFetch;
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
