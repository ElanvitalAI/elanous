import { resolve } from 'node:path';
import { resolvePowerShell } from '../platform/win-powershell-child.cjs';
import { runPowerShellText } from '../platform/win-ps-text.js';

interface ReadTable { file: string; sheet: string; table: string }
type Value = string | number | boolean | null;
type ReadReceipt = { status: 'read'; rows: Value[][] } | { status: 'missing-app' | 'locked' };

// A separate read-only Excel instance: never saves or updates external links.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$j = [Console]::In.ReadToEnd() | ConvertFrom-Json -DateKind String
$type = [type]::GetTypeFromProgID('Excel.Application')
if (!$type) { '{"status":"missing-app"}'; return }
$excel = [Activator]::CreateInstance($type)
try {
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.EnableEvents = $false
  $excel.AutomationSecurity = 3
  $book = $excel.Workbooks.Open($j.file, 0, $true, 5, '', '', $true)
  try {
    $values = $book.Worksheets.Item($j.sheet).ListObjects.Item($j.table).Range.Value2
    $rows = [Collections.Generic.List[object]]::new()
    if ($values -is [array]) {
      for ($r = 1; $r -le $values.GetLength(0); $r++) {
        $line = [Collections.Generic.List[object]]::new()
        for ($c = 1; $c -le $values.GetLength(1); $c++) { $line.Add($values[$r,$c]) }
        $rows.Add($line)
      }
    } else { $rows.Add(@($values)) }
    @{ status = 'read'; rows = $rows } | ConvertTo-Json -Depth 5 -Compress
  } finally { $book.Close($false) }
} finally { $excel.Quit() }
`;

function readExcel(input: ReadTable): ReadReceipt {
  const runtime = resolvePowerShell(process.env, { probe: () => null });
  if (!runtime.version) throw Error('Private PowerShell 7 is required');
  const child = runPowerShellText(script, JSON.stringify(input), runtime.version, runtime.file);
  if (child.error || child.status !== 0) throw Error('Excel table read failed');
  return JSON.parse(child.stdout);
}

export function readTable(input: ReadTable, run: (job: ReadTable) => ReadReceipt = readExcel) {
  if (!input || typeof input.file !== 'string' || !/\.xlsx$/i.test(input.file)
    || typeof input.sheet !== 'string' || !input.sheet || typeof input.table !== 'string' || !input.table
    || 'write' in input) {
    return { ok: false, error: { code: 'invalid-input', message: 'Provide a workbook, sheet and table without a cell change.' } };
  }
  try {
    const receipt = run({ file: resolve(input.file), sheet: input.sheet, table: input.table });
    if (receipt.status === 'missing-app') return { ok: false, error: { code: 'missing-excel', message: 'Excel is not installed. Use a computer with Excel or open the workbook in another spreadsheet application.' } };
    if (receipt.status !== 'read' || !Array.isArray(receipt.rows) || !receipt.rows.every(Array.isArray)) throw Error('Invalid Excel receipt');
    return { ok: true, result: { table: { name: input.table, rows: receipt.rows }, message: 'The table was read without changing the workbook.' } };
  } catch {
    return { ok: false, error: { code: 'read-failed', message: 'The table could not be read. Check the workbook and try again.' } };
  }
}

export default readTable;
