import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareCarrier } from '../../../land-graph/win-carrier-prepare.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { vmProbe, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl } from '../desktop/win-scenario-prlctl-transport.js';
import { exerciseParallels } from '../land/win-test-host-parallels-register.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-PRL-CARRIER-READY-PROOF', title: 'Stopped carrier → prepare → running base; merged PR → receipt',
  async run(ctx) {
    const p = runnerPolicy(), files = new Map<string, Buffer>(), calls: string[][] = [];
    let state = 'stopped', prepared = false, ro = false, mapped = false, snapshot = '';
    const host = { host: 'sim-carrier', health: 'healthy' as const, hq: true, paid: false, paidApproved: false, roles: [],
      tags: ['role:win-test', 'os:windows', 'arch:arm64', 'prl-vm:sim-vm', 'prl-snapshot:user-base'] };
    const id = '{11111111-1111-1111-1111-111111111111}';
    const run: PrlRun = args => {
      calls.push(args);
      const ok = (stdout = '') => ({ status: 0, stdout });
      switch (args[0]) {
        case 'list': return ok('ID: ' + id);
        case 'status': return ok('VM sim-vm exist ' + state);
        case 'set':
          if (args.includes('--shf-host-set') && !mapped) return { status: 1, stdout: '' };
          if (args.includes('--mode')) { ro = args.includes('ro'); mapped = true; }
          return ok();
        case 'start': state = 'running'; return ok();
        case 'exec': {
          assert.equal(state, 'running');
          const body = args.at(-1)!;
          if (body.includes("; & (Join-Path") && body.includes("'prepare.ps1')")) {
            assert(ro && mapped, 'bundle arrives through the read-only dedicated share');
            const script = files.get('prepare.ps1')!.toString();
            assert(script.includes('Get-AuthenticodeSignature') && script.includes('Expand-Archive'));
            assert(script.includes(p.bun_exe.replace(p.prl.prepare.root, './stage')) || script.includes('./stage/bun/bun.exe'));
            assert(script.includes(p.prl.pwsh)); prepared = true;
          }
          return ok(body.includes('Test-Path -LiteralPath') ? 'no' : '');
        }
        case 'snapshot': assert(prepared); assert.equal(state, 'running'); snapshot = args[3]!; return ok();
        case 'snapshot-list': return ok(JSON.stringify({ [id]: { name: snapshot }, '{user}': { name: 'user-base' } }));
        default: throw Error('Unexpected mutation: ' + args[0]);
      }
    };
    // ps1-encoding: not-ps1 fixture bundle.zip
    const bundle = join(ctx.universeRoot, 'bundle.zip'); writeFileSync(bundle, 'synthetic app folder');
    const input = { host: host.host, bundle, by: 'sim-writer', hosts: [host], run,
      sh: (cmd: string) => ({ status: 0, stdout: cmd.includes('&& pwd') ? '/sim/share' : 'got' }),
      share: { guestDir: p.prl.guest_share + '\\sim', put: (n: string, b: Buffer) => { files.set(n, b); }, putFile: (n: string, f: string) => { files.set(n, readFileSync(f)); }, cleanup() {} },
      record: async (w: import('../../../resource-ledger/host-registry.js').HostWrite) => {
        assert(prepared && snapshot); assert.deepEqual(w.removeTags, host.tags.filter(t => t.startsWith('prl-snapshot:')));
        host.tags = [...host.tags.filter(t => !t.startsWith('prl-snapshot:')), ...w.addTags!];
        return { result: 'applied', why: 'recorded' };
      } };
    const result = await prepareCarrier(input);
    assert.equal(result.result, 'applied'); assert.notEqual(snapshot, 'user-base');
    assert(host.tags.includes('prl-snapshot:' + snapshot));
    await prepareCarrier(input); // existing rw/ro mapping is repaired through --shf-host-set
    assert(calls.some(a => a.includes('--shf-host-add')) && calls.some(a => a.includes('--shf-host-set')));
    const count = calls.filter(a => a[0] === 'snapshot').length;
    await assert.rejects(() => prepareCarrier({ ...input, run: (a, ms) => a.at(-1)?.includes("; & (Join-Path")
      ? { status: 1, stdout: 'Signature invalid' } : run(a, ms) }), /guest script/);
    assert.equal(calls.filter(a => a[0] === 'snapshot').length, count, 'failed install never publishes a base');
    const probe = fakePrl();
    const named: PrlRun = (a, ms) => a[0] === 'snapshot-list' ? { status: 0, stdout: JSON.stringify({ [id]: { name: 'named-base' } }) }
      : (a[0] === 'snapshot-switch' && assert.equal(a[3], id), probe.run(a, ms));
    assert.equal((await vmProbe({ host: 'local', vm: 'sim-vm', snapshot: 'named-base' }, ctx.universeRoot, named, undefined, { carrier: cmd => cmd.startsWith('# ELANOUS_ADAPTIVE_ACQUIRE') ? { status: 0, stdout: 'acquired' } : cmd.startsWith('# ELANOUS_ADAPTIVE_RELEASE') ? { status: 0, stdout: 'released' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_START') ? { status: 0, stdout: 'ready' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_') ? { status: 0, stdout: 'ok' } : { status: 0, stdout: 'System-wide memory free percentage: 85%' } })).result, 'pass');
    await exerciseParallels(ctx.universeRoot, true);
    ctx.recorder.event('carrier-ready', { prepared, snapshot, merged: 'receipt-pass → receipt-fail', base: 'stopped', probe: 'UUID' });
    return { ok: true };
  },
}];
