import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import * as XLSX from 'xlsx';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { _getShellApproverForTesting, setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-SUMMARY-BY-GROUP',
  title: 'Sales per branch and month as a table with formulas',
  async run(ctx) {
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const oldApprover = _getShellApproverForTesting();
    const output: string[] = [];
    const check = (observed: unknown, expected: unknown, name: string) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) throw Error(`${name}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
    };
    try {
      const file = join(ctx.universeRoot, 'sales.xlsx');
      const inputFile = join(ctx.universeRoot, 'input.json');
      const workbook = XLSX.utils.book_new();
      const data: unknown[][] = [['Branch', 'Month', 'Amount']];
      // source: EXCEL-SUMMARY-BY-GROUP done-when (1000 rows)
      for (let i = 0; i < 1000; i++) data.push([i % 2 ? 'B' : 'A*"', new Date(Date.UTC(2025, i % 4 < 2 ? 0 : 2, 1)), 1]);
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(data), 'Sales');
      XLSX.writeFile(workbook, file);
      const before = readFileSync(file);
      writeFileSync(inputFile, JSON.stringify({ file, rows: 'Branch', columns: { field: 'Month', group: 'month' }, value: 'Amount', how: 'sum' }));
      console.log = (...args) => output.push(args.join(' '));
      console.error = () => {};
      setShellApprover(async () => 'allow-once');
      const cli = new Command();
      registerWinDoCommands(cli, { root: process.cwd(), configRoot: ctx.universeRoot });
      await cli.parseAsync(['node', 'eln', 'win', 'do', 'excel.group', '--input', inputFile]);
      const response = JSON.parse(output[0] ?? 'null');
      check(response?.ok, true, 'shipped action succeeds');
      check(response?.result?.result?.sourceSum, 1000, 'source total');
      check(readFileSync(file).equals(before), true, 'source workbook preserved');
      const result = XLSX.readFile(response.result.result.file);
      check(result.SheetNames, ['Sales', '요약'], 'source and summary sheets');
      const sheet = result.Sheets['요약']!;
      check(sheet.C1?.v, '2025-02', 'empty month label');
      for (const [cell, expected] of Object.entries({ B2: 250, C2: 0, D2: 250, E2: 500, B3: 250, C3: 0, D3: 250, E3: 500, B4: 500, C4: 0, D4: 500, E4: 1000 })) {
        check(sheet[cell]?.v, expected, `${cell} value`);
        check(typeof sheet[cell]?.f, 'string', `${cell} formula`);
      }
      for (const [cell, branch, start, end] of [
        ['B2', '"=A~*"""', '45658', '45689'], ['C2', '"=A~*"""', '45689', '45717'], ['D2', '"=A~*"""', '45717', '45748'],
        ['B3', '"=B"', '45658', '45689'], ['C3', '"=B"', '45689', '45717'], ['D3', '"=B"', '45717', '45748'],
      ] as const) {
        const expected = `SUMIFS('Sales'!$C$2:$C$1001,'Sales'!$A$2:$A$1001,${branch},'Sales'!$B$2:$B$1001,">="&${start},'Sales'!$B$2:$B$1001,"<"&${end})`;
        check(sheet[cell]?.f, expected, `${cell} source formula`);
      }
      for (const [cell, expected] of Object.entries({ E2: 'SUM(B2:D2)', E3: 'SUM(B3:D3)', B4: 'SUM(B2:B3)', C4: 'SUM(C2:C3)', D4: 'SUM(D2:D3)', E4: 'SUM(E2:E3)' })) {
        check(sheet[cell]?.f, expected, `${cell} total formula`);
      }
      ctx.recorder.event('excel.group.summary', { ok: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      setShellApprover(oldApprover); console.log = oldLog; console.error = oldError; process.exitCode = oldExit;
    }
  },
}];
