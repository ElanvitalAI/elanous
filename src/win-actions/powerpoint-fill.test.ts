import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import fill from './powerpoint-fill.js';

test('empty repeating rows cannot leave an invalid table and existing output is never overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppt-fill-'));
  try {
    const source = join(dir, 'source.pptx'), dest = join(dir, 'dest.pptx');
    const zip = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(zip, 'ppt/presentation.xml', Buffer.from('<p:presentation><p:sldSz cy="1000"/></p:presentation>'));
    XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide1.xml', Buffer.from('<p:sld><p:graphicFrame><p:xfrm><a:off y="500"/><a:ext cy="100"/></p:xfrm><a:tbl><a:tr h="100"><a:tc><a:p><a:r><a:t>{{#rows}}{{name}}</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>'));
    writeFileSync(source, XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }) as Buffer);
    const input = { template: source, file: dest, values: {}, rows: [] };
    const response = fill(input);
    expect(response.ok).toBe(false);
    writeFileSync(dest, 'existing');
    expect(fill({ ...input, rows: [{ name: 'One' }] }).ok).toBe(false);
    expect(readFileSync(dest).toString()).toBe('existing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
