import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discover, runAction } from './run.js';
import { setShellApprover } from '../shell-primitive/runtime.js';
import { Command } from 'commander';
import { registerWinDoCommands } from '../cli/win-do-cli.js';

test('personal discovery and shipped envelope validation coexist', async () => {
  const configRoot = mkdtempSync(join(tmpdir(), 'actions-coexist-'));
  try {
    mkdirSync(join(configRoot, 'win-actions'));
    const personalPath = join(configRoot, 'example.ps1');
    writeFileSync(join(configRoot, 'win-actions/personal.yaml'), `name: example.personal\ndescription: personal example\nkind: read\nrun:\n  personal:\n    path: ${JSON.stringify(personalPath)}\n    sha256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n`);
    const found = discover(process.cwd(), configRoot);
    expect(found.errors).toEqual([]);
    expect(found.actions.find(action => action.name === 'example.personal')?.run.personal?.path).toBe(personalPath);
    expect(found.actions.find(action => action.name === 'disk.look')?.response).toBe('envelope');
    const options = { root: process.cwd(), configRoot, log: () => {}, spawn: () => ({ status: 0, stdout: '{}' }) };
    await expect(runAction('disk.look', {}, options)).rejects.toThrow('invalid JSON result envelope');
    await expect(runAction('example.personal', {}, options)).rejects.toThrow('Personal script execution is not available yet');
  } finally { rmSync(configRoot, { recursive: true, force: true }); }
});

test('CLI yes preserves existing delete actions with or without an approver', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-cli-delete-'));
  mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
  writeFileSync(join(root, 'graphs/win-actions/example.yaml'), 'name: example.delete\ndescription: delete example\nkind: delete\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  const oldTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
  let starts = 0, approvals = 0;
  try {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    console.log = () => {}; console.error = () => {};
    for (const approver of [null, async () => { approvals++; return 'deny-once' as const; }]) {
      setShellApprover(approver);
      const program = new Command();
      registerWinDoCommands(program, { root, spawn: () => { starts++; return { status: 0, stdout: '{"ok":true}' }; } });
      process.exitCode = 0;
      await program.parseAsync(['node', 'eln', 'win', 'do', 'example.delete', '--yes']);
      expect(process.exitCode).toBe(0);
    }
    expect(starts).toBe(2);
    expect(approvals).toBe(0);
  } finally {
    setShellApprover(null);
    if (oldTTY) Object.defineProperty(process.stdin, 'isTTY', oldTTY); else Reflect.deleteProperty(process.stdin, 'isTTY');
    console.log = oldLog; console.error = oldError; process.exitCode = oldExit ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI rejects yes outside a terminal even when an approver is available', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-cli-no-tty-'));
  mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
  writeFileSync(join(root, 'graphs/win-actions/example.yaml'), 'name: example.delete\ndescription: delete example\nkind: delete\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  const oldTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
  let starts = 0, approvals = 0;
  const errors: string[] = [];
  try {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    console.log = () => {}; console.error = (...values) => errors.push(values.join(' '));
    setShellApprover(async () => { approvals++; return 'allow-once'; });
    const program = new Command();
    registerWinDoCommands(program, { root, spawn: () => { starts++; return { status: 0, stdout: '{"ok":true}' }; } });
    process.exitCode = 0;
    await program.parseAsync(['node', 'eln', 'win', 'do', 'example.delete', '--yes']);
    expect(process.exitCode).toBe(1);
    expect(errors).toEqual(['win do: --yes requires a terminal']);
    expect(starts).toBe(0);
    expect(approvals).toBe(0);
  } finally {
    setShellApprover(null);
    if (oldTTY) Object.defineProperty(process.stdin, 'isTTY', oldTTY); else Reflect.deleteProperty(process.stdin, 'isTTY');
    console.log = oldLog; console.error = oldError; process.exitCode = oldExit ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
});

test('approval sees the exact action and input before a non-read process starts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-test-'));
  mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
  writeFileSync(join(root, 'graphs/win-actions/change.yaml'), 'name: example.change\ndescription: change example\nkind: change\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  let starts = 0; const logs: string[] = [];
  const spawn = () => { starts++; return { status: 0, stdout: '{"done":true}' }; };
  try {
    const denied = await runAction('example.change', { secret: 'value' }, { root, spawn, log: s => logs.push(s) });
    expect(denied.ok).toBe(false); expect(starts).toBe(0);
    setShellApprover(async req => { expect(req.command).toEqual(['eln', 'win', 'do', 'example.change', '--input', '{"secret":"value"}']); expect(starts).toBe(0); return 'allow-once'; });
    expect((await runAction('example.change', { secret: 'value' }, { root, spawn, log: s => logs.push(s) })).ok).toBe(true);
    expect(starts).toBe(1); expect(logs).toHaveLength(2); expect(logs.join('')).not.toContain('secret');
  } finally { setShellApprover(null); rmSync(root, { recursive: true, force: true }); }
});

test('delete without yes requires approval and accepts session or one-time approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-delete-test-'));
  mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
  writeFileSync(join(root, 'graphs/win-actions/example.yaml'), 'name: example.delete\ndescription: delete example\nkind: delete\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  let starts = 0;
  const spawn = () => { starts++; return { status: 0, stdout: '{"ok":true}' }; };
  const input = { count: 1, bytes: 42, files: ['example.txt'] };
  try {
    expect((await runAction('example.delete', input, { root, spawn, log: () => {} })).ok).toBe(false);
    expect(starts).toBe(0);
    setShellApprover(async req => {
      expect(req.command).toEqual(['eln', 'win', 'do', 'example.delete', '--input', JSON.stringify(input)]);
      return 'allow-session';
    });
    expect((await runAction('example.delete', input, { root, spawn, log: () => {} })).ok).toBe(true);
    setShellApprover(async () => 'allow-once');
    expect((await runAction('example.delete', input, { root, spawn, log: () => {} })).ok).toBe(true);
    expect(starts).toBe(2);
  } finally { setShellApprover(null); rmSync(root, { recursive: true, force: true }); }
});

test('composite asks once, resolves results, and separately approves dangerous steps', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-steps-'));
  const dir = join(root, 'graphs/win-actions');
  mkdirSync(dir, { recursive: true });
  for (const kind of ['read', 'change', 'delete', 'send']) writeFileSync(join(dir, `${kind}.yaml`), `name: ${kind}\ndescription: example\nkind: ${kind}\nrun:\n  ps: scripts/win-actions/example.ps1\n`);
  writeFileSync(join(dir, 'job.yaml'), 'name: job\ndescription: example\nkind: read\nsteps:\n  - { id: first, do: read, input: {} }\n  - { id: second, do: change, input: { file: "${first.file}" } }\n  - { id: third, do: delete, input: { file: "${second.file}" } }\n  - { id: fourth, do: send, input: { file: "${third.file}" } }\n');
  const questions: string[][] = [], calls: string[] = [];
  const options = { root, configRoot: join(root, 'config'), log: () => {}, spawn: (_file: string, _args: string[], env: NodeJS.ProcessEnv, input: string) => {
    calls.push(`${env.ELANOUS_WIN_ACTION}:${input}`);
    return { status: 0, stdout: '{"file":"result.txt"}' };
  } };
  try {
    const denied = await runAction('job', {}, options);
    expect(denied.ok).toBe(false);
    expect(calls).toEqual([]);
    setShellApprover(async request => { questions.push(request.command); return 'allow-once'; });
    const result = await runAction('job', {}, options);
    expect(result.ok).toBe(true);
    expect(calls).toEqual(['read:{}', 'change:{"file":"result.txt"}', 'delete:{"file":"result.txt"}', 'send:{"file":"result.txt"}']);
    expect(questions).toHaveLength(3);
    expect(JSON.parse(questions[0][5]).map((step: { action: string }) => step.action)).toEqual(['change', 'delete', 'send']);
    expect(questions[1]).toEqual(['eln', 'win', 'do', 'delete', '--input', '{"file":"result.txt"}']);
    expect(questions[2]).toEqual(['eln', 'win', 'do', 'send', '--input', '{"file":"result.txt"}']);
    calls.length = 0; questions.length = 0;
    setShellApprover(async request => { questions.push(request.command); return 'deny-once'; });
    const dangerous = await runAction('job', {}, { ...options, yes: true });
    expect(dangerous.ok).toBe(false);
    expect(dangerous.failedStep).toBe('third');
    expect(calls).toEqual(['read:{}', 'change:{"file":"result.txt"}']);
    expect(questions).toHaveLength(1);
  } finally { setShellApprover(null); rmSync(root, { recursive: true, force: true }); }
});

test('the same joined action with the same input really runs its steps each time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-again-')), configRoot = join(root, 'config');
  const dir = join(root, 'graphs/win-actions'), modules = join(root, 'src/win-actions'), book = join(root, 'book.txt');
  mkdirSync(dir, { recursive: true }); mkdirSync(modules, { recursive: true });
  writeFileSync(join(dir, 'look.yaml'), 'name: look\ndescription: example\nkind: read\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  writeFileSync(join(dir, 'press.yaml'), 'name: press\ndescription: example\nkind: change\nrun:\n  ps: scripts/win-actions/example.ps1\n');
  writeFileSync(join(dir, 'note.yaml'), 'name: note\ndescription: example\nkind: change\nrun:\n  ts: src/win-actions/note.ts\n');
  writeFileSync(join(modules, 'note.ts'), `import { appendFileSync } from 'node:fs';\nexport default (input) => { appendFileSync(${JSON.stringify(book)}, input.line + '\\n'); return { noted: input.line }; };\n`);
  writeFileSync(join(dir, 'weekly.yaml'), 'name: weekly\ndescription: example\nkind: change\nsteps:\n  - { id: seen, do: look, input: { path: "." } }\n  - { id: pressed, do: press, input: {} }\n  - { id: noted, do: note, input: { line: "${seen.count}" } }\n');
  const calls: string[] = [];
  const options = { root, configRoot, yes: true, log: () => {}, spawn: (_file: string, _args: string[], env: NodeJS.ProcessEnv) => {
    calls.push(env.ELANOUS_WIN_ACTION!);
    return { status: 0, stdout: JSON.stringify({ count: `run ${calls.filter(call => call === 'look').length}` }) };
  } };
  try {
    const answers = [await runAction('weekly', {}, options), await runAction('weekly', {}, options), await runAction('weekly', {}, options)];
    expect(answers.map(answer => answer.ok)).toEqual([true, true, true]);
    expect(calls).toEqual(['look', 'press', 'look', 'press', 'look', 'press']);
    expect(answers.map(answer => (answer.result as { noted: unknown }).noted)).toEqual([{ noted: 'run 1' }, { noted: 'run 2' }, { noted: 'run 3' }]);
    expect(readFileSync(book, 'utf8')).toBe('run 1\nrun 2\nrun 3\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('adoption writes a JSON descriptor atomically and leaves no temporary file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-adopt-test-'));
  const graphDir = join(root, 'graphs/win-actions');
  const configRoot = join(root, 'config');
  mkdirSync(graphDir, { recursive: true });
  const descriptor = (name: string) => `name: ${name}\ndescription: ${name}\nkind: read\nrun:\n  ps: scripts/win-actions/scripts-inspect.ps1\n`;
  writeFileSync(join(graphDir, 'scripts-adopt.yaml'), descriptor('scripts.adopt'));
  writeFileSync(join(graphDir, 'scripts-inspect.yaml'), descriptor('scripts.inspect'));
  const script = join(root, 'example.ps1');
  writeFileSync(script, 'Write-Output hello\n');
  let starts = 0;
  try {
    const result = await runAction('scripts.adopt', { path: script, readOnly: true }, {
      root, configRoot, yes: true, log: () => {},
      spawn: () => { starts++; return { status: 0, stdout: JSON.stringify({ ok: true, result: { name: 'example', synopsis: 'Example', input: {} } }) }; },
    });
    expect(result.ok).toBe(true);
    expect(starts).toBe(1);
    expect(JSON.parse(readFileSync(join(configRoot, 'win-actions/example.yaml'), 'utf8')).run.personal.path).toBe(script);
    expect(readdirSync(join(configRoot, 'win-actions'))).toEqual(['example.yaml']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
