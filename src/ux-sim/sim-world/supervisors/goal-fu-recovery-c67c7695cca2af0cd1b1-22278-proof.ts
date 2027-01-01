import { deepStrictEqual, equal } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { runExcelComStep, type ExcelComPort } from '../../../office/excel-com-step.js';
import { syncJobTray, type TraySide, type TrayTransfer } from '../../../rtcu/multi-os/job-tray.js';
import type { SimWorldScenario } from '../types.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function workbookBytes(): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Quarter', 'Revenue'], ['Q4', 100]]), 'Revenue');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

function side(dir: string): TraySide {
  return {
    async list() { return Object.fromEntries(readdirSync(dir).map(name => [name, digest(readFileSync(join(dir, name)))])); },
    async read(name) { return readFileSync(join(dir, name)); },
    async put(name, bytes, expected, signal) {
      if (signal.aborted) throw Error('stopped');
      const path = join(dir, name);
      equal(existsSync(path) ? digest(readFileSync(path)) : null, expected);
      writeFileSync(path, bytes);
    },
    async remove(name, expected, signal) {
      if (signal.aborted) throw Error('stopped');
      const path = join(dir, name);
      equal(digest(readFileSync(path)), expected);
      unlinkSync(path);
    },
  };
}

async function run(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const input = 'Revenue.xlsx', output = 'Revenue - tidied.xlsx';
  const macDir = join(ctx.universeRoot, 'mac'), windowsDir = join(ctx.universeRoot, 'windows');
  mkdirSync(macDir); mkdirSync(windowsDir);
  writeFileSync(join(macDir, input), workbookBytes());
  const originalHash = digest(readFileSync(join(macDir, input)));
  const mac = side(macDir), windows = side(windowsDir);
  const signal = new AbortController().signal;
  const transfers: TrayTransfer[] = [];
  const baseline = await syncJobTray({}, { mac, windows }, signal, row => transfers.push(row));
  equal(digest(readFileSync(join(windowsDir, input))), originalHash);
  let released = false;
  const port: ExcelComPort = {
    async open(request) {
      deepStrictEqual(request, { targetHandle: 'windows-pc-01', workbookHandle: input, sheet: 'Revenue' });
      const book = XLSX.read(readFileSync(join(windowsDir, input)), { type: 'buffer' });
      const sheet = book.Sheets[request.sheet]!;
      return {
        async write(cell, value) { XLSX.utils.sheet_add_aoa(sheet, [[value]], { origin: cell }); },
        async read(range) { return XLSX.utils.sheet_to_json<(string | number | boolean | null)[]>(sheet, { header: 1, range, defval: null }); },
        async saveCloseAndHash() {
          const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
          writeFileSync(join(windowsDir, output), bytes);
          return digest(bytes);
        },
        async release() { released = true; },
      };
    },
  };
  const result = await runExcelComStep({ targetHandle: 'windows-pc-01', workbookHandle: input, sheet: 'Revenue', range: 'A1:B2', writes: [{ cell: 'B2', value: 150 }] }, port);
  equal(result.status, 'completed');
  equal(released, true);
  await syncJobTray(baseline, { mac, windows }, signal, row => transfers.push(row));
  equal(digest(readFileSync(join(macDir, input))), originalHash);
  const returned = XLSX.read(readFileSync(join(macDir, output)), { type: 'buffer' });
  deepStrictEqual(XLSX.utils.sheet_to_json(returned.Sheets.Revenue!, { header: 1 }), [['Quarter', 'Revenue'], ['Q4', 150]]);
  deepStrictEqual(transfers.map(({ from, to, name }) => [from, to, name]), [['mac', 'windows', input], ['windows', 'mac', output]]);
  ctx.recorder.event('winmac.workbook-roundtrip', { input, output, transfers: transfers.length });
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-FU-RECOVERY-C67C7695CCA2AF0CD1B1-22278-PROOF', title: 'A workbook travels to Windows and returns tidied', run },
  { id: 'REBUILD-PR-62916-PROOF', title: 'A workbook travels to Windows and returns tidied', run },
];
