import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendDatedLedger } from './dated.js';

const modulePath = new URL('./dated.ts', import.meta.url).href;
function writer(path: string, name: string): Promise<number | null> {
  const code = `import { appendDatedLedger } from ${JSON.stringify(modulePath)}; for(let i=0;i<100;i++) appendDatedLedger(${JSON.stringify(path)}, JSON.stringify({id:${JSON.stringify(name)}+i})+'\\n');`;
  const child = spawn(process.execPath, ['-e', code], { stdio: 'inherit' });
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
}

test('concurrent writers move old records once and preserve every line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dated-ledger-'));
  try {
    const path = join(dir, 'work-next.jsonl');
    writeFileSync(path, '{"id":"old"}\n');
    utimesSync(path, new Date('2020-01-01T12:00:00Z'), new Date('2020-01-01T12:00:00Z'));
    expect(await Promise.all([writer(path, 'a'), writer(path, 'b')])).toEqual([0, 0]);
    const files = readdirSync(dir).filter(x => x === 'work-next.jsonl' || /^work-next\.jsonl\.2020-01-01/.test(x));
    expect(files.sort()).toEqual(['work-next.jsonl', 'work-next.jsonl.2020-01-01']);
    const lines = files.flatMap(x => readFileSync(join(dir, x), 'utf8').trim().split('\n').map(line => JSON.parse(line).id));
    expect(lines.length).toBe(201);
    expect(new Set(lines).size).toBe(201);
    expect(lines).toContain('old');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('existing dated file is never overwritten and interrupted move resumes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dated-ledger-'));
  try {
    const path = join(dir, 'git-ref-hygiene.jsonl');
    writeFileSync(`${path}.2020-01-01`, 'first\n');
    writeFileSync(path, 'second\n');
    utimesSync(path, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
    appendDatedLedger(path, 'third\n');
    expect(readFileSync(`${path}.2020-01-01`, 'utf8')).toBe('first\n');
    expect(readFileSync(`${path}.2020-01-01.1`, 'utf8')).toBe('second\n');
    // A process stopped after the rename and before append leaves no active file.
    renameSync(path, `${path}.2020-01-02`);
    appendDatedLedger(path, 'resumed\n');
    expect(readFileSync(path, 'utf8')).toBe('resumed\n');
    expect(readFileSync(`${path}.2020-01-02`, 'utf8')).toBe('third\n');
    expect(readFileSync(`${path}.2020-01-01.1`, 'utf8')).toBe('second\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
