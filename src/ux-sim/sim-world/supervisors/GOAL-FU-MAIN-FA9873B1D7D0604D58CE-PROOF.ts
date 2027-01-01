// PR #53526 repaired the synthetic checkout by providing its origin URL.
// Exercise the production sweep and ta-launch admission with synthetic SSH observations.
import { readFileSync } from 'node:fs';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { parseReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { rollout } from '../../../kit/host-readiness/rollout.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { spotFact } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FA9873B1D7D0604D58CE-PROOF',
  title: 'Git identity holds ta-launch until repaired',
  async run(ctx) {
    const policy = loadReadinessPolicy();
    const parsed = parseReadinessContract(readFileSync(readinessContractPath(), 'utf8'));
    if (!parsed.contract) return simWorldFailure('readiness contract failed to parse', 'contract is required');
    const contract = rollout(policy, parsed.contract, null, [], 1000, 0).contract;
    const host = spotFact('synthetic', { health: 'healthy' });
    const base: Record<string, string> = {
      epoch: '1', tailnet: 'ok', git: 'git', node: `v${policy.nodeMinMajor}.0`, bun: '1', repo: '/r', native: 'ok',
      disk_free_kb: '209715200', mem_total_kb: '67108864', root_free_kb: '209715200', data_disk: 'ok',
      tailnet_name: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', remote_peer: 'ok',
      work_tree: 'true', origin_url: 'https://example.invalid/repo.git', git_name: 'sim', git_email: 'sim@example.invalid',
      gh: 'ok', codex: 'ok', brain_login: 'ok', gh_auth: 'ok', pod_host: 'ok',
      docker_bytes: String(contract.podMinGb! * 1073741824), brain_auth: 'ok', desktop: 'ok', eln_version: '1.0.0',
    };
    async function admit(fields: Record<string, string>): Promise<string | null> {
      const rows: ReadinessRow[] = [];
      await sweepReadiness({ policy, done: null, hosts: [host], now: () => new Date(1000),
        role: { hqVersion: '1.0.0', maxPatchLag: contract.maxPatchLag },
        ssh: async () => ({ status: 0, stdout: Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n'), stderr: '', startMs: 1000, endMs: 1000 }),
        writeRows: batch => { for (const item of batch) rows.push(item.row); return batch.length; } });
      if (rows.length !== 1) throw new Error(`expected one readiness row, got ${rows.length}`);
      return readinessBlocks({ ...host, readiness: rows[0] }, 'ta-launch', policy, null, contract, 1000);
    }
    const broken = await admit({ ...base, git_name: '' });
    const repaired = await admit(base);
    const withoutOrigin = { ...base }; delete withoutOrigin.origin_url;
    const disabled = await admit(withoutOrigin);
    ctx.recorder.event('ta-launch-readiness', { broken, repaired, disabled });
    if (!broken?.includes('git_identity')) return simWorldFailure(`broken=${JSON.stringify(broken)}`, 'missing git identity must hold ta-launch');
    if (repaired !== null) return simWorldFailure(`repaired=${JSON.stringify(repaired)}`, 'repaired git identity must admit ta-launch');
    if (!disabled?.includes('work_tree')) return simWorldFailure(`disabled=${JSON.stringify(disabled)}`, 'removing origin_url must restore the original failure');
    return { ok: true };
  },
}];
