import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, sceneToolInventory, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { withOpsValuesText } from '../../../kit/ops-values/reader.js';
import { spotFact } from '../ops/host-readiness-sandbox.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62708-PROOF',
  title: 'Readiness contract memo, policy text cache, scene inventory, and spot-shard mirror admission work together',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const prevState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    try {
      const contractPath = join(ctx.universeRoot, 'resource-readiness.yaml');
      const shipped = readFileSync(readinessContractPath(), 'utf8');
      writeFileSync(contractPath, shipped);

      const first = loadReadinessContract(contractPath);
      const second = loadReadinessContract(contractPath);
      if (first === second) return { ok: false, diff: 'loadReadinessContract must return a fresh clone' };
      const originalLag = first.maxPatchLag;
      (first as { maxPatchLag: number }).maxPatchLag = originalLag + 99;
      if (loadReadinessContract(contractPath).maxPatchLag !== originalLag) {
        return { ok: false, diff: 'mutating returned contract poisoned memo' };
      }

      const bumped = shipped.replace(/max_patch_lag:\s*\d+/u, `max_patch_lag: ${originalLag + 1}`);
      writeFileSync(contractPath, bumped);
      if (loadReadinessContract(contractPath).maxPatchLag !== originalLag + 1) {
        return { ok: false, diff: 'loadReadinessContract served stale memo after file change' };
      }

      const policyA = 'gate:\n  on: true\n';
      const policyB = 'gate:\n  on: false\n';
      if (withOpsValuesText('host-readiness.yaml', policyA, { stateRoot }) !== policyA) {
        return { ok: false, diff: 'withOpsValuesText altered unchanged default text' };
      }
      if (withOpsValuesText('host-readiness.yaml', policyB, { stateRoot }) !== policyB) {
        return { ok: false, diff: 'withOpsValuesText returned stale cached text' };
      }

      const packRoot = join(ctx.universeRoot, 'packs');
      const packYaml = 'schema: 1\nworld: supervisors\nscenarios:\n  - id: s1\n    tools: [rg, bun]\n';
      const files = {
        exists: (p: string) => p === packRoot || p === join(packRoot, 'sim-world-supervisors.yaml'),
        isFile: (p: string) => p === join(packRoot, 'sim-world-supervisors.yaml'),
        list: (p: string) => (p === packRoot ? ['sim-world-supervisors.yaml'] : []),
        read: () => packYaml,
      };
      const inv = sceneToolInventory(packRoot, files);
      if (inv.unreadable.length || !inv.tools.includes('bun') || !inv.tools.includes('rg')) {
        return { ok: false, diff: `sceneToolInventory failed: ${JSON.stringify(inv)}` };
      }

      const contract = loadReadinessContract(readinessContractPath());
      const loaded = loadReadinessPolicy();
      const policy = { ...loaded, lifecycle: contract.lifecycle, capabilityAge: contract.capabilityAge };
      const now = Date.UTC(2026, 11, 21);
      const spot = spotFact('sim-spot');
      const rows = new Map<string, ReadinessRow>();
      await sweepReadiness({
        policy,
        done: null,
        now: () => new Date(now),
        tipEpoch: now / 1000,
        role: { hqVersion: '1.0.0', maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
        hosts: [spot],
        ssh: async () => ({
          status: 0,
          stdout: [
            'tailnet=ok', 'bun=1', 'git=git', `node=v${policy.nodeMinMajor}.0`, 'repo=/test',
            'native=ok', 'disk_free_kb=99999999', 'mem_total_kb=99999999', `epoch=${now / 1000}`,
            `head_epoch=${now / 1000}`, 'work_tree=true', 'origin_url=https://example.invalid/sim.git',
            'git_name=sim', 'git_email=sim@example.invalid', 'root_free_kb=209715200', 'data_disk=ok',
            'tailnet_name=ok', 'remote_peer=ok', 'gate_mirror=ok',
            'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            `gate_mirror_main_epoch=${now / 1000}`, `gate_mirror_now=${now / 1000}`,
            'pty_spawn=ok', 'gate_runtime=ok', 'eln_version=1.0.0', 'brain_auth=ok',
          ].join('\n'),
          stderr: '',
          startMs: now,
          endMs: now,
        }),
        writeRows: batch => {
          for (const { host, row } of batch) rows.set(host, row);
          return batch.length;
        },
      });
      const blocked = readinessBlocks({ ...spot, readiness: rows.get(spot.host) }, 'pregate', policy, null, contract, now);
      if (blocked !== null) return { ok: false, diff: `expected pregate admission, got: ${blocked}` };
      ctx.recorder?.event('land-repair-62708-verified');
      return { ok: true };
    } finally {
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevState;
    }
  },
}];
