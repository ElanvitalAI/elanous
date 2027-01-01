import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsReportCommand } from '../../../cli/guests-report-cli.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { eraseGuestRequests } from '../../../device-door/erase-guests.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A7B18AABD1',
  title: 'Guest reports name unavailable refusal and wait details',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-report');
    const oldSource = getElanousConfigDirOverrideSource(), oldRoot = oldSource ? getElanousConfigDir() : undefined;
    const log = console.log;
    try {
      setElanousConfigDir(root);
      guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
      const store = new ExecRequestStore(root);
      const failed = store.create('private failure', undefined, 'device');
      failed.status = 'failed'; store.save(failed);
      const waiting = store.create('private waiting', undefined, 'device');
      waiting.status = 'running'; store.save(waiting);
      guestsOff(root);
      const output: string[] = [];
      console.log = (...values: unknown[]) => { output.push(values.join(' ')); };
      const program = new Command(); registerGuestsReportCommand(program);
      const expected = 'Guest wishes captured from closed days: 2; done: 0; failed: 1; not ended: 1. Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 0; unknown 2. A wish may have more than one kind. Failure reasons: internet unavailable 0; model no answer 0; unknown 1. Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.';
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      assert.equal(output.join('\n'), expected);
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      assert.equal(output.join('\n'), expected);
      assert.throws(() => eraseGuestRequests(root));
      waiting.status = 'done'; store.save(waiting);
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      const ended = 'Guest wishes captured from closed days: 2; done: 1; failed: 1; not ended: 0. Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 0; unknown 2. A wish may have more than one kind. Failure reasons: internet unavailable 0; model no answer 0; unknown 1. Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.';
      assert.equal(output.join('\n'), ended);
      assert.equal(eraseGuestRequests(root), 2);
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      assert.equal(output.join('\n'), ended);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { console.log = log; if (oldRoot && oldSource) setElanousConfigDir(oldRoot, oldSource); else resetElanousConfigDir(); }
  },
}];
