import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import * as XLSX from 'xlsx';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-FILE-WITHOUT-EXCEL', title: 'Create typed Excel workbooks without Office',
  async run(ctx) {
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const out: string[] = [];
    const check = (ok: boolean, expected: string, observed: unknown) => { if (!ok) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
    try {
      const file = join(ctx.universeRoot, 'sales.xlsx'), event = join(ctx.universeRoot, 'event.json');
      writeFileSync(file, 'keep');
      writeFileSync(event, JSON.stringify({ file, sheets: [
        { name: '매출', columns: [{ title: '상품명', type: 'text' }, { title: 'Amount', type: 'number' }, { title: 'Date', type: 'date' }], rows: [['=1+1', 2, '2024-01-02'], ['+plus', 3, '2024-01-03'], ['-minus', 0, '2024-01-04'], ['@user', 5, '2024-01-05']], total: ['Amount'] },
        { name: 'bad/name', columns: [{ title: 'Price', type: 'money' }], rows: [[7.5]] },
      ] }));
      console.log = (...v) => out.push(v.join(' ')); console.error = () => {};
      setShellApprover(async () => 'allow-once');
      const invoke = async (input?: unknown) => {
        if (input !== undefined) writeFileSync(event, JSON.stringify(input));
        out.length = 0; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program);
        await program.parseAsync(['node', 'eln', 'win', 'do', 'excel.make', '--input', event]);
        return { response: JSON.parse(out[0] ?? '{}'), exitCode: process.exitCode };
      };
      const { response } = await invoke();
      check(response.ok === true && response.result?.ok === true, 'successful action result', response);
      const result = response.result.result;
      check(result.file === join(ctx.universeRoot, 'sales (1).xlsx') && readFileSync(file, 'utf8') === 'keep', 'unused filename and original preserved', result);
      check(result.sheets[1].actual === 'bad_name', 'reported safe sheet name bad_name', result.sheets);
      const book = XLSX.readFile(result.file, { cellDates: true, cellStyles: true });
      check(JSON.stringify(book.SheetNames) === JSON.stringify(['매출', 'bad_name']), 'two named sheets', book.SheetNames);
      const s = book.Sheets['매출']!;
      const expectedCells: [string, string, string | number][] = [
        ['A1', 's', '상품명'], ['B1', 's', 'Amount'], ['C1', 's', 'Date'],
        ['A2', 's', '=1+1'], ['B2', 'n', 2], ['C2', 'd', '2024-01-02'],
        ['A3', 's', '+plus'], ['B3', 'n', 3], ['C3', 'd', '2024-01-03'],
        ['A4', 's', '-minus'], ['B4', 'n', 0], ['C4', 'd', '2024-01-04'],
        ['A5', 's', '@user'], ['B5', 'n', 5], ['C5', 'd', '2024-01-05'],
      ];
      for (const [address, type, value] of expectedCells) {
        const cell = s[address];
        const observed = cell?.t === 'd' && cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : cell?.v;
        check(cell?.t === type && observed === value, `${address} type ${type} value ${JSON.stringify(value)}`, cell);
      }
      const second = book.Sheets.bad_name!;
      check(second.A1?.t === 's' && second.A1.v === 'Price' && second.A2?.t === 'n' && second.A2.v === 7.5 && second['!ref'] === 'A1:A2', 'second sheet header and money row', second);
      check(s['!ref'] === 'A1:C6', 'first sheet has all four rows and total', s['!ref']);
      check(s.B6?.f === 'SUM(B2:B5)' && s.B6.v === 10, 'SUM(B2:B5) cached as 10', s.B6);
      check(['=1+1', '+plus', '-minus', '@user'].every((v, i) => s[`A${i + 2}`]?.t === 's' && s[`A${i + 2}`]?.v === v && !s[`A${i + 2}`]?.f), 'formula-looking text literal', [s.A2, s.A3, s.A4, s.A5]);
      check((s['!cols']?.[0]?.wch ?? 0) >= 8, 'Korean width at least 8', s['!cols']);
      const emptyFile = join(ctx.universeRoot, 'empty.xlsx');
      const empty = await invoke({ file: emptyFile, sheets: [{ name: 'Empty', columns: [{ title: 'Count', type: 'number' }], rows: [], total: ['Count'] }] });
      check(empty.exitCode === 0 && empty.response.ok === true && empty.response.result?.ok === true, 'empty rows accepted', empty);
      const emptyBook = XLSX.readFile(emptyFile);
      const emptySheet = emptyBook.Sheets.Empty!;
      check(emptySheet?.A1?.t === 's' && emptySheet.A1.v === 'Count' && emptySheet.A2?.t === 'n' && emptySheet.A2.v === 0 && emptySheet.A2.f === 'SUM(0)' && emptySheet['!ref'] === 'A1:A2', 'empty rows retain header and zero total', emptySheet);
      const badFile = join(ctx.universeRoot, 'invalid.xlsx');
      const invalidInputs: [string, unknown, string][] = [
        ['no sheets', { file: badFile, sheets: [] }, 'Expected an .xlsx file and at least one sheet'],
        ['empty object', {}, 'Expected an .xlsx file and at least one sheet'],
        ['wrong extension', { file: join(ctx.universeRoot, 'invalid.txt'), sheets: [{}] }, 'Expected an .xlsx file and at least one sheet'],
        ['empty columns', { file: badFile, sheets: [{ name: 'S', columns: [], rows: [] }] }, 'Invalid sheet'],
        ['wrong row length', { file: badFile, sheets: [{ name: 'S', columns: [{ title: 'N', type: 'number' }], rows: [[]] }] }, 'Row does not match columns'],
        ['wrong number type', { file: badFile, sheets: [{ name: 'S', columns: [{ title: 'N', type: 'number' }], rows: [['1']] }] }, 'Expected number'],
        ['invalid date', { file: badFile, sheets: [{ name: 'S', columns: [{ title: 'D', type: 'date' }], rows: [['2024-02-30']] }] }, 'Expected ISO date'],
        ['invalid total', { file: badFile, sheets: [{ name: 'S', columns: [{ title: 'T', type: 'text' }], rows: [], total: ['T'] }] }, 'Invalid total column'],
      ];
      for (const [label, input, message] of invalidInputs) {
        const failure = await invoke(input);
        check(failure.exitCode === 1 && failure.response.ok === false && failure.response.result?.ok === false && failure.response.result?.error?.code === 'EXCEL_MAKE_FAILED' && failure.response.result?.error?.message === message && !existsSync(badFile), `${label}: structured failure ${message} without workbook`, failure);
      }
      ctx.recorder.event('excel.workbook.created', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit; }
  },
}];
