import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';

type Input = { file: string; sheet: string; teamColumn: string; sumColumn: string; outputDir: string };

export default function splitExcel(value: unknown) {
  let staging: string | undefined;
  try {
    const input = value as Input;
    if (!input || ![input.file, input.sheet, input.teamColumn, input.sumColumn, input.outputDir].every(x => typeof x === 'string' && x.length > 0) || !/\.xlsx$/i.test(input.file)) throw Error('Provide a workbook, sheet, team column, sum column and output directory.');
    const source = XLSX.readFile(input.file, { cellDates: true });
    const sheet = source.Sheets[input.sheet];
    if (!sheet?.['!ref']) throw Error('The source sheet is missing or empty.');
    const range = XLSX.utils.decode_range(sheet['!ref']);
    const cell = (r: number, c: number) => sheet[XLSX.utils.encode_cell({ r, c })];
    const headers = Array.from({ length: range.e.c - range.s.c + 1 }, (_, i) => cell(range.s.r, range.s.c + i)?.v);
    const teamIndex = headers.indexOf(input.teamColumn), sumIndex = headers.indexOf(input.sumColumn);
    if (teamIndex < 0 || sumIndex < 0 || headers.lastIndexOf(input.teamColumn) !== teamIndex || headers.lastIndexOf(input.sumColumn) !== sumIndex) throw Error('Column names must exist and be unique.');
    const groups = new Map<string, { team: string | null; rows: XLSX.CellObject[][]; places: number[]; sum: number }>();
    let sourceSum = 0, sourceRows = 0;
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      const row = headers.map((_, i) => cell(r, range.s.c + i));
      const raw = row[teamIndex]?.v;
      if (raw != null && typeof raw !== 'string') throw Error('Team values must be text or empty.');
      const team = raw == null || raw === '' ? null : raw;
      const amount = row[sumIndex]?.v;
      if (typeof amount !== 'number' || !Number.isFinite(amount)) throw Error('Every sum value must be a number.');
      const key = JSON.stringify(team);
      let group = groups.get(key);
      if (!group) { group = { team, rows: [], places: [], sum: 0 }; groups.set(key, group); }
      group.rows.push(row); group.places.push(sourceRows); group.sum += amount; sourceSum += amount; sourceRows++;
    }
    // Stage a whole run in its own directory. A killed process can leave this hidden
    // directory, but cannot publish incomplete workbooks as deliverables.
    const runId = randomUUID();
    staging = join(input.outputDir, `.excel-split-${runId}.tmp`);
    const destination = join(input.outputDir, `excel-split-${runId}`);
    mkdirSync(staging);
    const occupied = new Set<string>();
    const files = [];
    // What the files hold, at the row of the source it came from: decimals added in another order end in other last digits.
    const readBack: number[] = [];
    for (const group of groups.values()) {
      let base = (group.team ?? '(미지정)').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '') || '_';
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = `_${base}`;
      base = base.slice(0, 120).replace(/[. ]+$/g, '') || '_';
      let n = 0, name: string, fd: number;
      while (true) {
        name = `${base}${n ? ` (${n})` : ''}.xlsx`;
        if (occupied.has(name.toLowerCase())) { n++; continue; }
        try { fd = openSync(join(staging, name), 'wx'); break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') { n++; continue; } throw error; }
      }
      occupied.add(name.toLowerCase());
      const path = join(staging, name);
      const out: XLSX.WorkSheet = {};
      const rows = [headers.map((_, i) => cell(range.s.r, range.s.c + i)), ...group.rows];
      rows.forEach((row, r) => row.forEach((original, c) => {
        if (!original) return;
        const copy = { ...original }; delete copy.f; delete copy.F;
        out[XLSX.utils.encode_cell({ r, c })] = copy;
      }));
      out['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: headers.length - 1 } });
      const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, out, input.sheet);
      try { writeFileSync(fd!, XLSX.write(book, { type: 'buffer', bookType: 'xlsx', cellDates: true })); } finally { closeSync(fd!); }
      const reopened = XLSX.readFile(path, { cellDates: true }).Sheets[input.sheet];
      if (!reopened?.['!ref'] || XLSX.utils.decode_range(reopened['!ref']).e.r !== group.rows.length) throw Error('Output row count verification failed.');
      let sum = 0;
      for (let r = 1; r <= group.rows.length; r++) {
        const team = reopened[XLSX.utils.encode_cell({ r, c: teamIndex })]?.v;
        const amount = reopened[XLSX.utils.encode_cell({ r, c: sumIndex })]?.v;
        if ((team == null || team === '' ? null : team) !== group.team || typeof amount !== 'number' || !Number.isFinite(amount)) throw Error('Output team isolation verification failed.');
        sum += amount; readBack[group.places[r - 1]!] = amount;
      }
      if (sum !== group.sum) throw Error('Output sum verification failed.');
      files.push({ file: join(destination, name), team: group.team ?? '(미지정)', missing: group.team === null, rows: group.rows.length, sum });
    }
    const totalRows = files.reduce((n, item) => n + item.rows, 0);
    const totalSum = readBack.reduce((n, amount) => n + amount, 0);
    if (totalRows !== sourceRows || !Number.isFinite(sourceSum) || totalSum !== sourceSum) throw Error('Output totals do not reconcile with the source.');
    const whitespaceDifferences = [...groups.values()].filter(a => a.team !== null && [...groups.values()].some(b => b.team !== null && b.team !== a.team && b.team.trim() === a.team!.trim())).map(x => x.team);
    renameSync(staging, destination);
    staging = undefined;
    return { ok: true, result: { files, sourceRows, sourceSum, whitespaceDifferences } };
  } catch (error) {
    if (staging) { try { rmSync(staging, { recursive: true, force: true }); } catch {} }
    return { ok: false, error: { code: 'EXCEL_SPLIT_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(splitExcel(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'EXCEL_SPLIT_FAILED', message: error instanceof Error ? error.message : String(error) } })); }
}
