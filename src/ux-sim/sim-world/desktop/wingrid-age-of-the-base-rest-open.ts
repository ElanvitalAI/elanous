import assert from 'node:assert/strict';
import { Command } from 'commander';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { simWorldScenarios as existing } from './wingrid-age-of-the-base.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-AGE-OF-THE-BASE-REST-OPEN',
  title: 'Office snapshot provenance and changed base',
  async run(ctx) {
    // Keep the original scene's literal checks for snapshot identity, date,
    // unknown age, missing tag and the clone made after a base change.
    const original = await existing[0]!.run(ctx);
    if (!original.ok) return original;
    const f = officeFixture(join(ctx.universeRoot, 'base-change-report'), 'happy');
    const run = f.d.run;
    let baseBuild: string | null = '26100';
    f.d.run = (args, ms) => {
      if (args[0] === 'exec' && args.at(-1)?.includes('CurrentBuild')) {
        if (args[1] === 'sim-base') return baseBuild === null
          ? { status: 0, stdout: '28000', timedOut: true } : { status: 0, stdout: baseBuild };
        return { status: 0, stdout: '26100' };
      }
      return run(args, ms);
    };
    const invoke = async (action: string) => {
      const p = new Command().exitOverride(); registerWinOfficeCommands(p, async () => f.d);
      let output = ''; const log = console.log;
      try {
        console.log = (...args: unknown[]) => { output += args.join(' '); };
        await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
      } finally { console.log = log; }
      return JSON.parse(output);
    };
    await invoke('up');
    assert.equal((await invoke('status')).baseChange.status, 'unknown', 'matching builds cannot prove an unchanged base');
    baseBuild = '28000';
    const changed = await invoke('status');
    assert.equal(changed.baseChange.status, 'changed', 'different live and snapshot builds identify a changed base');
    assert.equal(changed.baseProvenance.windowsBuild, '26100', 'the snapshot build stays the clone build');
    baseBuild = null;
    assert.equal((await invoke('status')).baseChange.status, 'unknown', 'unreadable live build is unknown');
    return { ok: true };
  },
}];
