import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { spawn } from 'node:child_process';
import { llmModeBeforeIndex } from './llm-mode-before-index';
import { isInsideOpsRoot } from '../instance/test-write-guard';
import { program } from '../index';
import { buildUserConfig, parseCliHelpRole } from '../user-config';
import { FEATURE_MATURITY } from './feature-maturity';
import { FIRST_SCREEN_COMMANDS, cliRootMaturity, cliRootVisibleFor, filterCliRootHelp } from './cli-maturity';

function helpNames(command: Command): string[] {
  const lines = command.helpInformation().split('\n');
  const start = lines.findIndex(line => line.trim() === 'Commands:');
  return lines.slice(start + 1).filter(line => /^  [a-z]/.test(line)).map(line => line.trim().split(/[\s|]+/)[0]!).filter(name => name !== 'help');
}

// Importing the CLI entry pins the test-instance LLM mode; restore it for later files in this process.
afterAll(() => {
  if (llmModeBeforeIndex === undefined) delete process.env.ELANOUS_LLM_MODE;
  else process.env.ELANOUS_LLM_MODE = llmModeBeforeIndex;
});

const commands = program.commands;
const grades = FEATURE_MATURITY.cliRoot;
const names = commands.map(command => command.name());
const system = ['repro', 'run-detached', 'dogfood', 'run', 'tui'];
// Private ledgers register only when their CLI module ships (release/public-export.yaml drops
// src/cli/directives-cli.ts), so the public export keeps the grade without the command.
const privateLedger = ['decisions', 'claims', 'lesson', 'directives'];
const absentPrivateLedger = privateLedger.filter(name => !existsSync(join(import.meta.dir, `../cli/${name}-cli.ts`)) && !existsSync(join(import.meta.dir, `../cli/${name}-cli.js`)));

describe('MAT1a CLI root maturity', () => {
  test('registered canonical names have exactly one grade and docs classify the stable set', () => {
    expect(new Set(names).size).toBe(names.length);
    for (const command of commands) expect(cliRootMaturity(command.name())).toBeDefined();
    expect(cliRootMaturity('mission')).toBe('beta');
    expect(cliRootMaturity('resource')).toBe('beta');
    expect(cliRootMaturity('guests')).toBe('beta');
    // CROWN-GOAL-APPLY (#40053) brought back a root `autopilot` (goal set) — it must carry a grade or every install's bootstrap throws.
    expect(cliRootMaturity('autopilot')).toBe('beta');
    // #40136 added root `watch` ungraded → bare `els`/`--help` crashed on main; pin it.
    expect(cliRootMaturity('watch')).toBe('beta');
    expect(cliRootMaturity('guests')).toBe('beta');
    expect(cliRootMaturity('workers-board')).toBe('beta');
    expect(cliRootMaturity('case')).toBe('beta');
    expect(commands.find(command => command.name() === 'ops')?.commands.map(command => command.name())).not.toContain('mission');
    expect(commands.find(command => command.name() === 'harness')?.commands.map(command => command.name())).not.toContain('mission');
    for (const name of absentPrivateLedger) expect(names).not.toContain(name);
    expect(Object.keys(grades).sort()).toEqual([...names, ...system.filter(name => !names.includes(name)), ...absentPrivateLedger].sort());
    const doc = readFileSync(join(import.meta.dir, '../../release/public/docs/commands.md'), 'utf8');
    const documented = new Set([...doc.matchAll(/elanous ([a-z][a-z:-]*)/g)].map(match => match[1]));
    expect(documented.size).toBe(24);
    expect(names.filter(name => cliRootMaturity(name) === 'stable').sort())
      .toEqual(names.filter(name => documented.has(name) || commands.find(c => c.name() === name)!.aliases().some(alias => documented.has(alias))).sort());
    expect(Object.entries(grades).filter(([, grade]) => grade === 'system').map(([name]) => name).sort()).toEqual([...system].sort());
    for (const name of names) if (cliRootMaturity(name) !== 'stable' && cliRootMaturity(name) !== 'system')
      expect(cliRootMaturity(name)).toBe('beta');
  });

  test('ungraded newly registered command fails by name', () => {
    const root = new Command();
    root.command('ungraded');
    expect(() => filterCliRootHelp(root.commands, 'owner', false)).toThrow('cliRoot 에 등급 없는 명령: ungraded');
  });

  test('aliases inherit the grade and unknown commands fail closed', () => {
    expect(cliRootMaturity('update')).toBe(cliRootMaturity('self-update'));
    expect(cliRootMaturity('sched')).toBe(cliRootMaturity('scheduler'));
    for (const command of commands) for (const alias of command.aliases())
      expect(cliRootMaturity(alias)).toBe(cliRootMaturity(command.name()));
    expect(cliRootVisibleFor('not-a-command', 'owner', { showAll: true })).toBe(false);
    expect(cliRootMaturity('dogfood')).toBe('system');
    expect(cliRootVisibleFor('dogfood', 'owner', { showAll: true })).toBe(false);
  });

  test('real Commander help matches each role and --help-all, without losing executable commands', () => {
    for (const role of ['owner', 'contributor', 'general'] as const) for (const showAll of [false, true]) {
      const expected = names.filter(name => cliRootVisibleFor(name, role, { showAll }));
      const result = filterCliRootHelp(commands, role, showAll);
      expect(result).toEqual({ shown: expected.length, hidden: names.length - expected.length });
      expect(helpNames(program).sort()).toEqual(expected.sort());
    }
    filterCliRootHelp(commands, 'general', false);
    expect(commands.find(c => c.name() === 'pty')).toBeDefined();
    expect(program.options.some(option => option.long === '--help-all')).toBe(true);
    filterCliRootHelp(commands, 'owner', false);
  });

  test('firstScreen=true shows only start/setup/ask on the first screen', () => {
    expect(FIRST_SCREEN_COMMANDS).toEqual(['start', 'setup', 'ask']);
    const result = filterCliRootHelp(commands, 'general', false, true);
    expect(result).toEqual({ shown: 3, hidden: names.length - 3 });
    expect(helpNames(program).sort()).toEqual(['ask', 'setup', 'start']);
  });

  test('showAll=true shows everything even when firstScreen=true', () => {
    const expected = names.filter(name => cliRootVisibleFor(name, 'general', { showAll: true }));
    const result = filterCliRootHelp(commands, 'general', true, true);
    expect(result).toEqual({ shown: expected.length, hidden: names.length - expected.length });
    expect(helpNames(program).sort()).toEqual(expected.sort());
  });

  test('owner role keeps the current list when firstScreen stays at its default', () => {
    const expected = names.filter(name => cliRootVisibleFor(name, 'owner', { showAll: false }));
    const unchanged = { shown: expected.length, hidden: names.length - expected.length };
    expect(filterCliRootHelp(commands, 'owner', false)).toEqual(unchanged);
    expect(filterCliRootHelp(commands, 'owner', false, false)).toEqual(unchanged);
    expect(helpNames(program).sort()).toEqual(expected.sort());
  });

  test('real isolated CLI help switches roles, help-all, and direct hidden-command help', async () => {
    const root = join(import.meta.dir, '../..');
    // Capsule worktrees and TMPDIR can live under ~/.elanous-hqstate (symlinked from ~/.elanous),
    // which testCliBootRefusal treats as the ops root; place isolated CLI state outside opsRoots().
    const tempBase = isInsideOpsRoot(tmpdir()) && process.platform !== 'win32' ? '/tmp' : tmpdir();
    if (isInsideOpsRoot(tempBase)) throw new Error(`No isolated temporary directory available: ${tempBase}`);
    const dirs: string[] = [];
    // MAT1a — each child boots the whole CLI module graph (~3.6s import on a loaded host); four of them
    //   in a row ran into the 20s budget. Each invocation gets its own isolated state dir + config, so
    //   the four children run side by side and the wall time is one boot, not four.
    const invoke = async (helpRole: 'general' | undefined, ...args: string[]) => {
      const dir = mkdtempSync(join(tempBase, 'elanous-maturity-cli-'));
      dirs.push(dir);
      writeFileSync(join(dir, 'config.json'), JSON.stringify(helpRole ? { cli: { helpRole } } : {}));
      const child = spawn('bun', ['bin/elanous.mjs', `--test=${dir}`, ...args], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NODE_ENV: 'test', XDG_CONFIG_HOME: '', ELANOUS_CONFIG_DIR: '', ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'test' },
      });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      const status = await new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => resolve(code));
      });
      if (status !== 0) throw new Error(`CLI ${args.join(' ')} exited ${status}: ${stderr}`);
      return { status, stdout };
    };
    try {
      const [general, owner, direct, all] = await Promise.all([
        invoke('general', '--help'),
        invoke(undefined, '--help'),
        invoke('general', 'pty', '--help'),
        invoke('general', '--help-all'),
      ]);
      expect(general.status).toBe(0);
      expect(general.stdout).toContain('  chat ');
      expect(general.stdout).not.toContain('  pty ');
      const listed = (output: string) => output.split('Commands:\n')[1]?.split('\n\n')[0]?.split('\n')
        .filter(line => /^  [a-z]/.test(line) && !line.startsWith('  help '))
        .map(line => line.trim().split(/[\s|]+/)[0]) ?? [];
      expect(listed(general.stdout).sort()).toEqual(names.filter(name => grades[name as keyof typeof grades] === 'stable').sort());
      expect(owner.status).toBe(0);
      expect(listed(owner.stdout).sort()).toEqual(names.filter(name => grades[name as keyof typeof grades] !== 'system').sort());
      expect(direct.status).toBe(0);
      expect(direct.stdout).toContain('Usage:');
      expect(all.status).toBe(0);
      expect(all.stdout).toContain('  pty ');
      expect(all.stdout).not.toContain('  repro ');
      expect(listed(all.stdout).sort()).toEqual(names.filter(name => grades[name as keyof typeof grades] !== 'system').sort());
    } finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
  }, 60000);

  test('config helpRole defaults to owner and accepts only three role values', () => {
    for (const raw of [null, false, [], {}, { helpRole: 'invalid' }]) expect(parseCliHelpRole(raw)).toBe('owner');
    for (const role of ['owner', 'contributor', 'general'] as const)
      expect(parseCliHelpRole({ helpRole: role })).toBe(role);
    const dir = mkdtempSync(join(tmpdir(), 'elanous-maturity-'));
    try {
      const path = join(dir, 'config.json');
      writeFileSync(path, JSON.stringify({ cli: { helpRole: 'general' } }));
      expect(buildUserConfig(path).cli?.helpRole).toBe('general');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
