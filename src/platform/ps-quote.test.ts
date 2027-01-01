import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { choosePowerShell } from '../win-powershell/edition.js';
import { psQuote, psQuoteAscii } from './ps-quote.js';

const SIGNS = ["'", '‘', '’', '‚', '‛'], names = SIGNS.map((sign) => `C:\\Users\\Kim${sign}; Write-Output taken; ${sign}s 폴더 😀`);
const pwsh = process.env.TEST_PWSH ?? (process.platform === 'win32' ? choosePowerShell('', undefined).file : Bun.which('pwsh'));
const real = test.skipIf(!pwsh || !existsSync(pwsh));

test('each sign that ends a text is doubled, and what is in no name is refused', () => {
  for (const sign of SIGNS) expect(psQuote(`a${sign}b`)).toBe(`'a${sign}${sign}b'`);
  for (const sign of ['\n', '\r', '\0', '\u001b', '\u0085', '\u2028', '\u2029']) expect(() => psQuote(`a${sign}b`)).toThrow('not put into PowerShell');
  expect(psQuoteAscii('C:\\김’s')).toBe("'C:\\' + [char]44608 + '' + [char]8217 + 's'");
  for (const name of names) expect(psQuoteAscii(name)).toMatch(/^[\x20-\x7e]+$/u);
});

/** The two scripts that customers fetch hold the rule themselves: the lines as they stand there. */
function inScript(file: string, line: string): string {
  const found = readFileSync(resolve(import.meta.dir, '../../scripts', file), 'utf8').split(/\r?\n/u).filter((one) => one.trim().startsWith(line));
  expect([file, line, found.length]).toEqual([file, line, 1]);
  return found[0]!;
}

real('PowerShell reads the name and nothing else out of it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-quote-')), file = join(dir, 'names.ps1');
  try {
    const say = (value: string) => `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(${value}))`;
    const rows = names.flatMap((name) => {
      const given = `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(name).toString('base64')}'))`;
      return [say(psQuote(name)), say(`(${psQuoteAscii(name)})`),
        // scripts/install.ps1: the line for the profile, and the home folder that is cut off it
        `$Prefix = ${given}; ${inScript('install.ps1', '$pathLiteral = ').replace("(Join-Path $Prefix 'bin')", '$Prefix')}; ${say(`(& ([ScriptBlock]::Create("'" + $pathLiteral + "'")))`)}`,
        // scripts/windows-setup.ps1: what the task at the next sign-in runs
        ...[['$pathWord = ', '$kitFile'], ['$logWord = ', '$logPath']].map(([line, from]) =>
          `${from} = ${given}; ${inScript('windows-setup.ps1', line!)}; ${say(`(& ([ScriptBlock]::Create(${line!.split(' ')[0]})))`)}`)];
    });
    writeFileSync(file, `\ufeff${rows.join('\r\n')}`);
    const ran = spawnSync(pwsh!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60_000 });
    expect(ran.stderr).toBe('');
    expect(ran.stdout.trim().split(/\r?\n/u).map((line) => Buffer.from(line, 'base64').toString('utf8'))).toEqual(names.flatMap((name) => [name, name, name, name, name]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 90_000);
