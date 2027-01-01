import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { runCrossOsReportEvent, type CheckedTable } from '../../../rtcu/multi-os/report-from-both.js';

const pairedNames = Array.from({ length: 39 }, (_, index) => `Account ${String(index + 1).padStart(2, '0')}`);

function sourceRows(names: readonly string[], format: 'en-US' | 'de-DE', offset: number) {
  return names.map((name, index) => ({ values: { Name: name, Amount: format === 'en-US' ? `${(1000 + index * 25).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : `${(1000 + index * 25).toLocaleString('de-DE', { minimumFractionDigits: 2 })}` }, source: { Name: `A${index + offset}`, Amount: `B${index + offset}` } }));
}

export const syntheticCrossOsEvent = (universeRoot: string, seed: number) => {
  const windowsNames = [...pairedNames, 'Windows only'];
  const macNames = [...pairedNames, 'Mac only A', 'Mac only B', 'Mac only C'];
  const windows: CheckedTable = { os: 'windows', file: `C:\\Accounts\\windows-${seed}.xlsx`, columns: ['Name', 'Amount'], numberFormat: 'en-US', rows: sourceRows(windowsNames, 'en-US', 2) };
  const mac: CheckedTable = { os: 'mac', file: join(universeRoot, `mac-budget-${seed}.xlsx`), columns: ['Name', 'Amount'], numberFormat: 'de-DE', rows: sourceRows(macNames, 'de-DE', 2) };
  return { type: 'cross-os-report-from-both' as const, windows, mac, keyColumn: 'Name', valueColumn: 'Amount', output: { markdownPath: join(universeRoot, `report-${seed}.md`), xlsxPath: join(universeRoot, `report-${seed}.xlsx`) } };
};

function failure(expected: string, observed: string) { return { ok: false as const, diff: `Expected ${expected}; observed ${observed}.` }; }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-REPORT-FROM-BOTH',
  title: 'One report keeps every Windows and Mac figure with its source',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext) {
    const seed = Math.max(1, Math.floor(ctx.seed));
    const result = runCrossOsReportEvent(syntheticCrossOsEvent(ctx.universeRoot, seed));
    ctx.recorder.event('rtcu.cross-os-report-from-both', { seed, windowsRows: result.sums.windowsRows, macRows: result.sums.macRows });
    const expected = '40 Windows rows, 42 Mac rows, 39 pairs, one Windows-only row, three Mac-only rows, source links, and independently confirmed sums';
    const observed = `${result.sums.windowsRows} Windows rows, ${result.sums.macRows} Mac rows, ${result.rows.filter(row => row.status === 'paired').length} pairs, ${result.rows.filter(row => row.status === 'windows-only').length} Windows-only, ${result.rows.filter(row => row.status === 'mac-only').length} Mac-only, status ${result.status}`;
    if (result.status !== 'complete' || result.sums.windowsRows !== 40 || result.sums.macRows !== 42 || result.rows.filter(row => row.status === 'paired').length !== 39 || result.rows.filter(row => row.status === 'windows-only').length !== 1 || result.rows.filter(row => row.status === 'mac-only').length !== 3) return failure(expected, observed);
    if (result.sums.windows !== result.independentSums.windows || result.sums.mac !== result.independentSums.mac || result.sums.difference !== result.independentSums.difference) return failure('the report sums equal a second calculation', `report ${JSON.stringify(result.sums)} versus independent ${JSON.stringify(result.independentSums)}`);
    if (!result.markdownPath || !result.xlsxPath || !result.rows.every(row => row.windows?.source && row.mac?.source || row.windows?.source || row.mac?.source)) return failure('each measured figure has a source and both Mac artifacts exist', 'a source or artifact path was missing');
    return { ok: true };
  },
}];
