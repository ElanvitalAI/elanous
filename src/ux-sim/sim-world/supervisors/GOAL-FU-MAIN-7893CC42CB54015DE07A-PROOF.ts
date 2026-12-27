import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { finishShard, sh, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7893CC42CB54015DE07A-PROOF',
  title: 'Prove shard-placement timeout subprocess initializes land-checks-remote, reaches simulated SSH, and records fallback host',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'ratchet-ledger');
    mkdirSync(stateRoot, { recursive: true });
    const ledgerFile = join(stateRoot, 'attempts');
    const remoteModule = join(repo, 'src/land-graph/land-checks-remote.ts');
    const script = `
      import { dispatchRatchet, loadLandChecksPolicy } from ${JSON.stringify(remoteModule)};
      dispatchRatchet({ hosts: ['short', 'free'], head: 'abc', pr: '7' }, {
        createBundle: () => 'bundle', removeLocal() {}, now: Date.now, copy: () => true,
        probe: h => ({status: 0, stdout: '134217728 ' + (h === 'short' ? 1 : 134217728) + ' 0 0'}),
        ssh() { console.error('entered-ssh'); Bun.sleepSync(30000); }
      }, loadLandChecksPolicy());
    `;
    const r = await sh(process.execPath, ['-e', script], { timeoutMs: 2000 });
    assert.equal(r.rc, 124, `expected rc=124, got ${r.rc} (out=${r.out})`);
    assert.ok(r.out.includes('entered-ssh'), `expected entered-ssh in output, got: ${r.out}`);

    const paths = { tools: '/seat/OP/tools', repo, stateRoot, ledgerFile } as LivePaths;
    const result = finishShard(paths, 'ratchet', { host: 'short', spot: true }, 'short', [], false, 2000, 2, r);
    const row = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    assert.equal(row.host, 'free');
    assert.equal(row.verdict, 'unmeasured');
    assert.equal(row.rc, 124);
    assert.equal(result.verdict, 'unmeasured');
    return { ok: true };
  },
}];
