import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import { officeFixture } from './win-virtual-office-clones.js';

/** Run the real office CLI and fan-out together; only the carrier and guest transport are fake. */
export async function proveContinuity(root: string) {
  for (const action of ['add', 'remove', 'replace', 'abort-remove', 'abort-replace'] as const) {
    const f = officeFixture(join(root, action), 'happy');
    const deps: OfficeMemberDeps = f.d;
    const invoke = async (args: string[]) => {
      const cli = new Command().exitOverride();
      registerWinOfficeCommands(cli, async () => deps);
      await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
    };
    await invoke(['up', '--n', '3']);
    if (action === 'remove' || action === 'abort-remove') await invoke(['add']);
    const members = JSON.parse(readFileSync(f.journal, 'utf8')).members as { name: string; uuid: string }[];
    const peers = action === 'add' ? members.slice(0, 2) : [members[0]!, members[2]!];
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const controller = new AbortController();
    const prepare = deps.prepare;
    if (action === 'remove' || action === 'abort-remove') deps.waitForPart = async () => { entered(); await gate; if (action === 'abort-remove') controller.abort(); };
    else deps.prepare = async name => { entered(); await gate; if (action === 'abort-replace') controller.abort(); await prepare(name); };
    if (action === 'abort-replace' || action === 'abort-remove') deps.signal = controller.signal;
    const argv = action === 'abort-replace' ? ['replace', '2'] : action === 'remove' || action === 'abort-remove' ? ['remove', '2'] : action === 'replace' ? ['replace', '2'] : ['add'];
    f.calls.length = 0;
    const change = invoke(argv);
    try {
      await ready;
      // The same membership lock must reject an overlapping change, not stall the work on peers.
      await assert.rejects(invoke(['add']), /vm-busy/);
      const worked: string[] = [];
      const host: OfficeHost = {
        owner: 'continuity-fixture',
        target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => peers.map(m => ({ id: m.name, tags: ['peer'] })),
        plan: async () => [{ layer: 'ps', task: 'read inventory', readOnly: true }],
        stopped: () => false,
        subCaptain: async pc => {
          if (f.vms.get(pc.id) !== 'running') return { status: 'failed', reason: 'PC not running' };
          worked.push(pc.id);
          return { status: 'done', reason: 'Inventory read' };
        },
        screenAdmission: async () => 'allow', remoteAct: async () => ({ status: 'failed', reason: 'Unexpected screen' }),
        publish: async () => {},
      };
      const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['peer'], task: 'read inventory' }, host);
      assert.equal(receipt.status, 'done');
      assert.deepEqual(receipt.success.sort(), peers.map(m => m.name).sort());
      assert.deepEqual(worked.sort(), peers.map(m => m.name).sort());
    } finally { release(); }
    if (action === 'abort-replace' || action === 'abort-remove') await assert.rejects(change, /aborted/i);
    else await change;
    assert.deepEqual(f.calls.filter(args => args.some(arg => peers.some(peer => arg === peer.name || arg === peer.uuid))), []);
    for (const peer of peers) assert.equal(f.vms.get(peer.name), 'running');
    const journal = JSON.parse(readFileSync(f.journal, 'utf8'));
    assert.equal(journal.readyCount, action === 'add' || action === 'abort-remove' ? 4 : 3);
  }
}
