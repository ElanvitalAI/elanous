import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { runOfficeMemberScene } from '../desktop/elan-ask-run-b36ceb74-3f2e-42e9-b1da-76eb4502edaf-rest-open.js';
import { officeFixture } from './win-virtual-office-clones.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-7D2F200C-19851-1-PROOF',
  title: 'Office member scene executes C1-C4 against shipped CLI and passes green',
  async run(ctx) {
    // U1: verify the shipped win office CLI exposes remove (--now) and replace.
    const cli = new Command();
    registerWinOfficeCommands(cli);
    const office = cli.commands.find(c => c.name() === 'win')?.commands.find(c => c.name() === 'office');
    const removeCmd = office?.commands.find(c => c.name() === 'remove');
    const replaceCmd = office?.commands.find(c => c.name() === 'replace');
    assert.ok(removeCmd, 'win office remove must be registered');
    assert.ok(removeCmd.options.some(o => o.long === '--now'), 'win office remove --now must be registered');
    assert.ok(replaceCmd, 'win office replace must be registered');

    // C1: verify the desktop scene executes C1-C4 and passes, and its expect file is green.
    const expectDoc = JSON.parse(
      readFileSync(join(process.cwd(), 'src/ux-sim/worlds/expect/desktop/elan-ask-run-b36ceb74-3f2e-42e9-b1da-76eb4502edaf-rest-open.json'), 'utf8'),
    ) as { entries: Record<string, { expect: string }> };
    assert.equal(
      expectDoc.entries['desktop/ELAN-ASK-RUN-B36CEB74-3F2E-42E9-B1DA-76EB4502EDAF-REST-OPEN']?.expect,
      'green',
    );

    const events: { kind: string; data: Record<string, unknown> }[] = [];
    const innerCtx = {
      ...ctx,
      recorder: { ...ctx.recorder, event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) },
    };
    const result = await runOfficeMemberScene(innerCtx);
    assert.deepEqual(result, { ok: true });
    assert.equal(events.filter(e => e.data.measured === false).length, 0);
    assert.equal(events.find(e => e.kind === 'C1')?.data.measured, true);
    assert.equal(events.find(e => e.kind === 'C2')?.data.measured, true);
    assert.equal(events.find(e => e.kind === 'C4')?.data.measured, true);

    // E1: verify a regression (touching a peer member) fails the scene instead of passing.
    const failingFixture: typeof officeFixture = (fixtureRoot, scenario, crash) => {
      const f = officeFixture(fixtureRoot, scenario, crash);
      const run = f.d.run;
      f.d.run = (args, timeoutMs) => {
        if (args[0] === 'delete') {
          const peer = [...f.vms.keys()].find(name => name !== 'sim-base' && name !== 'sim-unrelated' && name !== args[1] && f.ids.get(name) !== args[1]);
          if (peer) f.calls.push(['status', peer]);
        }
        return run(args, timeoutMs);
      };
      return f;
    };
    const failResult = await runOfficeMemberScene({ ...ctx, universeRoot: join(ctx.universeRoot, 'e1'), recorder: { ...ctx.recorder, event: () => {} } }, failingFixture);
    assert.equal(failResult.ok, false);

    ctx.recorder.event('case-repair-7d2f200c-19851-1', { measured: true, cliRegistered: true, sceneOk: result.ok, regressionBlocked: !failResult.ok });
    return { ok: true };
  },
}];
