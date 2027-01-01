import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileAgentMemory, rotateCaseLedger } from './memory.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'case-rotation-')); roots.push(dir); return dir; };
const row = (n: number) => ({ at: '2027-01-01T00:00:00.000Z', kind: 'tick', subject: String(n), why: 'evidence', decidedBy: 'TEST', supervisedBy: 'OP' });
const all = (home: string) => {
  const archive = join(home, 'cases-archive');
  const files = readdirSync(archive).map(f => join(archive, f)).concat(join(home, 'cases.jsonl'));
  return files.flatMap(f => readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
};

test('rotation preserves every row across repeat and a dead holder', () => {
  const dir = root(); const mem = fileAgentMemory(dir, 'sample', 'OP');
  mem.appendCase(row(1));
  const size = Buffer.byteLength(JSON.stringify(row(1)) + '\n');
  // source: graphs/triggers/watchers-check-agent.yaml cases_rotate_mb; this reduced byte threshold exercises equality.
  writeFileSync(join(mem.root, 'cases.lock'), '99999999\n');
  rotateCaseLedger(mem.root, size);
  rotateCaseLedger(mem.root, size);
  mem.appendCase(row(2));
  expect(all(mem.root).map(r => r.subject).sort()).toEqual(['1', '2']);
  expect(readdirSync(join(mem.root, 'cases-archive')).length).toBe(1);
  expect(() => rotateCaseLedger(mem.root, 0)).toThrow();
});

test('cases reads recent rows across ledger rotation', () => {
  const mem = fileAgentMemory(root(), 'sample', 'OP');
  mem.appendCase(row(1));
  mem.appendCase(row(2));
  rotateCaseLedger(mem.root, Buffer.byteLength(JSON.stringify(row(1)) + '\n'));
  expect(mem.cases(1).map(r => r.subject)).toEqual(['2']);
  mem.appendCase(row(3));
  expect(mem.cases(2).map(r => r.subject)).toEqual(['2', '3']);
  rotateCaseLedger(mem.root, Buffer.byteLength(JSON.stringify(row(3)) + '\n'));
  mem.appendCase(row(4));
  expect(mem.cases(10).map(r => r.subject)).toEqual(['1', '2', '3', '4']);
  expect(mem.cases(2).map(r => r.subject)).toEqual(['3', '4']);
});

test('concurrent real file-memory writers and rotation do not lose cases', async () => {
  const dir = root(); const mem = fileAgentMemory(dir, 'sample', 'OP');
  mkdirSync(mem.root, { recursive: true });
  const modulePath = join(import.meta.dir, 'memory.ts');
  const code = `import {fileAgentMemory,rotateCaseLedger} from ${JSON.stringify(modulePath)}; const m=fileAgentMemory(${JSON.stringify(dir)},'sample','OP'); for(let i=0;i<50;i++){m.appendCase({at:'2027-01-01',kind:'tick',subject:process.argv[1]+':'+i,why:'x',decidedBy:'X',supervisedBy:'OP'});rotateCaseLedger(m.root,512);}`;
  const run = (id: string) => new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code, id], { stdio: 'ignore' });
    child.on('error', reject); child.on('exit', code => resolve(code ?? -1));
  });
  expect(await Promise.all([run('a'), run('b')])).toEqual([0, 0]);
  const rows = all(mem.root);
  expect(rows.length).toBe(100);
  expect(new Set(rows.map(r => r.subject)).size).toBe(100);
});
