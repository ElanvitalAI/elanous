import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { extractHwpxBytes } from './extractors-hwpx';
import { createContextRegistry, tokenizeInput } from './context';
import { loadAttachment } from './extractors';
import { dispatchRead } from './boot/daemon-tools/read';

const mime = 'application/hwp+zip';
const pkg = `<opf:package xmlns:opf="urn:opf"><opf:manifest><opf:item id="later" href="section1.xml"/><opf:item id="first" href="section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="first"/><opf:itemref idref="later"/></opf:spine></opf:package>`;
const section = `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run><hp:t>제목</hp:t><hp:tbl><hp:tr><hp:tc><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="2" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>품목</hp:t></hp:run></hp:p></hp:subList></hp:tc><hp:tc><hp:cellAddr colAddr="2" rowAddr="0"/><hp:subList><hp:p><hp:run><hp:t>가격</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr><hp:tr><hp:tc><hp:cellAddr colAddr="0" rowAddr="1"/><hp:subList><hp:p><hp:run><hp:t>의자</hp:t></hp:run></hp:p></hp:subList></hp:tc><hp:tc><hp:cellAddr colAddr="2" rowAddr="1"/><hp:subList><hp:p><hp:run><hp:t>3000</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl><hp:t>다음</hp:t><hp:footNote><hp:subList><hp:p><hp:run><hp:t>각주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:run></hp:p></hs:sec>`;
const second = `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run><hp:t>두 번째</hp:t></hp:run></hp:p></hs:sec>`;
const expected = '제목\nR1C1: 품목 | R1C3: 가격\nR2C1: 의자 | R2C3: 3000\n다음\n각주\n두 번째';
function zip(entries: Record<string, string>): Buffer {
  const cfb = XLSX.CFB.utils.cfb_new();
  for (const [name, value] of Object.entries(entries)) XLSX.CFB.utils.cfb_add(cfb, name, Buffer.from(value));
  return XLSX.CFB.write(cfb, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
}
function fixture(extra: Record<string, string> = {}) { return zip({ mimetype: mime, 'Contents/content.hpf': pkg, 'Contents/section0.xml': section, 'Contents/section1.xml': second, ...extra }); }

test('both attachment paths preserve ordered sections, merged table rows, and notes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwpx-'));
  try {
    const path = join(dir, 'test.hwpx'); writeFileSync(path, fixture());
    const result = await dispatchRead({ file_path: path }, { cwd: dir, signal: new AbortController().signal });
    expect(result.content).toBe(expected);
    const reg = createContextRegistry(); tokenizeInput(path, reg);
    const att = [...reg.attachments.values()][0]; expect(att).toBeDefined();
    await loadAttachment(att!); expect(att!.text).toBe(expected);
    await loadAttachment(att!); expect(att!.text).toBe(expected);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('table cells use addresses even when XML order differs, and duplicate merged anchors appear once', () => {
  const cell = (row: number, col: number, text: string) => `<hp:tc><hp:cellAddr rowAddr="${row}" colAddr="${col}"/><hp:subList><hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList></hp:tc>`;
  // Rows are ordered by their addresses, and cells within each row by column.
  const ordered = `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run><hp:tbl><hp:tr>${cell(1, 1, 'D')}${cell(1, 0, 'C')}</hp:tr><hp:tr>${cell(0, 1, 'B')}${cell(0, 0, 'A')}</hp:tr><hp:tr>${cell(0, 0, 'A')}</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>`;
  expect(extractHwpxBytes(fixture({ 'Contents/section0.xml': ordered }))).toBe('R1C1: A | R1C2: B\nR2C1: C | R2C2: D\n두 번째');
});

test('rejects wrong MIME, damaged archives, oversized expansion, encryption and unsafe XML', () => {
  expect(() => extractHwpxBytes(fixture({ mimetype: 'application/zip' }))).toThrow('MIME');
  expect(() => extractHwpxBytes(Buffer.from('not zip'))).toThrow('Invalid');
  expect(() => extractHwpxBytes(fixture({ 'huge.txt': 'x'.repeat(20 * 1024 * 1024 + 1) }))).toThrow('expanded size limit');
  expect(() => extractHwpxBytes(fixture({ 'META-INF/manifest.xml': '<m:manifest xmlns:m="x"><m:encryption-data/></m:manifest>' }))).toThrow('password-protected');
  expect(() => extractHwpxBytes(fixture({ 'Contents/section0.xml': '<!DOCTYPE x [<!ENTITY x "hi">]><x>&x;</x>' }))).toThrow('Invalid');
});
