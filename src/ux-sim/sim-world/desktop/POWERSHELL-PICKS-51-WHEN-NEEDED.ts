// POWERSHELL-PICKS-51-WHEN-NEEDED — a module that says it only knows the old PowerShell runs there by itself. The choice is the shipped one, on made-up module
// folders and programs; see powershell-chat.ts for the rest.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { choosePowerShell } from '../../../win-powershell/edition.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { powerShellChat } from './powershell-chat.js';

const id = 'POWERSHELL-PICKS-51-WHEN-NEEDED';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A script for the old PowerShell runs in 5.1, every other one in 7, a wish in the call wins, and the answer names the version',
  async run(ctx) {
    const modules = join(ctx.universeRoot, 'modules'), old = join(ctx.universeRoot, 'powershell51.exe'), started: string[] = [];
    for (const [name, editions] of [['Company', "'Desktop'"], ['Both', "'Desktop', 'Core'"]] as const) { mkdirSync(join(modules, name), { recursive: true }); writeFileSync(join(modules, name, `${name}.psd1`), `@{ CompatiblePSEditions = @(${editions}) }`); }
    writeFileSync(old, '');
    const c = await powerShellChat(join(ctx.universeRoot, 'state'), (script, wish) => choosePowerShell(script, wish, {}, [modules], { legacyFile: old, resolve: () => ({ file: 'pwsh7.exe', version: '7' }) }));
    try {
      const cases: readonly [string, string | undefined, string][] = [
        ['Import-Module Company', undefined, '5.1'], ['Import-Module Both', undefined, '7'], ["Write-Output 'hello'", undefined, '7'], ['#requires -PSEdition Desktop\n$x = 1', undefined, '5.1'],
        ['#requires -Version 5.1\n$x = 1', '7', '7'], ["Write-Output 'hello'", '5.1', '5.1'],
      ];
      for (const [script, version, wanted] of cases) {
        const t = await c.turn(script, 'allow_once', { args: version ? { version } : {} }), said = JSON.parse(t.said);
        assert.equal(said.version, wanted, `${script} with the wish ${version ?? 'none'}: ${t.said}`); assert.ok(said.output.includes(`PowerShell ${wanted}`), 'the answer names the version');
        assert.ok(said.stdout.includes(wanted === '5.1' ? 'I am powershell51.exe' : 'I am pwsh7.exe'), `the program itself answered: ${t.said}`); started.push(wanted === '5.1' ? old : 'pwsh7.exe');
      }
      assert.deepEqual(c.programs, started, 'the program of that version was started');
      rmSync(old);
      const missing = await c.turn('Import-Module Company', 'allow_once');
      assert.ok(missing.said.includes('Windows PowerShell 5.1 is not installed'), `a missing 5.1 is said by name: ${missing.said}`); assert.equal(c.programs.length, cases.length, 'and 7 is not tried instead');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { await c.stop(); }
  },
}];
