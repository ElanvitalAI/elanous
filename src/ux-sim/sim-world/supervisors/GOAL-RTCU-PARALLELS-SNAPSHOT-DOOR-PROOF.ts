import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerParallelsSnapshotDoor } from '../../../cli/parallels-snapshot-door.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-PARALLELS-SNAPSHOT-DOOR-PROOF',
  title: 'Snapshot-test CLI reports measured snapshot and restore rows, including failure and handoff',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(join(ctx.universeRoot, 'snapshot-door'));
    const p = runnerPolicy().prl;
    const carrier = `sim-carrier-${ctx.seed}`;
    assert.equal(writeHost({ op: 'add', host: carrier, health: 'ready', by: 'GUARDIAN', reason: 'synthetic carrier', kind: 'host',
      addTags: ['experiment:allowed', p.vm_tag + ':guest', p.snapshot_tag + ':clean'] }, { ledgerPath }).result, 'applied');
    for (const mode of ['ok', 'task-fail', 'restore-fail', 'switch-fail', 'busy', 'shared', 'empty', 'text'] as const) {
      const trace: string[] = [];
      let state = 'suspended', switches = 0, dirty = false;
      const run: PrlRun = args => {
        const verb = args[0], body = args.at(-1)!;
        assert.equal(verb === 'list' ? args[2] : args[1], 'guest');
        if (verb === 'list') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (verb === 'snapshot-list') return { status: 0, stdout: '{"{base}":{"name":"clean"}}' };
        if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}\n` };
        if (verb === 'snapshot-switch') {
          trace.push('snapshot'); switches++;
          assert.equal(body, '{base}');
          if (mode === 'switch-fail' || (mode === 'restore-fail' && switches === 2)) return { status: 1, stdout: '' };
          state = 'suspended'; dirty = false;
        }
        if (verb === 'resume') { trace.push('resume'); state = 'running'; }
        if (verb === 'suspend') state = 'suspended';
        if (verb === 'exec') {
          assert.equal(state, 'running');
          if (body.includes('Test-Path')) return { status: 0, stdout: mode === 'shared' ? 'shared' : 'isolated' };
          if (body.includes(':ok')) {
            trace.push('test'); dirty = true;
            const marker = /'([\da-f-]+):ok'/u.exec(body)?.[1];
            assert.ok(marker);
            return { status: 0, stdout: marker + (mode === 'task-fail' ? ':failed' : ':ok') };
          }
        }
        return { status: 0, stdout: '' };
      };
      let output = '', exitCode = -1;
      const cli = new Command().exitOverride();
      registerParallelsSnapshotDoor(cli.command('win-receipt'), {
        readScript: async () => mode === 'empty' ? '' : "Write-Output 'synthetic-script-private'",
        runnerOptions: { ledgerPath, connect(host) {
          assert.equal(host, carrier);
          return { run, sh(cmd) {
            trace.push(cmd.includes('rm -rf') ? 'unlock' : 'lock');
            return { status: 0, stdout: mode === 'busy' ? 'busy' : 'got' };
          } };
        } }, emit: s => { output = s; }, exit: code => { exitCode = code; },
      });
      await cli.parseAsync(['win-receipt', 'snapshot-test', 'config-change', ...(mode === 'text' ? [] : ['--json'])], { from: 'user' });
      assert.equal(output.includes('synthetic-script-private'), false);
      assert.equal(exitCode, mode === 'ok' || mode === 'text' ? 0 : 1, JSON.stringify({ mode, output, trace }));
      if (mode === 'text') assert.match(output, /snapshot: pass\ntest: pass\nrestore: pass/);
      else {
        const out = JSON.parse(output);
        if (mode === 'empty') { assert.equal(out.status, 'needs-human'); assert.deepEqual(trace, []); continue; }
        assert.equal(out.realPc.touched, false);
        const expected = mode === 'ok' ? ['pass', 'pass', 'pass'] : mode === 'task-fail' ? ['pass', 'fail', 'pass'] :
          mode === 'restore-fail' ? ['pass', 'unverified', 'fail'] : mode === 'switch-fail' ? ['fail', 'not-run', 'not-run'] :
          mode === 'busy' ? ['not-run', 'not-run', 'not-run'] : ['pass', 'unverified', 'pass'];
        assert.deepEqual(out.rows.map((r: { status: string }) => r.status), expected);
        if (mode === 'restore-fail') { assert.equal(out.receipt, undefined); assert.ok(out.blocked.humanAction); }
      }
      assert.deepEqual(trace, mode === 'busy' ? ['lock'] : mode === 'switch-fail' ? ['lock', 'snapshot', 'unlock'] :
        ['lock', 'snapshot', 'resume', ...(mode === 'shared' ? [] : ['test']), 'snapshot', 'unlock']);
      assert.equal(dirty, mode === 'restore-fail');
      if (!['busy', 'restore-fail'].includes(mode)) assert.equal(state, 'suspended');
      ctx.recorder.event('rtcu.snapshot-door', { mode, exitCode, trace });
    }
    // E2-E7: no new process lifecycle implementation; carrier execution is the existing transport.
    return { ok: true };
  },
}];
