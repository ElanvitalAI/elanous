import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { savePlaybookTable, showPlaybookTable } from './pair-all.js';
import { PlaybookRunner } from './runner.js';
import { CardStore } from '../../task-cards/card-store.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() { const root = mkdtempSync(join(tmpdir(), 'playbook-table-test-')); roots.push(root); return root; }

test('system shortcuts and repair goals both work through the runner', async () => {
  const root = fixture(); const books = join(root, 'graphs', 'test-playbooks'); mkdirSync(books, { recursive: true });
  writeFileSync(join(books, 'shortcut.yaml'), 'schema: recipe@1\nkind: test\nid: shortcut\ntitle: { en: Shortcut, ko: Shortcut }\nwhy: Test\narea: chat\nmachines: [mac, windows]\nsteps:\n  - id: open\n    do: press\n    keys: Mod+K\n    expect: { text: { mac: Good, windows: Good } }\n    within_s: 0\n');
  let answer = 'Good'; let tick = 0; const keys: unknown[] = [];
  const driver = { name: 'fake', actions: ['press' as const], async act(_action: unknown, step: { keys?: unknown }) { keys.push(step.keys); return { text: answer }; } };
  const runner = new PlaybookRunner({ root, stateRoot: root, commit: 'abcdef1', now: () => new Date(1700000000000 + tick++ * 1000), drivers: { mac: driver, windows: driver }, acquireMachine: ({ kind }) => ({ row: { id: kind!, kind: kind!, processor: 'arm64', entry: { ssh: 'fake' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'fake', lease: {} }), releaseMachine: () => {} });
  expect((await runner.run('shortcut', { kind: 'mac' })).state).toBe('ok');
  answer = 'Bad';
  expect((await runner.run('shortcut', { kind: 'mac' })).state).toBe('wrong');
  expect((await runner.run('shortcut', { kind: 'mac' })).state).toBe('wrong');
  expect(keys).toEqual(['Cmd+K', 'Cmd+K', 'Cmd+K']);
  const cards = new CardStore(root);
  try { const open = cards.listCards({ open: true }); expect(open).toHaveLength(1); expect(open[0]!.title).toContain('mac failure at open'); }
  finally { cards.close(); }
  answer = 'Good';
  expect((await runner.run('shortcut', { kind: 'windows' })).state).toBe('ok');
  expect(keys.at(-1)).toBe('Ctrl+K');
});

test('tables reopen, do not overwrite, and malformed records fail closed', () => {
  const root = fixture(); const runner = new PlaybookRunner({ root, stateRoot: root });
  const one = savePlaybookTable(runner, []); const two = savePlaybookTable(runner, []);
  expect(one.id).not.toBe(two.id);
  expect(showPlaybookTable(runner, one.id)).toEqual(one);
  expect(showPlaybookTable(runner, two.id)).toEqual(two);
  expect(() => showPlaybookTable(runner, '../secret')).toThrow('invalid table id');
  writeFileSync(join(root, 'test-playbooks', 'tables', `${one.id}.json`), '{broken');
  expect(() => showPlaybookTable(runner, one.id)).toThrow();
  expect(showPlaybookTable(runner, two.id)).toEqual(two);
});

test('two processes publish independent whole records and ignore interrupted temporary writes', async () => {
  const root = fixture(); const dir = join(root, 'test-playbooks', 'tables'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.interrupted.tmp'), '{');
  const modulePath = join(import.meta.dir, 'pair-all.ts');
  const runnerPath = join(import.meta.dir, 'runner.ts');
  const code = `import {savePlaybookTable} from ${JSON.stringify(modulePath)}; import {PlaybookRunner} from ${JSON.stringify(runnerPath)}; const root = process.argv[1]; console.log(JSON.stringify(savePlaybookTable(new PlaybookRunner({root, stateRoot:root}), [])));`;
  const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', code, root], { stdout: 'pipe', stderr: 'pipe' }));
  const results = await Promise.all(children.map(async child => ({ out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text(), exit: await child.exited })));
  for (const result of results) expect({ exit: result.exit, err: result.err }).toEqual({ exit: 0, err: '' });
  const records = results.map(result => JSON.parse(result.out));
  expect(records[0].id).not.toBe(records[1].id);
  expect(records.filter(record => record.comparison.previousTable === null)).toHaveLength(1);
  expect(records.filter(record => records.some(other => other.id === record.comparison.previousTable))).toHaveLength(1);
  const runner = new PlaybookRunner({ root, stateRoot: root });
  expect(showPlaybookTable(runner, records[0].id)).toEqual(records[0]);
  expect(showPlaybookTable(runner, records[1].id)).toEqual(records[1]);
  expect(readdirSync(dir).filter(name => name.endsWith('.json'))).toHaveLength(2);
});

test('comparison names new gone still and exact verdict changes without treating unknown as passing', () => {
  const root = fixture(); const runner = new PlaybookRunner({ root, stateRoot: root });
  const row = (recipe: string, verdict: string) => ({ recipe, verdict, windows: { state: verdict }, mac: { state: verdict }, seconds: 0, firstDifferentStep: null });
  const first = savePlaybookTable(runner, [row('new', 'ok'), row('gone', 'wrong'), row('still', 'wrong'), row('unknown', 'wrong'), row('unchanged', 'ok')]);
  const second = savePlaybookTable(runner, [row('new', 'wrong'), row('gone', 'ok'), row('still', 'wrong'), row('unknown', 'not-measured'), row('unchanged', 'ok')]);
  expect(second.comparison).toEqual({ previousTable: first.id, new: ['new'], gone: ['gone'], still: ['still'], verdictChanged: [
    { recipe: 'gone', before: 'wrong', after: 'ok' }, { recipe: 'new', before: 'ok', after: 'wrong' }, { recipe: 'unknown', before: 'wrong', after: 'not-measured' },
  ] });
  expect(showPlaybookTable(runner, second.id).comparison).toEqual(second.comparison);
  const third = savePlaybookTable(runner, [row('new', 'wrong'), row('gone', 'ok'), row('still', 'wrong'), row('unknown', 'not-measured'), row('unchanged', 'ok')]);
  expect(third.comparison).toEqual({ previousTable: second.id, new: [], gone: [], still: ['new', 'still'], verdictChanged: [] });
});

test('a competing suite is refused and a killed suite lock is recovered', async () => {
  const root = fixture(); const stateRoot = join(root, 'state');
  const books = join(root, 'graphs', 'test-playbooks'); mkdirSync(books, { recursive: true });
  writeFileSync(join(books, 'one.yaml'), 'schema: recipe@1\nkind: test\nid: one\ntitle: { en: One, ko: 하나 }\nwhy: Test\narea: chat\nmachines: [mac]\nsteps:\n  - { id: check, do: look, expect: { contains: yes }, within_s: 0 }\n');
  const cliPath = join(import.meta.dir, '../../cli/playbook-cli.ts');
  const runnerPath = join(import.meta.dir, 'runner.ts');
  const code = `import { Command } from 'commander'; import {registerPlaybookCommands} from ${JSON.stringify(cliPath)}; import {PlaybookRunner} from ${JSON.stringify(runnerPath)}; const [root, stateRoot, hold] = process.argv.slice(1); const driver = {name:'fake', actions:['look'], async look(){ if(hold==='yes'){console.error('STARTED'); await new Promise(()=>{});} return {text:'yes'}; }}; const runner = new PlaybookRunner({root,stateRoot,commit:'abcdef1',drivers:{mac:driver},acquireMachine:()=>({row:{id:'mac',kind:'mac',processor:'arm64',entry:{ssh:'fake'},purposes:['chat'],snapshot:'clean',owner:'SIM'},reason:'fake',lease:{}}),releaseMachine:()=>{}}); const cli=new Command(); registerPlaybookCommands(cli,{root,runner}); await cli.parseAsync(['playbook','run','--all','--both','--json'],{from:'user'});`;
  const spawn = (hold: string) => Bun.spawn([process.execPath, '-e', code, root, stateRoot, hold], { stdout: 'pipe', stderr: 'pipe', cwd: process.cwd() });
  const first = spawn('yes');
  try {
    const reader = first.stderr.getReader(); const started = await reader.read();
    expect(new TextDecoder().decode(started.value)).toContain('STARTED'); reader.releaseLock();
    const second = spawn('no'); const secondErr = await new Response(second.stderr).text();
    expect(await second.exited).not.toBe(0); expect(secondErr).toContain('acquireLockAsync: timed out');
    expect(readdirSync(join(stateRoot, 'test-playbooks', 'runs'))).toHaveLength(1);
    first.kill('SIGKILL'); await first.exited;
    const third = spawn('no'); const out = await new Response(third.stdout).text(); const err = await new Response(third.stderr).text();
    expect({ exit: await third.exited, err }).toEqual({ exit: 0, err: '' });
    const table = JSON.parse(out); expect(table.rows[0].recipe).toBe('one'); expect(table.rows[0].mac.state).toBe('ok');
    expect(readdirSync(join(stateRoot, 'test-playbooks', 'tables')).filter(name => name.endsWith('.json'))).toHaveLength(1);
  } finally { first.kill('SIGKILL'); await first.exited; }
});
