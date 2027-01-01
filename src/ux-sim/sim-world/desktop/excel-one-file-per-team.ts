import { mkdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { Command } from 'commander';
import * as XLSX from 'xlsx';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-ONE-FILE-PER-TEAM', title: 'Split workbook rows by team',
  async run(ctx) {
    const log = console.log, error = console.error, exit = process.exitCode;
    const output: string[] = [];
    const check = (ok: boolean, expected: string, observed: unknown) => { if (!ok) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
    try {
      const file = join(ctx.universeRoot, 'source.xlsx'), dir = join(ctx.universeRoot, 'out'), event = join(ctx.universeRoot, 'event.json');
      mkdirSync(dir);
      const teams = ['A/B', 'A?B', 'North', 'North ', null];
      const rows = [['Team', 'Amount', 'Date', 'ID'], ...Array.from({ length: 300 }, (_, i) => [teams[i % 5], i + 1, new Date('2024-01-02T00:00:00Z'), `row-${i + 1}`])];
      const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), 'Data'); XLSX.writeFile(book, file, { cellDates: true });
      writeFileSync(event, JSON.stringify({ file, sheet: 'Data', teamColumn: 'Team', sumColumn: 'Amount', outputDir: dir }));
      console.log = (...v) => output.push(v.join(' ')); console.error = () => {}; setShellApprover(async () => 'allow-once');
      const program = new Command(); registerWinDoCommands(program);
      await program.parseAsync(['node', 'eln', 'win', 'do', 'excel.split', '--input', event]);
      const response = JSON.parse(output[0] ?? '{}');
      check(response.ok === true && response.result?.ok === true, 'successful split action', response);
      const result = response.result.result;
      check(result.files.length === 5 && result.sourceRows === 300 && result.sourceSum === 45150, 'five files, 300 rows, sum 45150', result);
      check(JSON.stringify(result.whitespaceDifferences) === JSON.stringify(['North', 'North ']), 'both whitespace-distinct teams reported', result.whitespaceDifferences);
      check(result.files.map((x: { file: string }) => basename(x.file)).join('|') === 'A_B.xlsx|A_B (1).xlsx|North.xlsx|North (1).xlsx|(미지정).xlsx', 'safe collision-numbered filenames', result.files);
      const seen = new Set<string>();
      for (const [i, item] of result.files.entries()) {
        check(item.rows === 60 && item.sum === [8910, 8970, 9030, 9090, 9150][i] && item.missing === (i === 4), 'per-file rows, sum and missing marker', item);
        const sheet = XLSX.readFile(item.file, { cellDates: true }).Sheets.Data!;
        check(sheet['!ref'] === 'A1:D61', 'header and 60 rows in reopened workbook', sheet['!ref']);
        for (let r = 2; r <= 61; r++) {
          const team = sheet[`A${r}`]?.v ?? null, amount = sheet[`B${r}`], date = sheet[`C${r}`], id = sheet[`D${r}`];
          check(team === teams[i], `team ${JSON.stringify(teams[i])} only`, team);
          check(amount?.t === 'n' && date?.t === 'd' && date.v.toISOString().slice(0, 10) === '2024-01-02' && id?.t === 's', 'number, date and text types', [amount, date, id]);
          const number = Number(id.v.slice(4));
          check(number >= 1 && number <= 300 && (number - 1) % 5 === i && amount.v === number && !seen.has(id.v), 'unique source row with matching amount and team', [id.v, amount.v]);
          seen.add(id.v);
        }
      }
      check(seen.size === 300, 'all 300 unique rows', seen.size);
      // Amounts with decimals, the teams mixed: adding them team by team ends in another last digit than adding them row by row.
      const small = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(small, XLSX.utils.aoa_to_sheet([['Team', 'Amount'], ['A', 0.1], ['B', 0.2], ['A', 0.3], ['B', 1234567.89], ['A', -0.7]]), 'Data'); XLSX.writeFile(small, file);
      await program.parseAsync(['node', 'eln', 'win', 'do', 'excel.split', '--input', event]);
      const decimals = JSON.parse(output[1] ?? '{}').result;
      check(decimals?.ok === true && decimals.result.files.length === 2 && decimals.result.sourceRows === 5, 'decimals split into two files', decimals);
      ctx.recorder.event('excel.split.verified', { ok: true });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
    finally { console.log = log; console.error = error; process.exitCode = exit; setShellApprover(null); }
  },
}];
