import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerGuestsCommands } from './guests-cli.js';
import { registerGuestsHoursCommands } from './guests-hours-cli.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test('guests on --from --until works without --occasion and eln guests reports until when', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guests-hours-cli-'));
  dirs.push(root);
  let clock = new Date(2026, 11, 30, 17, 59, 0, 0).getTime();
  const out: string[] = [];
  const errs: string[] = [];
  let code = 0;

  const run = async (...args: string[]) => {
    const program = new Command();
    registerGuestsCommands(program);
    registerGuestsHoursCommands(program, {
      root: () => root,
      now: () => clock,
      log: (s) => out.push(s),
      error: (s) => errs.push(s),
      setExitCode: (n) => { code = n; },
    });
    await program.parseAsync(['node', 'eln', 'guests', ...args]);
  };

  await run('on', '--from', '18:00', '--until', '21:00');
  expect(code).toBe(0);
  expect(errs).toEqual([]);
  expect(out.at(-1)).toContain('until 21:00');

  await run();
  expect(out.at(-1)).toContain('until 21:00');

  clock = new Date(2026, 11, 30, 18, 30, 0, 0).getTime();
  await run('on', '--until', '22:00');
  expect(code).toBe(0);
  expect(out.at(-1)).toContain('until 22:00');
});

test('guests on without --from/--until still requires --occasion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guests-hours-cli-err-'));
  dirs.push(root);
  const errs: string[] = [];
  let code = 0;
  const program = new Command();
  registerGuestsCommands(program);
  registerGuestsHoursCommands(program, {
    root: () => root,
    now: () => Date.now(),
    log: () => {},
    error: (s) => errs.push(s),
    setExitCode: (n) => { code = n; },
  });
  await program.parseAsync(['node', 'eln', 'guests', 'on']);
  expect(code).toBe(1);
  expect(errs.join(' ')).toContain('--occasion');
});
