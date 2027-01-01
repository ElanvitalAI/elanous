import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-FINDS-WHAT-IS-WRONG',
  title: 'Check a workbook for mistakes',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, observed: unknown, expected: unknown) => {
      ctx.recorder.event('excel.check', { name, observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const book = XLSX.utils.book_new();
    const add = (name: string, rows: unknown[][]) => { const ws = XLSX.utils.aoa_to_sheet(rows); XLSX.utils.book_append_sheet(book, ws, name); return ws; };
    const errors = add('Errors', [['Amount'], [4]]); errors.A3 = { t: 'e', v: 7, f: '1/0' }; errors['!ref'] = 'A1:A3';
    add('Numbers', [['Amount'], [1], ['2'], [3]]);
    const sums = add('Costs', [['Amount'], [1], [2], [3], [4], [10]]); sums.A6 = { t: 'n', v: 3, f: 'SUM(A2:A3)' };
    const formulas = add('Formula', [['Result'], [2], [3], [4]]); formulas.A2 = { t: 'n', v: 2, f: '1+1' }; formulas.A4 = { t: 'n', v: 4, f: '2+2' };
    add('Rows', [['Name', 'Amount'], ['Pen', 4], ['Pen', 4]]);
    add('Dates', [['Date'], ['2025-02-01']]);
    const hidden = add('Hidden', [['Name'], ['Secret']]); hidden['!rows'] = [{}, { hidden: true }];
    const file = join(ctx.universeRoot, 'costs.xlsx');
    XLSX.writeFile(book, file, { cellStyles: true });
    const run = async () => (await runAction('excel.check', { file }, { log: () => {} })).result as { ok?: boolean; result?: { findings: { check: string; sheet: string; cell: string; contents: string; why: string }[]; total: number; checksRun: string[] } };
    const receipt = await run();
    check('seven cells', receipt.result?.findings.map(x => [x.check, x.sheet, x.cell]), [['error_values', 'Errors', 'A3'], ['incomplete_sum', 'Costs', 'A6'], ['numeric_text', 'Numbers', 'A3'], ['constant_formula', 'Formula', 'A3'], ['duplicate_rows', 'Rows', 'A3'], ['text_date', 'Dates', 'A2'], ['hidden_content', 'Hidden', 'A2']]);
    check('total', receipt.result?.total, 7);
    check('contents and explanations', receipt.result?.findings.every(x => x.contents.length > 0 && x.why.includes('looks like')), true);
    const clean = XLSX.utils.book_new();
    const cleanSheet = XLSX.utils.aoa_to_sheet([['Amount'], [1], [2], [3]]);
    cleanSheet.A5 = { t: 'n', v: 6, f: 'SUM(A2:A4)' }; cleanSheet['!ref'] = 'A1:A5';
    XLSX.utils.book_append_sheet(clean, cleanSheet, 'Clean');
    XLSX.writeFile(clean, file);
    const cleanReceipt = await run();
    check('clean findings', cleanReceipt.result?.findings, []);
    check('checks run', cleanReceipt.result?.checksRun, ['error_values', 'incomplete_sum', 'numeric_text', 'constant_formula', 'duplicate_rows', 'text_date', 'future_date', 'hidden_content']);
    const subtotal = XLSX.utils.book_new();
    const subtotalSheet = XLSX.utils.aoa_to_sheet([['Amount'], [1], [2], [3], [4]]);
    subtotalSheet.A4 = { t: 'n', v: 1, f: 'SUM(A2:A2)' };
    XLSX.utils.book_append_sheet(subtotal, subtotalSheet, 'Subtotal');
    XLSX.writeFile(subtotal, file);
    check('subtotal is not a total', (await run()).result?.findings.filter(x => x.check === 'incomplete_sum'), []);
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];
