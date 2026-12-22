import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExcelComError, runExcelComStep, type ExcelComPort, type ExcelStep } from '../../../office/excel-com-step.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const prefix = 'GOAL-OFFICE-RELAY-EXCEL-COM-STEP';
export async function exerciseExcelUnit(ctx: SimWorldScenarioContext, edge: 'proof' | 'missing-app' | 'locked',
  run: typeof runExcelComStep = runExcelComStep) {
  // Synthetic workbook storage belongs to this universe; COM is faked only at the unit port.
  const path = join(ctx.universeRoot, `workbook-${edge}-${ctx.engine}.json`);
  writeFileSync(path, JSON.stringify([['Item', 'Count'], ['Fixture', 1]]));
  const calls: string[] = [];
  const request: ExcelStep = { targetHandle: 'fixture-target', workbookHandle: 'fixture-workbook',
    sheet: 'Sheet1', range: 'A1:B2', writes: [{ cell: 'B2', value: 2 }] };
  const port: ExcelComPort = {
    async open(input) {
      calls.push('open');
      if (JSON.stringify(input) !== JSON.stringify({ targetHandle: 'fixture-target', workbookHandle: 'fixture-workbook', sheet: 'Sheet1' }))
        throw new Error('Unexpected target');
      if (edge !== 'proof') throw new ExcelComError(edge === 'locked' ? 'workbook-locked' : 'missing-app');
      const cells = JSON.parse(readFileSync(path, 'utf8'));
      return {
        async write(cell, value) {
          calls.push('write');
          if (cell !== 'B2') throw new Error('Unexpected cell');
          cells[1][1] = value;
        },
        async read(range) {
          calls.push('read');
          if (range !== 'A1:B2') throw new Error('Unexpected range');
          return structuredClone(cells);
        },
        async saveCloseAndHash() {
          calls.push('save-close-hash');
          writeFileSync(path, JSON.stringify(cells));
          return createHash('sha256').update(readFileSync(path)).digest('hex');
        },
        async release() { calls.push('release'); },
      };
    },
  };
  const row = await run(request, port);
  // Only status/route are telemetry; workbook values and handles stay out of logs.
  ctx.recorder.event('office.excel.unit', { status: row.status, route: row.route });
  const disk = readFileSync(path, 'utf8');
  const ok = edge === 'proof'
    ? row.status === 'completed' && row.route === 'handoff'
      && JSON.stringify(row.table) === '[["Item","Count"],["Fixture",2]]'
      && disk === '[["Item","Count"],["Fixture",2]]'
      && row.fileHash.algorithm === 'sha256'
      && row.fileHash.value === createHash('sha256').update(disk).digest('hex')
      && calls.join(',') === 'open,write,read,save-close-hash,release'
    : row.status === (edge === 'locked' ? 'workbook-locked' : 'missing-app')
      && row.route === (edge === 'locked' ? 'retry-later' : 'card')
      && calls.join(',') === 'open' && disk === '[["Item","Count"],["Fixture",1]]';
  return ok ? { ok: true as const } : { ok: false as const, diff: `Unexpected unit result for ${edge}` };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: `${prefix}-PROOF`, title: 'Excel unit writes a cell, extracts a table and hashes saved bytes',
    run: ctx => exerciseExcelUnit(ctx, 'proof') },
  { id: `${prefix}-MISSING-APP`, title: 'L2: missing Excel routes the unit to a card',
    run: ctx => exerciseExcelUnit(ctx, 'missing-app') },
  { id: `${prefix}-LOCKED`, title: 'L2: user workbook lock returns retry later without mutation or kill',
    run: ctx => exerciseExcelUnit(ctx, 'locked') },
];
