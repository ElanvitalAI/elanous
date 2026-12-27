import { afterEach, expect, test } from 'bun:test';
import { closeSync, mkdtempSync, openSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as XLSX from 'xlsx';
import { acpApprovalGatedDispatch } from '../../../../src/acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../../src/acp/server.js';
import { saveAttachmentBlob } from '../../../../src/boot/attachment-store.js';
import { dispatchRead, READ_MAX_BYTES } from '../../../../src/boot/daemon-tools/read.js';
import { EXCEL_MAX_EXPANDED_BYTES, extractExcel } from '../../../../src/boot/daemon-tools/read-excel.js';
import { buildPromptUserContentFromAttachments } from './attachment-content.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const cwd = mkdtempSync(join(tmpdir(), 'excel-read-'));
  dirs.push(cwd);
  return { cwd, signal: new AbortController().signal };
}
function quote() {
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Item', 'Amount'], ['Chair', 43750], ['Zero', 0]]);
  sheet.B2 = { t: 'n', v: 43750, f: '250*175' };
  XLSX.utils.book_append_sheet(wb, sheet, 'Quote');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Tax', 3500]]), 'Taxes');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}

test('the attached quote reaches the authorized chat Read tool with all sheets and cached formula values', async () => {
  const ctx = setup();
  const saved = await saveAttachmentBlob({ blob: new Blob([quote()]), filename: 'quote.xlsx' });
  if (!saved.ok) throw new Error(saved.reason);
  dirs.push(dirname(saved.entry.path));
  const blocks = await buildPromptUserContentFromAttachments('What is the total?', [{ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` }], { baseUrl: 'http://local' });
  const sessionId = randomUUID();
  const dispatch = acpApprovalGatedDispatch({ sessionId, isAborted: () => false, requestApproval: async () => 'deny', promptBlocks: blocks } as unknown as AcpTurnContext,
    async (_name, args) => dispatchRead(args, { ...ctx, sessionId }), ctx.signal);
  const result = await dispatch('Read', { file_path: saved.entry.path }) as Awaited<ReturnType<typeof dispatchRead>>;
  expect(result.content).toContain('Sheet: "Quote"');
  expect(result.content).toContain('B2: 43750 [cached formula value]');
  expect(result.content).toContain('B3: 0');
  expect(result.content).toContain('Sheet: "Taxes"');
  expect(result.content).toContain('B1: 3500');
  expect(result.content).toContain('may be stale');
  expect(result.truncated).toBe(false);
  await expect(dispatchRead({ file_path: saved.entry.path }, { ...ctx, sessionId: randomUUID() })).rejects.toThrow('not attached in this conversation');
});

test('repeated and concurrent reads preserve the same values, without inventing a missing formula cache', async () => {
  const ctx = setup();
  const path = join(ctx.cwd, 'formula.xlsx');
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Amount', 0]]);
  sheet.A2 = { t: 'n', f: '1+1' };
  XLSX.utils.book_append_sheet(wb, sheet, 'Quote');
  writeFileSync(path, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  const first = await dispatchRead({ file_path: path }, ctx);
  const [second, third] = await Promise.all([dispatchRead({ file_path: path }, ctx), dispatchRead({ file_path: path }, ctx)]);
  expect(second.content).toBe(first.content);
  expect(third.content).toBe(first.content);
  expect(first.content).toContain('B1: 0');
  expect(first.content).not.toContain('A2: 2');
});

test('damaged and protected Excel files are refused rather than answered', async () => {
  const ctx = setup();
  const path = join(ctx.cwd, 'quote.xlsx');
  writeFileSync(path, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  await expect(dispatchRead({ file_path: path }, ctx)).rejects.toThrow(/Invalid, damaged, protected/);
  const corrupted = quote();
  corrupted[40] = corrupted[40]! ^ 1;
  writeFileSync(path, corrupted);
  await expect(dispatchRead({ file_path: path }, ctx)).rejects.toThrow();
});

test('a spreadsheet above the read limit is refused rather than truncated', async () => {
  const ctx = setup();
  const path = join(ctx.cwd, 'large.XLSX');
  closeSync(openSync(path, 'w'));
  truncateSync(path, READ_MAX_BYTES + 1);
  await expect(dispatchRead({ file_path: path }, ctx)).rejects.toThrow('larger than the 10 MB read limit');
});

test('compressed archive expansion is limited before parsing', () => {
  const archive = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(archive, '[Content_Types].xml', Buffer.from('x'));
  XLSX.CFB.utils.cfb_add(archive, 'xl/workbook.xml', Buffer.from('x'));
  XLSX.CFB.utils.cfb_add(archive, 'xl/huge.xml', Buffer.alloc(EXCEL_MAX_EXPANDED_BYTES + 1, 65));
  const input = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
  expect(input.length).toBeLessThan(READ_MAX_BYTES);
  expect(() => extractExcel(input)).toThrow('20 MB expanded size limit');
});
