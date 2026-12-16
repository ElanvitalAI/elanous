import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../cli/land-graph-cli.js';

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { runScenario, validateScenario } from './win-scenario-runner.js';
import { replay } from '../ux-sim/sim-world/desktop/rtcu-real-machine-spike.js';

test('win-receipt exposes the scenario plan', () => {
  const land = new Command('land');
  registerWinReceiptCommands(land);
  expect(land.commands[0].commands.map(c => c.name())).toContain('scenario');
});

const fixture = () => parse(readFileSync(join(import.meta.dir,
  '../../graphs/policies/win-scenarios/first-run-no-wsl.yaml'), 'utf8'));
const sha256 = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const good = ['install','first-window','no-wsl','doctor','atelier'].map(id =>
  JSON.stringify({ id, result: 'pass', ms: 17, sha256, rc: 0, uia: { type: 'Window', name: 'private-label' }, last_line: 'private-label' }));

test('schema rejects unknown actions, duplicate ids, unapproved changes and missing checks', () => {
  for (const change of [{ action: 'shell' }, { approved: false }, { approved: undefined },
    { irreversible: false }, { timeout_sec: 'unknown' }, { id: 'doctor' }]) {
    const doc = fixture();
    Object.assign(doc.steps[0], change);
    expect(() => validateScenario(doc)).toThrow();
  }
  const doc = fixture();
  delete doc.steps[2].expect;
  expect(() => validateScenario(doc)).toThrow();
});

test('window checks default to new windows and require a boolean opt-out', () => {
  const doc = fixture();
  expect(doc.steps.at(-1).new_only).toBe(true);
  expect(validateScenario(doc)[1].new_only).toBe(true);
  doc.steps[1].new_only = false;
  expect(validateScenario(doc)[1].new_only).toBe(false);
  doc.steps[1].new_only = 'false';
  expect(() => validateScenario(doc)).toThrow();
});

test('dry-run validates and plans without host or ssh', async () => {
  const args = replay(tmpdir(), 11, []);
  const plan = await runScenario({ ...args, dryRun: true, hosts: [], transport() { throw Error('ssh'); } });
  expect(plan.steps?.map(s => s.action)).toEqual(['launch','wait_window','expect','run_cli','expect']);
  await expect(runScenario({ ...args, dryRun: true, scenario: '../outside' })).rejects.toThrow();
});

test('ordered and verified evidence binds a private step log to the existing receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const args = replay(root, 11, good);
    const write = spyOn(args.store, 'write');
    const outcome = await runScenario(args);
    expect(outcome.result).toBe('pass');
    expect(write).toHaveBeenCalledWith({ pr: 11, head: 'a'.repeat(40), host: 'host-a', result: 'pass',
      summary: '5 pass · 0 fail', log: expect.stringContaining('steps.json') });
    const input = write.mock.calls[0][0];
    if (!('log' in input)) throw Error('log');
    const log = readFileSync(input.log!, 'utf8');
    expect(log).toContain('atelier pass 9dff50df08c6 17ms');
    expect(log).toContain('"uia":{"name":"<user>","type":"Window"}');
    expect(log + JSON.stringify(outcome)).not.toContain('private-label');
    expect(args.store.show(11)[0]).toMatchObject({ rows: '5 pass · 0 fail', logSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    write.mockRestore();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('first failure, timeout, malformed, reordered, incomplete and tampered evidence fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const cases: [string[], string, string?][] = [
      [[good[0],good[1],JSON.stringify({ id: 'no-wsl', ms: 31, result: 'fail', sha256 }),good[3]], 'fail'],
      [['{"id":"install","result":"timeout","ms":120000}'], 'timeout'],
      [[JSON.stringify({ id: 'install', ms: 120001, result: 'pass', sha256 })], 'timeout'],
      [[...good.slice(0, -1), JSON.stringify({ id: 'atelier', ms: 31, result: 'fail', reason: 'stale-window' })], 'stale-window'],
      [['{'], 'invalid-evidence'], [[good[1]], 'invalid-evidence'], [good.slice(0,-1), 'invalid-evidence'],
      [[...good, '{}'], 'invalid-evidence'], [good, 'frame', 'corrupt'],
      [good.map(line => line.includes('doctor') ? line.replace('"rc":0','"rc":1') : line), 'invalid-evidence'],
    ];
    for (const [i, [lines, reason, frame]] of cases.entries()) {
      const args = replay(root, i + 1, lines, frame);
      const outcome = await runScenario(args);
      expect(outcome).toMatchObject({ result: 'fail', reason });
      expect(args.store.show(i + 1)[0].result).toBe('fail');
      if (reason === 'fail') {
        expect(outcome.lastFrame).toEndWith('no-wsl.png');
        expect(outcome.receipt).toMatchObject({ rows: '2 pass · 1 fail' });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('secure desktop stops the run without a receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const args = replay(root, 11, [good[0], '{"id":"first-window","result":"needs-human","ms":7,"reason":"uac"}']);
    expect(await runScenario(args)).toEqual({ result: 'needs-human', reason: 'uac' });
    expect(args.store.show(11)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
