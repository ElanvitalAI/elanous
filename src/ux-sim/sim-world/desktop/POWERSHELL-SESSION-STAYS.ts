// POWERSHELL-SESSION-STAYS — a script with keep leaves its variables and its folder to the next one of the same chat, and each of them asks the person.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { powerShellChat } from './powershell-chat.js';

const id = 'POWERSHELL-SESSION-STAYS';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'In one chat a PowerShell session keeps its variables and folder, asks for every script, and without keep nothing stays',
  async run(ctx) {
    const c = await powerShellChat(join(ctx.universeRoot, 'state')), keep = { args: { keep: true } };
    try {
      mkdirSync(c.at('안'));
      const no = await c.turn("$a = 'stays'", 'reject_once', keep); assert.equal(no.asked, 1); assert.equal(c.started.length, 0, 'a no starts nothing');
      const first = await c.turn("$a = 'stays'; Set-Location '안'", 'allow_once', keep);
      assert.equal(first.asked, 1); assert.ok(first.said.includes('new: nothing of an earlier script'), first.said); assert.ok(first.said.includes('안'), 'the folder is said');
      const next = await c.turn('"[$a]"', 'allow_once', keep);
      assert.equal(next.asked, 1, 'each script asks'); assert.ok(next.said.includes('[stays]'), next.said); assert.equal(c.started.length, 1, 'the same PowerShell');
      const look = await c.turn('ls', 'reject_once', keep); assert.equal(look.asked, 1, 'in a session also a look asks: an earlier script can stand behind its name');
      const alone = await c.turn('ls'); assert.equal(alone.asked, 0, 'without keep a look asks nobody'); assert.equal(c.started.length, 2, 'and runs by itself');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { await c.stop(); }
  },
}];
