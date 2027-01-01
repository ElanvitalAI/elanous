import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-OUT-EXCEL', title: 'A requirements document becomes a workbook',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.workbook', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const source = '# Requirements\n\n## Booking\n\n| Count | ID | Date | Cost |\n| --- | --- | --- | --- |\n| 12 | REQ-3 | 2024-01-02 | $1,250.00 |\n\n## Costs\n\n| ID | Description | Copy |\n| --- | --- | --- |\n| REQ-4 | shared | < |\n';
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, { 'docs/requirements.md': source });
    let result: { ok: boolean; workbook?: string; changed?: unknown } | undefined;
    const observed = { ...client, fetchResponse: async (path: string, init?: RequestInit) => {
      const response = await client.fetchResponse(path, init);
      if (path.includes('action=export')) result = await response.clone().json() as typeof result;
      return response;
    } };
    const ui = await screen();
    try {
      const component = await pagePart('components/design/docs/WorkbookExport.tsx');
      await ui.show(component.WorkbookExport, { client: observed, path: 'docs/requirements.md', dirty: true });
      const initial = ui.all('[data-el="design.docs.export-receiver"]')[0];
      if (initial) await ui.send(initial, 'onChange', { target: { value: 'workbook' } });
      check('unsaved draft blocks export', ui.all('[data-el="design.docs.export-workbook"]')[0]?.hasAttribute('disabled'), true);
      await ui.show(component.WorkbookExport, { client: observed, path: 'docs/requirements.md', dirty: false });
      check('document opens', await ui.until(() => ui.all('[data-el="design.docs.export-receiver"]').length > 0), true);
      const select = ui.all('[data-el="design.docs.export-receiver"]')[0];
      if (select) await ui.send(select, 'onChange', { target: { value: 'workbook' } });
      const button = ui.all('[data-el="design.docs.export-workbook"]')[0];
      check('workbook export offered', !!button && !button.hasAttribute('disabled'), true);
      if (button) await ui.press(button);
      check('workbook export completes', await ui.until(() => !!result), true);
      check('success displayed', await ui.until(() => ui.text().includes('docs/export/requirements.xlsx')), true);
    } finally { await ui.close(); }
    check('export succeeds', result?.ok, true);
    check('merged cells counted', result?.changed, { 'merged cells': 1 });
    check('source unchanged', readFileSync(join(folder, 'docs/requirements.md'), 'utf8'), source);
    if (result?.workbook) {
      const data = readFileSync(join(folder, result.workbook));
      const book = XLSX.read(data, { type: 'buffer', cellDates: true });
      check('list and heading sheets', book.SheetNames, ['목록', 'Booking', 'Costs']);
      check('list points to source', [book.Sheets['목록']?.A2?.v, book.Sheets['목록']?.B2?.v, book.Sheets['목록']?.A3?.v, book.Sheets['목록']?.B3?.v], ['Booking', 'docs/requirements.md', 'Costs', 'docs/requirements.md']);
      const s = book.Sheets.Booking!;
      check('typed row', [s.A2?.v, s.B2?.t, s.B2?.v, s.C2?.t, s.C2?.v?.toISOString().slice(0, 10), s.D2?.t, s.D2?.v], ['REQ-3', 'n', 12, 'd', '2024-01-02', 'n', 1250]);
      check('merged value repeated', [book.Sheets.Costs?.A2?.v, book.Sheets.Costs?.B2?.v, book.Sheets.Costs?.C2?.v], ['REQ-4', 'shared', 'shared']);
      const zip = await JSZip.loadAsync(data);
      for (const i of [2, 3]) {
        const xml = await zip.file(`xl/worksheets/sheet${i}.xml`)?.async('string') ?? '';
        check(`sheet ${i} frozen`, /<pane\b[^>]*ySplit="1"[^>]*state="frozen"/u.test(xml), true);
        check(`sheet ${i} filter`, /<autoFilter\b/u.test(xml), true);
      }
    } else failures.push('workbook path: expected a workbook, saw none');
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
