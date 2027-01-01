import { test, expect } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { Command } from 'commander';
import { registerWinDoCommands } from '../cli/win-do-cli.js';
import { setShellApprover } from '../shell-primitive/runtime.js';
import { runAction } from './run.js';
import fillMany from './word-fill-many.js';

const script = join(import.meta.dir, 'word-fill-many.ts');

// source: 내부 문서 `SIMKIT`, real subprocess startup and interruption can take longer on a busy host.
test('two processes and a killed process leave row-correct letters and resume without duplication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'word-fill-cut-'));
  const processes = new Set<ReturnType<typeof spawn>>();
  try {
    const template = join(root, 'template.docx'), list = join(root, 'list.xlsx');
    const archive = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(archive, 'word/document.xml', Buffer.from('<w:document><w:p><w:r><w:t>{{name}} / {{address}}</w:t></w:r></w:p></w:document>'));
    writeFileSync(template, XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer);
    const book = XLSX.utils.book_new();
    // source: WORD-LETTERS-FROM-A-LIST contract, one hundred people.
    const rows = Array.from({ length: 100 }, (_, i) => [`Person${i + 1}`, `Address${i + 1}`]);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['name', 'address'], ...rows]), 'People');
    writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    const input = { template, list, sheet: 'People', outputDir: root, pattern: '{{name}}_letter' };
    const plan = spawnSync(process.execPath, [script], { input: JSON.stringify(input), encoding: 'utf8' });
    expect(plan.status).toBe(0);
    const approvedHash = JSON.parse(plan.stdout).result.listHash;
    const worker = join(root, 'worker.ts');
    writeFileSync(worker, `import { runAction } from ${JSON.stringify(join(import.meta.dir, 'run.ts'))}; const input = JSON.parse(await Bun.stdin.text()); console.log(JSON.stringify(await runAction('word.fill-many', input, { yes: true, log: () => {} })));`);
    const start = () => {
      const child = spawn(process.execPath, [worker], { stdio: ['pipe', 'pipe', 'pipe'] });
      processes.add(child);
      child.stdin.end(JSON.stringify({ ...input, approvedHash }));
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
      child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
      const finished = new Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code, signal) => { processes.delete(child); resolve({ code, signal, stdout, stderr }); });
      });
      return { child, finished };
    };
    const letters = () => readdirSync(root).filter(name => name.endsWith('_letter.docx'));
    const check = (files: string[]) => {
      for (const name of files) {
        const row = rows.find(r => `${r[0]}_letter.docx` === name);
        expect(row).toBeDefined();
        const document = XLSX.CFB.read(readFileSync(join(root, name)), { type: 'buffer' });
        const xml = Buffer.from(document.FileIndex[document.FullPaths.indexOf('Root Entry/word/document.xml')]?.content ?? []).toString();
        expect(xml).toBe(`<w:document><w:p><w:r><w:t>${row![0]} / ${row![1]}</w:t></w:r></w:p></w:document>`);
      }
    };
    const first = start();
    let exited = false;
    void first.finished.then(() => { exited = true; });
    // source: 내부 문서 `SIMKIT`: observe the real execution before injecting a cut.
    // Wait briefly between filesystem observations so the child can publish a file.
    while (!exited && letters().length === 0) await Bun.sleep(1);
    const beforeCut = letters();
    expect(beforeCut.length).toBeGreaterThan(0);
    expect(beforeCut.length).toBeLessThan(100);
    first.child.kill('SIGKILL');
    const killed = await first.finished;
    expect(killed.signal).toBe('SIGKILL');
    check(letters());
    const left = start(), right = start();
    const results = await Promise.all([left.finished, right.finished]);
    for (const result of results) {
      expect(result.code).toBe(0);
      expect(result.stderr).toBe('');
      const response = JSON.parse(result.stdout);
      expect(response.ok).toBe(true);
      expect(response.result.result.completed).toBe(100);
    }
    const final = letters();
    expect(final).toHaveLength(100);
    check(final);
    const repeated = start();
    const again = await repeated.finished;
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).result.result.completed).toBe(100);
    expect(letters().sort()).toEqual(final.sort());
    check(letters());
  } finally {
    for (const child of processes) child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('plan, approval, and failure cases use the real action door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'word-fill-approval-'));
  const oldTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
  try {
    const template = join(root, 'template.docx'), list = join(root, 'list.xlsx'), event = join(root, 'event.json');
    const archive = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(archive, 'word/document.xml', Buffer.from('<w:document><w:p><w:r><w:t>{{name}} / {{address}}</w:t></w:r></w:p></w:document>'));
    writeFileSync(template, XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer);
    const save = (rows: string[][]) => {
      const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'People');
      writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    };
    save([['name', 'address'], ['Alice', 'First'], ['Bob', 'Longer Address'], ['Cara', '']]);
    const input = { template, list, sheet: 'People', outputDir: root, pattern: '{{name}}' };
    const options = { log: () => {} };
    setShellApprover(async () => 'deny-once');
    const plan: any = await runAction('word.fill-many', input, options);
    expect(plan.result.result.count).toBe(3);
    expect(plan.result.result.examples).toEqual([{ row: 2, text: 'Alice / First' }, { row: 3, text: 'Bob / Longer Address' }, { row: 4, text: 'Cara / ' }]);
    expect(plan.result.result.emptyRows).toEqual([4]);
    expect(plan.result.result.duplicates).toEqual([]);
    const approvedHash = plan.result.result.listHash;
    const direct = await fillMany({ ...input, approvedHash });
    expect(direct.ok).toBe(false);
    expect(direct.error?.message).toContain('Approval is required');
    const child = spawnSync(process.execPath, [script], { input: JSON.stringify({ ...input, approvedHash }), encoding: 'utf8' });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout).error.message).toContain('Approval is required');
    const denied = await runAction('word.fill-many', { ...input, approvedHash }, options);
    expect(denied.ok).toBe(false);
    expect('approvalRequired' in denied && denied.approvalRequired).toBe(true);
    expect(readdirSync(root).filter(x => x === 'Alice.docx')).toEqual([]);
    setShellApprover(async () => 'allow-once');
    save([['name', 'address'], ['Alice', 'Changed']]);
    const changed: any = await runAction('word.fill-many', { ...input, approvedHash }, options);
    expect(changed.result.error.message).toContain('changed after approval');
    expect(readdirSync(root).filter(x => x === 'Alice.docx')).toEqual([]);
    save([['name', 'wrong'], ['Alice', 'First']]);
    const missing: any = await runAction('word.fill-many', input, options);
    expect(missing.result.error.message).toContain('Missing columns: address');
    expect(readdirSync(root).filter(x => x === 'Alice.docx')).toEqual([]);
    save([['name', 'address']]);
    const empty: any = await runAction('word.fill-many', input, options);
    expect(empty.result.result.count).toBe(0);
    expect(empty.result.result.examples).toEqual([]);
    save([['name', 'address'], ['Alice', 'First'], ['Alice', 'Second']]);
    const duplicate: any = await runAction('word.fill-many', input, options);
    expect(duplicate.result.result.duplicates).toEqual(['Alice']);
    expect(duplicate.result.result.filenameError).toContain('duplicate');
    const rejected: any = await runAction('word.fill-many', { ...input, approvedHash: duplicate.result.result.listHash }, options);
    expect(rejected.result.ok).toBe(false);
    save([['name', 'address'], ['Alice', 'First']]);
    const finalPlan: any = await runAction('word.fill-many', input, options);
    writeFileSync(event, JSON.stringify({ ...input, approvedHash: finalPlan.result.result.listHash }));
    const out: string[] = [], errors: string[] = [];
    console.log = (...v) => out.push(v.join(' ')); console.error = (...v) => errors.push(v.join(' '));
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    process.exitCode = 0;
    const nonterminal = new Command(); registerWinDoCommands(nonterminal);
    await nonterminal.parseAsync(['node', 'eln', 'win', 'do', 'word.fill-many', '--input', event, '--yes']);
    expect(process.exitCode).toBe(1);
    expect(errors.join(' ')).toContain('--yes requires a terminal');
    expect(readdirSync(root).filter(x => x === 'Alice.docx')).toEqual([]);
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    process.exitCode = 0; out.length = 0;
    const terminal = new Command(); registerWinDoCommands(terminal);
    await terminal.parseAsync(['node', 'eln', 'win', 'do', 'word.fill-many', '--input', event, '--yes']);
    expect(JSON.parse(out[0]!).result.result.completed).toBe(1);
    expect(readdirSync(root).filter(x => x === 'Alice.docx')).toEqual(['Alice.docx']);
  } finally {
    setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit ?? 0;
    if (oldTTY) Object.defineProperty(process.stdin, 'isTTY', oldTTY); else Reflect.deleteProperty(process.stdin, 'isTTY');
    rmSync(root, { recursive: true, force: true });
  }
});
