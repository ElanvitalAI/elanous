// NO-TERMINAL-IS-NOT-NO-WORK (12-31 13:11: one helper file on two Macs could not be executed, no terminal started, and both took nothing for over an
// hour, reviews included). The shipped sweep, policy, contract and admission; only the answer of the machine is made up.
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, notReadyNote, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-31T04:11:52Z');
const answer = (terminal: string): string => ['os=Darwin', 'arch=arm64', 'bun=1.5.0', 'server_bun=1.5.0', 'node=v26.14.0', 'git=git version 2.53.0', 'tailnet=ok', 'tailnet_name=ok',
  'repo=/work', 'work_tree=true', 'origin_url=https://example.invalid/r.git', 'git_name=hand', 'git_email=hand@example.invalid', 'git_identity=ok', 'modules=/work', 'native=ok', `pty_spawn=${terminal}`, 'gh=ok', 'gh_auth=ok', 'codex=ok', 'brain_login=ok',
  'eln_version=0.4.34', 'impl_role=ok', 'remote_peer=ok', 'gate_runtime=ok', 'gate_role=ok', 'gate_mirror=ok', `gate_mirror_main=${'a'.repeat(40)}`, `gate_mirror_main_epoch=${+now / 1000}`, `gate_mirror_now=${+now / 1000}`,
  `disk_free_kb=${500 * 1048576}`, `root_free_kb=${500 * 1048576}`, 'data_disk=ok', 'unheld=ok', `mem_total_kb=${64 * 1048576}`, `epoch=${+now / 1000}`].join('\n');
const own: HostFact = { host: 'own-mac', source: 'ledger', state: 'active', hq: false, paid: false, paidApproved: false, tags: [], roles: ['gate', 'hand', 'review'], health: 'healthy', priority: 1, ncpu: 16, note: null };
const rented: HostFact = { ...own, host: 'spot', paid: true, paidApproved: true, preemptible: true, tags: ['billing:spot'] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-TERMINAL-IS-NOT-NO-WORK',
  title: 'A machine of ours that starts no terminal keeps the reviews and gives up the work that needs a terminal',
  async run(ctx) {
    const policy = loadReadinessPolicy(), contract = loadReadinessContract();
    const measured = async (host: HostFact, terminal: string): Promise<ReadinessRow> => {
      let row: ReadinessRow | undefined;
      const ssh: SshPort = async () => ({ status: 0, stdout: answer(terminal), stderr: '', startMs: +now, endMs: +now });
      await sweepReadiness({ policy, done: null, hosts: [host], ssh, now: () => now, apply: async () => false,
        role: { hqVersion: '0.4.34', maxPatchLag: 9, mirrorMaxMainAgeS: contract!.mirrorMaxMainAgeS }, writeRows: rows => { row = rows[0]?.row; return rows.length; } });
      return row!;
    };
    const closed = (host: HostFact, row: ReadinessRow): string[] => ['review', 'hand-placement', 'ta-launch', 'tsc', 'pregate']
      .filter(purpose => readinessBlocks({ ...host, readiness: row }, purpose, policy, null, contract, +now) !== null);
    const well = await measured(own, 'ok'), ill = await measured(own, 'failed'), spot = await measured(rented, 'failed');
    ctx.recorder.event('no-terminal', { well: closed(own, well), ill: closed(own, ill), verdict: ill.verdict, failed: ill.failed, spot: spot.verdict });
    deepStrictEqual(closed(own, well), [], `a whole machine takes everything: ${JSON.stringify(well)}`);
    strictEqual(ill.verdict, 'ready', `the machine stays in work: ${ill.failed.join(',')}`);
    strictEqual(notReadyNote({ readiness: ill }), null, 'its health row is not closed');
    deepStrictEqual(closed(own, ill), ['hand-placement', 'ta-launch', 'tsc', 'pregate'], 'only the work that needs a terminal stops');
    deepStrictEqual([spot.verdict, spot.failed.includes('pty_spawn')], ['not-ready', true], 'a rented server is replaced as before');
    return { ok: true };
  },
}];
