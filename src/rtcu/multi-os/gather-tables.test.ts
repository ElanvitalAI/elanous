import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, linkSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { gatherTables } from './gather-tables.js';

test('orders by expected part, takes moved part once, preserves identical input rows and names mismatches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gather-table-'));
  try {
    const a = join(dir, 'a.csv'), b = join(dir, 'b.csv'), moved = join(dir, 'moved.csv'), c = join(dir, 'c.csv');
    writeFileSync(a, 'code,value\n001,12345678901234567890\n001,12345678901234567890\n');
    writeFileSync(b, 'code,value\n002,=literal\n'); writeFileSync(moved, 'code,value\n002,=literal\n');
    writeFileSync(c, 'code,value,extra\n003,x,y\n');
    const result = gatherTables(['A', 'B', 'C', 'D'], [
      { part: 'B', pc: 'second', file: b }, { part: 'B', pc: 'moved', file: moved },
      { part: 'C', pc: 'third', file: c }, { part: 'A', pc: 'first', file: a },
    ], { csv: join(dir, 'out.csv'), xlsx: join(dir, 'out.xlsx') });
    expect(result.summary).toBe('2 of 4 parts included; missing: D; mismatched headings: C; incomplete');
    const expected = [ ['PC', 'Part', 'code', 'value'], ['first', 'A', '001', '12345678901234567890'],
      ['first', 'A', '001', '12345678901234567890'], ['second', 'B', '002', '=literal'], [result.summary] ];
    for (const file of [result.csv, result.xlsx]) {
      const wb = file.endsWith('.csv') ? XLSX.read(readFileSync(file, 'utf8'), { type: 'string', raw: true }) : XLSX.readFile(file);
      expect(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: true })).toEqual(expected);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('table page escapes untrusted values and contains eight empty places', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gather-page-'));
  try {
    const file = join(dir, 'input.csv');
    writeFileSync(file, 'item,sales\n<script>,10\n');
    const result = gatherTables(['A'], [{ part: 'A', pc: '<shop>', file }], { csv: join(dir, 'out.csv'), xlsx: join(dir, 'out.xlsx') });
    expect(result.pageHtml).toContain('<td>&lt;shop&gt;</td>');
    expect(result.pageHtml).toContain('<td>&lt;script&gt;</td>');
    expect(result.pageHtml).not.toContain('<script>');
    expect(result.pageHtml.match(/<div data-place="[1-8]"><\/div>/g)?.length).toBe(8);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('one physical file cannot stand for two different parts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gather-table-'));
  try {
    const file = join(dir, 'one.csv');
    writeFileSync(file, 'code,value\nA,10\n');
    const hard = join(dir, 'hard.csv'), symbolic = join(dir, 'symbolic.csv');
    linkSync(file, hard); symlinkSync(file, symbolic);
    for (const alias of [file, hard, symbolic]) {
      expect(() => gatherTables(['A', 'B'], [
        { part: 'A', pc: 'one', file }, { part: 'B', pc: 'two', file: alias },
      ], { csv: join(dir, 'out.csv'), xlsx: join(dir, 'out.xlsx') })).toThrow('One result file was submitted for different parts');
    }
    const independent = join(dir, 'independent.csv');
    writeFileSync(independent, 'code,value\nA,10\n');
    expect(gatherTables(['A', 'B'], [
      { part: 'A', pc: 'one', file }, { part: 'B', pc: 'two', file: independent },
    ], { csv: join(dir, 'out.csv'), xlsx: join(dir, 'out.xlsx') }).included).toEqual(['A', 'B']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('broken and unreadable parts are excluded instead of counted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gather-table-'));
  try {
    const a = join(dir, 'a.csv'), bad = join(dir, 'bad.csv');
    writeFileSync(a, 'h\nx\n'); writeFileSync(bad, 'h\n"unfinished');
    const result = gatherTables(['A', 'B', 'C'], [ { part: 'A', pc: 'one', file: a }, { part: 'B', pc: 'two', file: bad }, { part: 'C', pc: 'three', file: join(dir, 'absent') } ], { csv: join(dir, 'o.csv'), xlsx: join(dir, 'o.xlsx') });
    expect(result.missing).toEqual(['B', 'C']);
    expect(result.summary).toBe('1 of 3 parts included; missing: B, C; incomplete');
    expect(result.pageHtml).toContain('1 of 3 parts included; missing: B, C; incomplete');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
