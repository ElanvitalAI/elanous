import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchBash } from '../skills/tools/index.js';
import { dispatchRunShell } from '../skills/tools/shell.js';
import { relaxHold } from './relax-hold.js';
import { wideSearchRefusal, wideSearchTrap, wideSearchTrapArgv } from './wide-search-trap.js';

const homeBefore = process.env.HOME, homes = mkdtempSync(join(tmpdir(), 'elanous-test-wide-'));
const hq = join(homes, 'hq'), customer = join(homes, 'customer');
beforeAll(() => { mkdirSync(join(hq, 'elanous-hq'), { recursive: true }); mkdirSync(customer); process.env.HOME = hq; });
afterAll(() => { if (homeBefore === undefined) delete process.env.HOME; else process.env.HOME = homeBefore; rmSync(homes, { recursive: true, force: true }); });

describe('WIDE-SEARCH-TRAP — refused at the door with alternative command', () => {
  test('a person searching the home folder of their own computer is not refused', () => {
    process.env.HOME = customer;
    try {
      for (const cmd of ['find ~ -name "thesis.pdf"', 'rg invoice ~', 'grep -rn foo /Users/op', 'find / -name report.docx']) expect(wideSearchTrap(cmd)).toBeNull();
      expect(wideSearchTrapArgv(['find', '/Users/op', '-name', 'a.pdf'])).toBeNull();
      expect(relaxHold(['find', '/Users/op', '-name', 'a.pdf'])).toBeNull();
    } finally { process.env.HOME = hq; }
  });

  test('a look at the top two levels passes at headquarters too', () => {
    for (const cmd of ['find ~ -maxdepth 1', 'find ~/elanous-hq -maxdepth 2 -name "*.md"', 'rg --max-depth 2 foo ~', 'rg --max-depth=1 foo ~/elanous-hq', 'rg -d 1 foo ~']) expect(wideSearchTrap(cmd)).toBeNull();
    for (const cmd of ['find ~ -maxdepth 3', 'rg --max-depth 5 foo ~', 'find ~ -name -maxdepth']) expect(wideSearchTrap(cmd)).not.toBeNull();
  });

  test('rejects HQ-wide, state-dir-wide, and home-wide searches across grep/ugrep/rg/find', () => {
    const cases = [
      'grep -rl foo ~/elanous-hq',
      'ugrep -rl bar /Users/op/elanous-hq/',
      'rg pattern ~/elanous-hq',
      "find ~/elanous-hq -name '*.ts'",
      'rg --files ~/elanous-hq',
      'grep -rn hold ~/.elanous',
      'rg hold /Users/op/.elanous/',
      'find ~/elanous-hq/seat-state -type f',
      'rg foo $ELANOUS_STATE_DIR',
      'grep -rn foo ~',
      'rg foo $HOME',
      'find /Users/op -maxdepth 3',
      'rg foo /home/alice',
      'rg foo /',
    ];
    for (const cmd of cases) {
      const trap = wideSearchTrap(cmd);
      expect(trap).not.toBeNull();
      const refusal = wideSearchRefusal(trap!);
      expect(refusal).toContain('WIDE-SEARCH-TRAP');
      expect(refusal).toMatch(/git (?:grep|ls-files)|narrow-subdir/);
    }
  });

  test('rejects wrapped forms: bash -c, bash -s heredoc, timeout, env, and cd + relative search', () => {
    expect(wideSearchTrap("bash -lc 'grep -rl foo ~/elanous-hq'")).not.toBeNull();
    expect(wideSearchTrap("bash -s <<'EOF'\nrg foo ~/.elanous\nEOF")).not.toBeNull();
    expect(wideSearchTrap('timeout 30 rg foo /Users/op/elanous-hq')).not.toBeNull();
    expect(wideSearchTrap('env FOO=1 find ~ -name "*.log"')).not.toBeNull();
    expect(wideSearchTrap('cd ~/elanous-hq && rg foo .')).not.toBeNull();
    expect(wideSearchTrap('cd ~/.elanous; find -name "*.json"')).not.toBeNull();
  });

  test('rejects implicit or explicit dot when cwd is HQ root, state dir, or home dir', () => {
    expect(wideSearchTrap('rg foo', '/Users/op/elanous-hq')).not.toBeNull();
    expect(wideSearchTrap('rg foo .', '/Users/op/elanous-hq')).not.toBeNull();
    expect(wideSearchTrap('find . -name "*.ts"', '/Users/op/.elanous')).not.toBeNull();
    expect(wideSearchTrap('grep -r foo', '/home/alice')).not.toBeNull();
    expect(wideSearchTrap('rg foo ..', '/Users/op/elanous-hq/src')).not.toBeNull();
  });

  test('a search that reads a pipe or a file is not a search of the folder', () => {
    const at = '/Users/op/elanous-hq';
    for (const cmd of ['ps aux | rg bun', 'cat a.log | timeout 5 rg -n foo', 'eln msg list |& rg foo', 'rg foo < a.log', 'cat x | (rg foo)']) expect(wideSearchTrap(cmd, at)).toBeNull();
    for (const cmd of ['rg foo', 'ls || rg foo', 'ls; rg foo', 'cat x | sort; rg foo', 'cat x | rg foo .', 'cat x | rg foo ~', 'cat x | grep -r foo', 'rg foo > out.txt', 'rg foo 2>&1']) expect(wideSearchTrap(cmd, at)).not.toBeNull();
  });

  test('allows narrow subdirs, git grep, stdin grep, and non-search commands', () => {
    expect(wideSearchTrap('rg foo ~/elanous-hq/src/kit/job-overrun')).toBeNull();
    expect(wideSearchTrap('grep -rn foo docs/conductor/SIMKIT.md')).toBeNull();
    expect(wideSearchTrap('rg foo .', '/Users/op/elanous-hq/src/kit/job-overrun')).toBeNull();
    expect(wideSearchTrap('rg foo src/kit/job-overrun', '/Users/op/elanous-hq')).toBeNull();
    expect(wideSearchTrap('git grep foo')).toBeNull();
    expect(wideSearchTrap('git ls-files src/')).toBeNull();
    expect(wideSearchTrap('grep foo')).toBeNull(); // stdin, not recursive
    expect(wideSearchTrap('grep -r elanous-hq /tmp/narrow')).toBeNull();
    expect(wideSearchTrap('find /tmp/narrow -name elanous-hq')).toBeNull();
  });

  test('dispatchBash rejects HQ-wide search before execution and shows the alternative command', async () => {
    const res = await dispatchBash({ command: 'rg -n hold-123 ~/elanous-hq' }, { cwd: tmpdir() });
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('WIDE-SEARCH-TRAP');
    expect(res.stderr).toContain('git grep');
  });

  test('dispatchRunShell rejects HQ-wide search argv before execution and shows the alternative command', async () => {
    const res = await dispatchRunShell({ command: ['rg', '-n', 'hold-123', '/Users/op/elanous-hq'], cwd: tmpdir() });
    expect(res.outcome).toBe('denied');
    expect(res.exitCode).toBeNull();
    expect(res.output).toContain('WIDE-SEARCH-TRAP');
    expect(res.output).toContain('git grep');
  });

  test('relaxHold holds wide search argv as destructive', () => {
    const hold = relaxHold(['find', '/Users/op/.elanous', '-name', '*.json'], tmpdir());
    expect(hold?.class).toBe('destructive');
    expect(hold?.reason).toContain('wide search');
    expect(wideSearchTrapArgv(['rg', 'foo', 'src/'], '/Users/op/elanous-hq')).toBeNull();
  });
});
