import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerElanSimCommand } from '../../cli/sim-elan-cli.js';

const root = mkdtempSync(join(tmpdir(), 'elan-trace-replay-'));
const oldLog = console.log;
const oldError = console.error;
afterEach(() => { console.log = oldLog; console.error = oldError; process.exitCode = 0; rmSync(root, { recursive: true, force: true }); });

test('sim elan --trace reports alerts deterministically without writing input and refuses secrets', async () => {
  const file = join(root, 'trace.json');
  const end = '2026-12-12T12:00:00.000Z';
  const at = (n: number) => new Date(Date.parse(end) - (60 - n) * 60_000).toISOString();
  const doc = { schema: 'elan-sim-trace@1', windowEnd: end,
    mail: Array.from({ length: 6 }, (_, i) => ({ at: at(i), from: i % 2 ? 'B' : 'A', to: i % 2 ? 'A' : 'B', verb: 'hold', subject: 'CELL-7' })),
    ledger: [10, 11, 12].map(n => ({ at: at(n), owner: 'C', breached: true, actions: 0 })) };
  writeFileSync(file, JSON.stringify(doc));
  const input = readFileSync(file, 'utf8');
  const output: string[] = [];
  const errors: string[] = [];
  console.log = (line: unknown) => { output.push(String(line)); };
  console.error = (line: unknown) => { errors.push(String(line)); };
  const run = async () => {
    process.exitCode = 0;
    const program = new Command();
    const sim = program.command('sim');
    registerElanSimCommand(sim);
    await program.parseAsync(['sim', 'elan', '--trace', file, '--json'], { from: 'user' });
    return { code: process.exitCode, output: output.pop() };
  };
  const first = await run();
  const second = await run();
  expect(first.code).toBe(0);
  expect(first.output).toBe(second.output);
  expect(JSON.parse(first.output!)).toMatchObject([
    { alarm: 'pingpong', actors: ['A', 'B'], subject: 'CELL-7' },
    { alarm: 'silence', actors: ['C'], subject: 'kpi:C' },
  ]);
  expect(readFileSync(file, 'utf8')).toBe(input);
  expect(errors).toEqual([]);
  writeFileSync(file, JSON.stringify({ ...doc, mail: [...doc.mail, { ...doc.mail[0], subject: 'api_key_private' }] }));
  expect((await run()).code).toBe(2);
  expect(errors.at(-1)).toContain('redacted identifier required');
});
