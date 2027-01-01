// DOCS-BOARD-LIVE-CARDS — the board route creates linked cards from real project files and redraws them through the embed service.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { embedOf } from '../../../design/embeds/embed-ref.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = '2027-01-01T00:00:00.000Z';
const pdf = (pages: readonly string[]): string => {
  const hex = (text: string): string => [...text].map((c) => c.codePointAt(0)!.toString(16).padStart(4, '0')).join('');
  const letters = [...new Set(pages.join(''))];
  const map = `/CIDInit /ProcSet findresource begin 12 dict begin /CMapName /U def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange ${letters.length} beginbfchar ${letters.map((c) => `<${hex(c)}> <${hex(c)}>`).join(' ')} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const stream = (body: string) => `<< /Length ${body.length} >>\\nstream\\n${body}\\nendstream`;
  const first = 7, objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /Made /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Made /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /Made /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>', stream(map),
    ...pages.flatMap((text, i) => [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> >> /Contents ${first + i * 2 + 1} 0 R >>`, stream(`BT /F 20 Tf 50 700 Td <${hex(text)}> Tj ET`)]),
  ];
  let out = '%PDF-1.7\\n';
  const at = objects.map((body, i) => { const here = out.length; out += `${i + 1} 0 obj\\n${body}\\nendobj\\n`; return here; });
  const table = out.length;
  out += `xref\\n0 ${objects.length + 1}\\n0000000000 65535 f \\n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \\n`).join('')}trailer\\n<< /Size ${objects.length + 1} /Root 1 0 R >>\\nstartxref\\n${table}\\n%%EOF\\n`;
  return out;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-BOARD-LIVE-CARDS',
  title: 'Markdown cards redraw after edits and PDF page links stay on the board',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.board.live-cards', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = join(ctx.universeRoot, 'project');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs/spec.md'), '# First line\nSecond line\n');
    writeFileSync(join(root, 'docs/spec.pdf'), pdf(['page one', 'page two', 'PAGE THREE EVIDENCE']));
    const store = createDesignStore({ projectRoot: root });
    const initial = applyCanvasOps(createDesignBoard({ id: 'board', projectId: 'p', title: 'Evidence', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'Evidence', width: 900, height: 700 }], AT).board;
    store.saveBoard(initial);
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }), now: () => AT, embeds: true as const };
    const post = async (ops: unknown[]): Promise<void> => {
      const response = await handleDesignBoards(new Request('http://pc/v1/design/boards/board', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'canvas-ops', ops }) }), '/v1/design/boards/board', deps);
      await response.text();
      check('board route accepted linked card', response.status, 200);
    };
    await post([{ op: 'add-layer', frame: 'f', layer: { id: 'md', name: 'spec', at: { x: 20, y: 20, w: 360, h: 220 }, embed: { kind: 'markdown', doc: 'docs/spec.md' } } }, { op: 'add-layer', frame: 'f', layer: { id: 'pdf', name: 'spec page 3', at: { x: 420, y: 20, w: 360, h: 220 }, embed: { kind: 'pdf', doc: 'docs/spec.pdf#page=3' } } }]);
    const first = store.loadBoard('board')!;
    const markdownBefore = first.frames[0]!.layers.find((layer) => layer.id === 'md')!;
    const pdfCard = first.frames[0]!.layers.find((layer) => layer.id === 'pdf')!;
    if (!markdownBefore || !pdfCard) return simWorldFailure('card layers were not saved', 'card layers were not saved');
    check('markdown card keeps its linked first lines', [embedOf(markdownBefore)?.path, readFileSync(join(root, 'docs/spec.md'), 'utf8').split('\n').slice(0, 2)], ['docs/spec.md', ['# First line', 'Second line']]);
    check('PDF card links to page 3', embedOf(pdfCard)?.path, 'docs/spec.pdf#page=3');
    const oldPicture = markdownBefore.imageSrc;
    writeFileSync(join(root, 'docs/spec.md'), '# New first line\nNew second line\n');
    const refreshed = await handleDesignBoards(new Request('http://pc/v1/design/boards/board'), '/v1/design/boards/board', deps);
    check('markdown card redraws after the document changes', refreshed.status, 200);
    const next = store.loadBoard('board')!;
    check('new markdown picture is different and source stays source', [next.frames[0]!.layers.find((layer) => layer.id === 'md')!.imageSrc !== oldPicture, readFileSync(join(root, 'docs/spec.md'), 'utf8')], [true, '# New first line\nNew second line\n']);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
