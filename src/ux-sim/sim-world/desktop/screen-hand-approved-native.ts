import { strict as assert } from 'node:assert';
import { attachComputerUseSupervisor } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { createNativeComputerUseHost, type NativeInputCommand, type ScreenLedgerRow } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

/** Exercise the supervisor's one-use admission at the native hand, with only the OS input faked. */
export async function approvedFileWindow(root: string) {
  const brain = fakeBrain();
  const received: NativeInputCommand[] = [];
  const rows: ScreenLedgerRow[] = [];
  const host = createNativeComputerUseHost({ gateway: brain.host.gateway, policy: brain.host.policy,
    brain: (req, signal) => brain.host.bind(req, signal), leaseRoot: root,
    backend: { platform: 'synthetic', async apply(command) { received.push(command); return { applied: true }; } },
    ledger: { append(row) { rows.push(row); } },
  });
  const signal = new AbortController().signal;
  const supervisor = attachComputerUseSupervisor({ graphId: root, runId: root, nodeId: root,
    goal: 'Open file', targetApp: 'FixtureApp', irreversible: [] }, { stateRoot: root });
  assert.equal(supervisor.preflight(), undefined);
  const session = await host.bind({ type: 'session.create', data: { mode: 'drive', target_app: 'FixtureApp' } }, signal);
  try {
    const command = { cmd_id: 'file', line: 'click 12 34' };
    assert.deepEqual(await session.execute(command, signal), { ok: false, status: 'failed', applied: false,
      recorded: false, retry: false, reason: 'no supervised delivery' });
    assert.equal(supervisor.command(command, { mode: 'drive', signal }), undefined);
    assert.deepEqual(await session.execute(command, signal), { cmd_id: 'file', ok: true, status: 'applied',
      applied: true, recorded: true, retry: false });
    assert.deepEqual(await session.execute(command, signal), { ok: false, status: 'failed', applied: false,
      recorded: false, retry: false, reason: 'no supervised delivery' });
    assert.deepEqual(received, [{ cmdId: 'file', line: 'click 12 34', verb: 'click', mode: 'drive', targetApp: 'FixtureApp' }]);
    assert.deepEqual(rows.map(row => row.phase), ['begin', 'applied']);
  } finally { await session.close(); supervisor.close('done'); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-HAND-APPROVED-NATIVE', title: 'Approved native hand executes a file-window action',
  async run(ctx) {
    await approvedFileWindow(ctx.universeRoot);
    ctx.recorder.event('native-approved-file-window', { applied: 1, unsupervised: 0, replayed: 0 });
    return { ok: true };
  },
}];
