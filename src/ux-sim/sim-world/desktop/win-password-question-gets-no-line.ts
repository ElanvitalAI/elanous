// A line the app itself writes must never land in a hidden question. On Windows the keyboard of our own terminal is read for that.
// The modes here were read on a Windows 11 PC in PowerShell 5.1 and 7 through the same reader (1 January 2027); there the door held a line
// back at `Read-Host`, `Read-Host -AsSecureString` and `Get-Credential`, and wrote it at the prompt before and after (in the PR).
import assert from 'node:assert/strict';
import { windowsShellWaitsFor } from '../../../terminal-hand/front.js';
import type { SimWorldScenario } from '../types.js';

const PROMPT = 484, HIDDEN = 480, ASKS = 487;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PASSWORD-QUESTION-GETS-NO-LINE',
  title: 'On Windows no line of ours goes into a question for a password',
  async run(ctx) {
    for (const shell of ['powershell.exe', 'pwsh.exe']) {
      const day = [PROMPT, HIDDEN, PROMPT, ASKS, PROMPT].map((mode) => windowsShellWaitsFor(`${mode} ${shell}`));
      assert.deepEqual(day, ['line', 'question', 'line', 'not-known', 'line'], shell);
    }
    // The reader was refused, ended early or said something else: nobody knows, so nothing is written.
    for (const said of ['', 'powershell.exe', 'error 5', '484']) assert.equal(windowsShellWaitsFor(said), 'not-known', said);
    // WSL sets its console once for all programs inside it: as before, and never a false «question» at its prompt.
    assert.equal(windowsShellWaitsFor('520 wsl.exe'), 'line');
    ctx.recorder.event('terminal.keyboard', { platform: 'win32' });
    return { ok: true };
  },
}];
