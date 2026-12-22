import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolvePowerShell, spawnWindowsPowerShell } from './win-powershell-child.cjs';

type Value = string | number | boolean | null;
export interface ExcelReport {
  file: string;
  sheet: string;
  table: string;
  write: { row: number; column: number; value: string | number };
}

type ExcelCom = (job: ExcelReport) =>
  | { status: 'saved'; rows: Value[][] }
  | { status: 'missing-app' | 'locked' };

// Runs on the target member. Only the private child owns the Excel instance.
// Keep workbook data out of the command line and never attach to a user's session.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$j = [Console]::In.ReadToEnd() | ConvertFrom-Json -DateKind String
$type = [type]::GetTypeFromProgID('Excel.Application')
if (!$type) { '{"status":"missing-app"}'; return }
try {
  $probe = [IO.File]::Open($j.file, 'Open', 'ReadWrite', 'None')
  $probe.Dispose()
} catch {
  if (($_.Exception.GetBaseException().HResult -band 65535) -in 32,33) {
    '{"status":"locked"}'; return
  }
  throw
}
$excel = [Activator]::CreateInstance($type)
try {
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.EnableEvents = $false
  $excel.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
  $book = $excel.Workbooks.Open($j.file, 0, $false, 5, '', '', $true)
  try {
    if ($book.ReadOnly) { '{"status":"locked"}'; return }
    $sheet = $book.Worksheets.Item($j.sheet)
    $range = $sheet.ListObjects.Item($j.table).Range
    $values = $range.Value2
    $rows = [Collections.Generic.List[object]]::new()
    if ($values -is [array]) {
      for ($r = 1; $r -le $values.GetLength(0); $r++) {
        $line = [Collections.Generic.List[object]]::new()
        for ($c = 1; $c -le $values.GetLength(1); $c++) { $line.Add($values[$r,$c]) }
        $rows.Add($line)
      }
    } else { $rows.Add(@($values)) }
    $cell = $sheet.Cells.Item([int]$j.write.row, [int]$j.write.column)
    if ($j.write.value -is [string]) {
      $cell.NumberFormat = '@'
      $cell.Value2 = $j.write.value
    } else { $cell.Value2 = [double]$j.write.value }
    $book.Save()
    if (!$book.Saved) { throw 'Excel did not save the report' }
  } finally { $book.Close($false) }
} finally { $excel.Quit() }
@{ status = 'saved'; rows = $rows } | ConvertTo-Json -Depth 5 -Compress
`;

const privateExcel: ExcelCom = job => {
  const runtime = resolvePowerShell(process.env, { probe: () => null });
  if (!runtime.version) throw new Error('Private PowerShell 7 is required');
  const result = spawnWindowsPowerShell((file, args, env) => spawnSync(file, args, {
    env, windowsHide: true, encoding: 'utf8', input: JSON.stringify(job),
  }), ['-NonInteractive', '-STA', '-Command', script], process.env, runtime.file);
  if (result.status !== 0) throw new Error('Excel report failed');
  return JSON.parse(result.stdout);
};

export function runExcelReport(job: ExcelReport, com: ExcelCom = privateExcel) {
  const file = resolve(job.file);
  const { row, column, value } = job.write;
  if (!/\.xlsx$/i.test(file) || ![row, column].every(n => Number.isSafeInteger(n) && n > 0)
    || (typeof value !== 'string' && !Number.isFinite(value))) throw new Error('Invalid Excel report');
  const result = com({ ...job, file });
  if (result.status === 'missing-app') return { status: 'missing-app', route: 'card' } as const;
  if (result.status === 'locked') return { status: 'locked', route: 'retry-later' } as const;
  if (result.status !== 'saved' || !Array.isArray(result.rows)) throw new Error('Invalid Excel receipt');
  return {
    status: 'saved', table: { name: job.table, rows: result.rows },
    hash: { algorithm: 'sha256', digest: createHash('sha256').update(readFileSync(file)).digest('hex') },
  } as const;
}
