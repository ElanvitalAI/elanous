// WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — what runs without a question, and that everything else asks.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askInWords, canLose } from '../acp/ask-in-words.js';
import { isLookOnlyCall } from '../acp/look-only-command.js';
import { overwrites } from '../acp/overwrites.js';
import { requiresAcpToolApproval } from '../acp/tool-approval.js';
import { oneFile, onlyLooks, shownScript } from './reading.js';

const shown = (script: string): string | null => { const look = onlyLooks(script); return look && shownScript(look.script); };

test('looking runs, under full names, with every word quoted and every place named', () => {
  for (const [script, runs] of [
    ['ls', 'Get-ChildItem'], ['dir', 'Get-ChildItem'], ['gci', 'Get-ChildItem'], ['PWD', 'Get-Location'],
    ['ls C:\\Users\\u\\Desktop', "Get-ChildItem -Path 'C:\\Users\\u\\Desktop'"],
    ['Get-ChildItem -Path "내 문서" -Recurse -File', "Get-ChildItem -Path '내 문서' -Recurse -File"],
    ['dir *.txt', "Get-ChildItem -Path '*.txt'"],
    ["cat 'a b.txt'", "Get-Content -Path 'a b.txt'"],
    ['type notes.txt', "Get-Content -Path 'notes.txt'"],
    ['gc log.txt -Tail 20', "Get-Content -Path 'log.txt' -Tail 20"],
    ['Get-Content log.txt | Select-String error | Measure-Object -Line', "Get-Content -Path 'log.txt' | Select-String -Pattern 'error' | Measure-Object -Line"],
    ['Get-Process | Sort-Object CPU -Descending | Select-Object -First 5 Name, CPU', "Get-Process | Sort-Object -Property 'CPU' -Descending | Select-Object -First 5 -Property 'Name','CPU'"],
    ['Get-Date; Get-Location\nGet-PSDrive -PSProvider FileSystem', "Get-Date; Get-Location; Get-PSDrive -PSProvider 'FileSystem'"],
    ['Test-Path C:\\x\\y.txt -PathType Leaf', "Test-Path -Path 'C:\\x\\y.txt' -PathType 'Leaf'"],
    ['Get-FileHash a.zip -Algorithm SHA256', "Get-FileHash -Path 'a.zip' -Algorithm 'SHA256'"],
    ['Select-String -Pattern "TO DO" -Path *.md', "Select-String -Pattern 'TO DO' -Path '*.md'"],
    ['Get-Item no.txt -ErrorAction SilentlyContinue', "Get-Item -Path 'no.txt' -ErrorAction 'SilentlyContinue'"],
    ["Write-Output 'it''s'", null], // a doubled quote is not read
  ] as const) expect([script, shown(script)]).toEqual([script, runs]);
  expect(onlyLooks('ls')!.script).toBe('Microsoft.PowerShell.Management\\Get-ChildItem');
  expect(onlyLooks('Get-Date')!.script).toBe('Microsoft.PowerShell.Utility\\Get-Date');
});

const ASKED = [
  // changes, by every name
  'Remove-Item a.txt', 'ri a.txt', 'del a.txt', 'rm a.txt', 'erase a.txt', 'rd x', 'rmdir x', 'Clear-Content a.txt', 'clc a.txt', 'Set-Content a.txt x', 'Add-Content a.txt x', 'Out-File a.txt', 'ls > a.txt', 'ls >> a.txt', 'ls 2>$null',
  'Copy-Item a b', 'Move-Item a b', 'Rename-Item a b', 'New-Item a', 'mkdir a', 'Set-ItemProperty -Path a -Name b', 'Tee-Object a.txt', 'ls | Tee-Object a.txt', 'ls | Out-File a.txt', 'ls | Remove-Item', 'ls | Set-Content a',
  // programs, rights, the net
  'Start-Process notepad', 'Start-Process cmd -Verb RunAs', 'Set-ExecutionPolicy Bypass', 'Stop-Process -Name x', 'kill 5', 'Install-Module x', 'Invoke-WebRequest http://x', 'iwr http://x', 'irm http://x', 'iex x', 'Invoke-Expression x', 'Import-Module x',
  'powershell -EncodedCommand AAAA', 'pwsh -c ls', 'cmd /c dir', 'cmd', 'git status', 'notepad', '.\\ls.exe', 'C:\\ls.exe', 'ls.exe', 'reg query HKLM', 'Get-ChildItem -Path x -Confirm', 'Get-WmiObject x', 'Get-CimInstance x', 'Get-Clipboard', 'Get-Credential', 'Get-History',
  // a meaning that is not written there
  '$x', 'ls $x', 'ls "$x"', 'ls "$(rm x)"', 'ls (rm x)', '(ls)', '& ls', '& $x', '. ls', '. .\\a.ps1', 'ls; & $x', '{ls}', 'ls | % { rm $_ }', 'ls | ForEach-Object { $_ }', 'ls | Where-Object Name', '[IO.File]::Delete("a")', '@args', 'ls @x', 'ls `\nrm', 'ls #x', '#x', 'ls --% x',
  "ls 'a", 'ls "a', 'ls a,', 'ls ,a', '| ls', 'ls |', 'ls || rm x', 'ls && rm x', 'ls &', 'ls|', "ls 'a'b", "ls a'b'", 'function ls { rm x }; ls', 'Set-Alias ls rm; ls', 'if (1) { ls }', 'ls -Path:x', 'ls -Rec', 'ls ‘a’', 'ls “a”', 'ls –Recurse', 'ls "a”; rm x; “b"', "ls 'a’; rm x; ‘b'", 'ls \u0000a', 'ls "a\u202eb"',
  // no name twice, no name that is not on the list, no waiting for an answer
  'ls a b c', 'ls -Path a -Path b', 'ls -Depth x', 'ls -Unknown', 'Get-Content', 'cat', 'Get-Content a -Wait', 'Get-Content a -Stream x', 'Get-Item a -Stream x', 'Get-Process -ComputerName x', 'Get-Process -Module', 'Select-String x', 'Sort-Object a', 'Get-Location | Get-Content', 'ls | Get-Content', 'ls | Select-String x', 'ls | Get-FileHash', 'Get-Content a | Select-String x -Path b', 'Get-Process | Select-Object StartInfo', 'Get-Process | Select-Object @{n=1}',
  // places
  'ls \\\\server\\share', 'ls //server/share', 'cat \\\\?\\C:\\x', 'cat \\\\.\\PhysicalDrive0', 'ls Env:', 'Get-ChildItem Env:\\PATH', 'cat env:PATH', 'ls HKLM:\\Software', 'ls Cert:', 'ls Variable:', 'Get-Item Registry::HKEY_USERS', 'cat FileSystem::C:\\x', 'cat C:x', 'cat a.txt:hidden', 'Test-Path http://x', 'cat CON', 'cat x\\nul.txt',
  'cat .env', 'cat C:\\app\\.env', 'cat *', 'cat *.*', 'cat C:\\*\\a.txt', 'cat .e*', 'cat a.t?t', 'ls ~\\.ssh', 'ls C:\\Users\\u\\.aws', 'ls C:\\Users\\u\\.ssh.', 'cat "C:\\Users\\u\\.ssh \\x"', 'cat C:\\Users\\u\\SSH~1\\id', 'cat id_rsa', 'cat my-password.txt', 'cat server.key', 'cat x.kdbx', 'cat token.json', 'cat [.]env', "cat '.[e]nv'",
  'ls C:\\Users\\u\\AppData\\Roaming\\Elanous', 'cat "C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\History"', 'ls C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Protect', 'cat C:\\Windows\\System32\\config\\SAM', 'cat C:\\Users\\u\\NTUSER.DAT', 'cat ..\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt',
  '', '   ', `ls ${'a'.repeat(2_100)}`,
];
test('everything else asks, and is never remembered as «always»', () => {
  for (const command of ASKED) expect([command, onlyLooks(command), isLookOnlyCall('PowerShell', { command })]).toEqual([command, null, false]);
  for (const command of ASKED.filter((one) => one.trim())) expect([command, canLose('PowerShell', { command })]).toEqual([command, true]);
  expect(requiresAcpToolApproval('PowerShell')).toBe(true);
});

test('only the arguments of the tool itself count', () => {
  expect(isLookOnlyCall('PowerShell', { command: 'ls', version: '5.1', timeout: 5000, description: 'look' })).toBe(true);
  for (const more of [{ cwd: 'C:\\' }, { cmd: 'rm x' }, { script: 'rm x' }, { env: {} }]) expect(isLookOnlyCall('PowerShell', { command: 'ls', ...more })).toBe(false);
  expect(isLookOnlyCall('PowerShell', { script: 'ls' })).toBe(false);
  expect(isLookOnlyCall('Bash', { command: 'Get-ChildItem' })).toBe(false); // two languages
});

test('the card says what is deleted or written when the script says it for certain', () => {
  const ask = (command: string) => askInWords('PowerShell', { command });
  expect(ask('Remove-Item C:\\t\\a.txt')).toMatchObject({ words: 'It deletes the file {file}. This cannot be undone.', vars: { file: 'a.txt' }, fold: true, loses: true });
  expect(ask("Remove-Item -LiteralPath 'C:\\t\\내 폴더' -Recurse -Force")).toMatchObject({ words: 'It deletes {file} with everything in it. This cannot be undone.', vars: { file: '내 폴더' } });
  expect(ask("Set-Content -Path C:\\t\\a.txt -Value 'hello'")).toMatchObject({ words: 'It runs a command that writes the file {file}.', vars: { file: 'a.txt' }, loses: true });
  expect(ask("Write-Output 'x' | Out-File a.txt")).toMatchObject({ vars: { file: 'a.txt' } });
  expect(ask('iwr https://example.com -OutFile a')).toMatchObject({ words: 'It runs a command that can reach outside this computer.', open: true, loses: true });
  for (const command of ['Remove-Item *.txt', 'Remove-Item a.txt; Remove-Item b.txt', 'Remove-Item a.txt,b.txt', 'Remove-Item $x', 'Remove-Item a.txt -Stream b', 'Remove-Item ..', 'Remove-Item HKCU:\\x', 'ls | Remove-Item', 'Remove-Item a[1].txt'])
    expect([command, oneFile(command), ask(command)?.fold ?? null, ask(command)?.open]).toEqual([command, null, null, true]);
});

test('a yes from a phone needs the finger, except for a new file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-reading-'));
  try {
    writeFileSync(join(dir, 'there.txt'), 'text');
    const over = (command: string): boolean => overwrites('PowerShell', { command }, dir);
    expect(['ls', "Set-Content new.txt 'x'", "Add-Content there.txt 'x'", "Write-Output 'x' | Out-File there.txt -Append"].map(over)).toEqual([false, false, false, false]);
    expect(["Set-Content there.txt 'x'", 'Remove-Item there.txt', 'Clear-Content there.txt', '$x', 'Start-Process notepad'].map(over)).toEqual([true, true, true, true, true]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
