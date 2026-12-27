import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonlTail, type JsonlTailState } from '../../../kit/incremental-tail/index.js';
import { readMeta, writeMeta } from '../../../kit/pr-facts/meta-batch.js';

type Row = { key: string; value: number };
const decode = (line: string): Row | null => {
  try { return JSON.parse(line) as Row; } catch { return null; }
};
const decision = (rows: readonly Row[]) => Object.fromEntries(rows.map(row => [row.key, row.value]));

function readDecision(file: string, state?: JsonlTailState<Row>) {
  return readJsonlTail(file, state, { decode });
}

describe('JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES', () => {
  test('reads only appended bytes and preserves the whole-read decision', () => {
    const root = mkdtempSync(join(tmpdir(), 'judge-big-store-'));
    try {
      const file = join(root, 'op-phase.ledger.jsonl');
      const line = JSON.stringify({ key: 'background', value: 1 }) + '\n';
      writeFileSync(file, line.repeat(Math.ceil(40_000_000 / line.length)));
      const first = readDecision(file);
      expect(first.kind).toBe('full');
      const before = decision(first.rows);
      appendFileSync(file, JSON.stringify({ key: 'cell-1', value: 2 }) + '\n');
      const second = readDecision(file, first.state ?? undefined);
      const whole = decision(readFileSync(file, 'utf8').trimEnd().split('\n').map(decode).filter((row): row is Row => row !== null));
      expect(decision(second.rows)).toEqual(whole);
      expect(whole).not.toEqual(before);
      expect(second.kind).toBe('append');
      expect(second.bytesRead).toBeLessThan(first.bytesRead / 10);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('rebuilds after rewrite or shrink and ignores a half-written final row', () => {
    const root = mkdtempSync(join(tmpdir(), 'judge-recovery-'));
    try {
      const file = join(root, 'records.jsonl');
      writeFileSync(file, '{"key":"a","value":1}\n{"key":"b","value":2}\n');
      const first = readDecision(file);
      writeFileSync(file, '{"key":"a","value":9}\n{"key":"broken","value":');
      const recovered = readDecision(file, first.state ?? undefined);
      expect(recovered.kind).toBe('full');
      expect(decision(recovered.rows)).toEqual({ a: 9 });
      expect(recovered.rows.some(row => row.key === 'broken')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('cold PR reads use one shard and preserve the legacy whole view', () => {
    const root = mkdtempSync(join(tmpdir(), 'judge-pr-shards-'));
    try {
      const file = join(root, 'pr-meta.json');
      const rows = { '101': { pr: 101, cell: 'one', payload: 'x'.repeat(2_000_000) }, '202': { pr: 202, cell: 'two', payload: 'y'.repeat(2_000_000) } } as never;
      writeMeta(file, rows);
      expect(readMeta(file, [101])).toEqual({ '101': rows['101'] });
      expect(readMeta(file, [202])).toEqual({ '202': rows['202'] });
      expect(readMeta(file)).toEqual(rows);
      expect(statSync(join(`${file}.d`, '101.json')).size).toBeLessThan(statSync(file).size / 2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
