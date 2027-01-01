import { expect, test } from 'bun:test';
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreviewTerminal } from '../preview/terminal.js';
import { readWorksElsewhere, worksElsewhere } from './works-elsewhere.js';

const table = (...rows: string[]) => rows.join('\n');

test('ssh in front of the shell works on another computer, also when a script or gcloud started it', () => {
  expect(worksElsewhere(table('  10  10  20 -zsh', '  20  20  20 /usr/bin/ssh'), 10)).toBe(true);
  expect(worksElsewhere(table('10 10 20 zsh', '20 20 20 python3.12', '21 20 20 ssh'), 10)).toBe(true);
  expect(worksElsewhere(table('10 10 20 zsh', '20 20 20 /opt/homebrew/bin/mosh-client'), 10)).toBe(true);
});

test('the shell itself, a local agent, and an agent with an ssh of its own stay here', () => {
  expect(worksElsewhere(table('10 10 10 zsh'), 10)).toBe(false);
  expect(worksElsewhere(table('10 10 20 zsh', '20 20 20 claude'), 10)).toBe(false);
  expect(worksElsewhere(table('10 10 20 zsh', '20 20 20 claude', '21 20 20 ssh'), 10)).toBe(false);
  // An ssh in another terminal, or behind this shell, says nothing about this one.
  expect(worksElsewhere(table('10 10 10 zsh', '20 20 10 ssh', '30 30 30 ssh'), 10)).toBe(false);
});

test('nobody can tell without the shell or its terminal', () => {
  expect(worksElsewhere('', 10)).toBeNull();
  expect(worksElsewhere(table('10 10 -1 zsh'), 10)).toBeNull();
});

test.skipIf(process.platform === 'win32')('a real terminal: the question follows the program in front', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'elsewhere-'));
  copyFileSync(Bun.which('sleep')!, join(dir, 'ssh')); // a stand-in of that name; no connection is made
  chmodSync(join(dir, 'ssh'), 0o755);
  const pt = new PreviewTerminal({ cols: 80, rows: 24, cwd: dir, useRegistry: true, shell: '/bin/sh' });
  const until = async (want: boolean) => { let got: boolean | null = null; for (let i = 0; i < 100 && got !== want; i++) {
    await Bun.sleep(50);   // wait-reason: the shell starts and ends its program in its own time; ask again until ps shows it
    got = await readWorksElsewhere(pt.shellPid);
  } return got; };
  try {
    pt.start();
    expect(await until(false)).toBe(false);
    pt.write('./ssh 60\r'); expect(await until(true)).toBe(true);
    pt.write('\x03'); expect(await until(false)).toBe(false);
  } finally { pt.stop(); rmSync(dir, { recursive: true, force: true }); }
}, 20_000);
