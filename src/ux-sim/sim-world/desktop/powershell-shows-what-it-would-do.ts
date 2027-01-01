// Partial evidence: an unpreviewed PowerShell script says so before a person decides.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { powerShellChat } from './powershell-chat.js';

const id = 'POWERSHELL-SHOWS-WHAT-IT-WOULD-DO';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'An unpreviewed PowerShell script says its effects cannot be shown before it runs',
  async run(ctx) {
    const c = await powerShellChat(join(ctx.universeRoot, 'state'));
    try {
      writeFileSync(c.at('old.log'), 'keep');
      const before = c.started.length;
      const result = await c.turn('Get-ChildItem *.log -Recurse | Remove-Item; other-program');
      assert.equal(result.asked, 1, `expected one question, observed ${result.asked}`);
      assert.equal(c.started.length, before, `expected no trial process, observed ${c.started.length - before}`);
      assert.equal(c.has('old.log'), true, 'expected the log to remain after refusing');
      assert.match(JSON.stringify(result.ask), /cannot be shown before/u, `expected an unavailable preview notice, observed ${JSON.stringify(result.ask)}`);
      const words = (result.ask as { plain?: { ko?: string } } | undefined)?.plain?.ko ?? '';
      assert.match(words, /[가-힣]/u, `expected the question in Korean for a Korean screen, observed ${words}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { await c.stop(); }
  },
}];
