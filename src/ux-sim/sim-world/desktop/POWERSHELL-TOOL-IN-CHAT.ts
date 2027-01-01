// POWERSHELL-TOOL-IN-CHAT — a script goes from the chat to PowerShell unchanged, and its output, errors and exit code come back. See powershell-chat.ts for what is made up.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { powerShellChat, realPowerShell } from './powershell-chat.js';

const id = 'POWERSHELL-TOOL-IN-CHAT';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The AI in the chat runs PowerShell on a Windows PC: quotes, dollar signs, Korean and several lines arrive unchanged',
  async run(ctx) {
    const c = await powerShellChat(join(ctx.universeRoot, 'state'));
    try {
      writeFileSync(c.at('한글 메모.txt'), '첫째 줄\n둘째 줄\n');
      const script = '$x = "한글 $(1 + 1) `"quoted`""\n[Console]::Out.WriteLine($x)\nexit 7';
      const ran = await c.turn(script, 'allow_once'), result = JSON.parse(ran.said);
      assert.equal(result.stdout.trim(), '한글 2 "quoted"', `the text comes back unchanged, saw ${ran.said}`);
      assert.equal(result.exitCode, 7, 'and the exit code'); assert.equal(result.version, '7.6.11', 'the answer names the version');
      assert.equal(c.started.length, 1); assert.ok(!c.started[0]!.join(' ').includes('한글'), 'the script never stands in the arguments of the process');

      const read = await c.turn("Get-Content -Path '한글 메모.txt'"); assert.ok(read.said.includes('둘째 줄'), `a Korean file name is read: ${read.said}`);
      assert.equal(JSON.parse((await c.turn("Get-Content -Path 'no.txt'")).said).exitCode, 1, 'a file that is not there is no success');

      const wrong = await c.turn("Set-Content -Path 'early.txt' -Value 'x'\nif (", 'allow_once');
      assert.ok(/Line 2, column \d+/u.test(wrong.said) && JSON.parse(wrong.said).exitCode === 64, `a mistake says where: ${wrong.said}`);
      if (realPowerShell) assert.equal(c.has('early.txt'), false, 'and nothing before it was run');

      const endless = await c.turn(realPowerShell ? "Set-Content pid.txt $PID -NoNewline\nwhile ($true) { Start-Sleep 1 }" : 'while ($true) { }', 'allow_once', { args: { timeout: 3_000 } });
      assert.equal(JSON.parse(endless.said).timedOut, true, `an endless script is stopped: ${endless.said}`);
      assert.ok(existsSync(c.at('pid.txt')), 'it had started');
      const pid = Number(readFileSync(c.at('pid.txt'), 'utf8')); let alive = true;
      for (let n = 0; n < 30 && alive; n += 1) { try { process.kill(pid, 0); await Bun.sleep(100); } catch { alive = false; } }
      assert.equal(alive, false, 'and no process of it stays');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { await c.stop(); }
  },
}];
