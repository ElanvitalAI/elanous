import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveReaderPool } from './resolve-reader-pool.js';

test('reader stays open, rereads changes, replaces dead and outdated workers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-reader-'));
  const entry = join(dir, 'reader.ts'), log = join(dir, 'starts'), hold = join(dir, 'hold'), die = join(dir, 'die');
  writeFileSync(entry, `import {appendFileSync,existsSync,readFileSync,unlinkSync} from 'node:fs';
appendFileSync(${JSON.stringify(log)}, process.pid+'\\n');
process.on('message', q => {
 if(existsSync(${JSON.stringify(die)})) { unlinkSync(${JSON.stringify(die)}); process.exit(1); }
 const held=existsSync(${JSON.stringify(hold)}) && readFileSync(${JSON.stringify(hold)},'utf8')==='yes';
 process.send({id:q.id,result:{cars:held?[]:q.prs.map(pr=>({pr})),skipped:held?q.prs.map(pr=>({pr,why:'hold'})):[]}});
});`);
  const pool = resolveReaderPool({ timeoutMs: 5_000, size: 1, entry }); // 출처: #45405 worker startup bound for synthetic test
  try {
    expect((await pool.read([1], 1))?.cars.map(c => c.pr)).toEqual([1]);
    writeFileSync(hold, 'yes');
    expect((await pool.read([1], 1))?.skipped.map(s => s.why)).toEqual(['hold']);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
    rmSync(hold);
    writeFileSync(die, 'yes');
    expect((await pool.read([2], 1))?.cars.map(s => s.pr)).toEqual([2]);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);
    writeFileSync(entry, readFileSync(entry, 'utf8') + '\n');
    expect((await pool.read([3], 1))?.cars.map(s => s.pr)).toEqual([3]);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(3);
  } finally { pool.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('empty or malformed replies never authorize and a timeout is retried', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-reader-bad-'));
  const entry = join(dir, 'reader.ts'), log = join(dir, 'starts');
  writeFileSync(entry, `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(log)},'x'); process.on('message', () => {});`);
  const pool = resolveReaderPool({ timeoutMs: 300, size: 1, entry }); // 출처: #45405 synthetic timeout
  try {
    expect(await pool.read([1], 1)).toBeUndefined();
    expect(readFileSync(log, 'utf8')).toBe('xx');
  } finally { pool.close(); rmSync(dir, { recursive: true, force: true }); }
});
