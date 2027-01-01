// A member of a terminal team on Windows: the line typed for it, its hook and its report files. The same lines were typed on a Windows 11 PC
// into Windows PowerShell with the real Codex and Claude Code and a stand-in AI server: both orders came back, from a folder «R&D» and from
// one with blanks, brackets, `&`, `%`, `^` and a quote mark (in the PR). Here every word is read back the way those two shells read it.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamFolder, readEnding } from '../../../terminal-team/letters.js';
import { orderLine, startLine } from '../../../terminal-team/start-line.js';
import { windowsHookCommand, windowsNotify, windowsWord } from '../../../terminal-team/windows.js';
import type { SimWorldScenario } from '../types.js';

/** The words a program behind a `.cmd` gets: PowerShell's single quotes off, double quotes around a word with a blank, cmd.exe reads what is outside them. */
function wordsBehindCmd(line: string): string[] {
  const typed = [...line.matchAll(/'((?:[^']|'')*)'|(\S+)/gu)].map(([, quoted, plain]) => (quoted === undefined ? plain! : quoted.replaceAll("''", "'")));
  const handed = typed.map((word) => (/\s/u.test(word) ? `"${word}"` : word)).join(' ');
  assert.doesNotMatch(handed.replace(/"[^"]*"/gu, ''), /[&|<>^()%]/u, `cmd.exe would read a sign of its own in: ${handed}`);
  return [...handed.matchAll(/"([^"]*)"|(\S+)/gu)].map(([, quoted, plain]) => quoted ?? plain!);
}

function play(folder: TeamFolder): void {
  for (const home of ['C:\\Users\\R&D', "C:\\Users\\김 철수 (R&D) 100% O'Brien ^x"]) {
    const order = orderLine(`${home}\\orders\\1.md`), hook = `${home}\\hook.ps1`, reports = folder.reports('make');
    const codex = wordsBehindCmd(`codex.cmd -c ${windowsWord('codex.cmd', windowsNotify(hook, reports, []))} ${windowsWord('codex.cmd', order)}`);
    assert.equal(codex.at(-1), order);
    const { notify } = Bun.TOML.parse(codex[2]!) as { notify: string[] };
    assert.deepEqual(notify.slice(-2), [hook, reports], home);
    assert.equal(wordsBehindCmd(`claude.cmd --settings ${windowsWord('claude.cmd', `${home}\\claude-make.json`)}`)[2], `${home}\\claude-make.json`);
    assert.ok(windowsHookCommand(hook, `${home}\\reports-make`).includes(`"${hook.replaceAll('\\', '/')}"`));
  }
  // A name that Windows would replace starts nothing and says so.
  assert.throws(() => windowsWord('codex.cmd', 'C:\\%USERNAME%\\x'), /sign in its name/u);

  // Codex ends its turn: the hook leaves one file, and the order is known as done.
  assert.ok(startLine('codex', 'make', folder, orderLine('o'), [], 'codex.cmd').startsWith('codex.cmd '));
  writeFileSync(join(folder.reports('make'), '1798778759123-42.json'), JSON.stringify({ type: 'agent-turn-complete', 'input-messages': ['go'], 'last-assistant-message': '끝.\n\nOrder t1-1 is done.' }));
  const [report] = folder.read('make');
  assert.ok(report?.kind === 'ended');
  assert.equal(readEnding(report.text, 't1-1')?.ending, 'ok');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-TEAM-MEMBER-STARTS-AND-REPORTS',
  title: 'On Windows a team member starts with its order, reports back, and a folder name never becomes a command',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'win-team-'));
    try { play(new TeamFolder(root, 't1', true)); } finally { rmSync(root, { recursive: true, force: true }); }
    ctx.recorder.event('terminal.team', { platform: 'win32', member: 'make' });
    return { ok: true };
  },
}];
