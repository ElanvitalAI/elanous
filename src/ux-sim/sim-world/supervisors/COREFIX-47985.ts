import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runOffloadJob } from '../../../kit/gate-desk/live.js';
import { prove } from './MSB1-REMOTE-FETCH-RC255.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = 'a'.repeat(40);
const lock = 'TSC_SLOT refused kind=affected owner=pregate:x reason=no-free-slot why="ledger lock unavailable" waited=600s\n';
const memory = 'warning: commit-graph write failed\nTSC_SLOT refused kind=affected owner=pregate:x reason=no-free-slot why="mem available 23 GB − 16 reserve < affected 14 GB" waited=600s\n';
const ssh = 'ssh: connect to host msb1 port 22: Connection refused\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47985',
  title: 'Ledger lock refusal is not a memory wait',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'corefix-47985-'));
    try {
      const failures: string[] = [];
      for (const c of [
        { name: 'C1 ledger lock', text: lock, rc: 75, expectedRc: 75, reason: undefined, why: undefined },
        { name: 'E1 memory', text: memory, rc: 75, expectedRc: null, reason: 'remote-mem-wait', why: 'infra remote-mem-wait' },
        { name: 'E1 ssh', text: ssh, rc: 255, expectedRc: 255, reason: undefined, why: undefined },
      ]) {
        const job = { schema: 1 as const, key: c.name.replaceAll(' ', '-'), kind: 'offload-run', by: 'sim', params: { repo: '.', snapshot: head, cmd: '["tsc"]' }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'msb1' };
        const result = runOffloadJob(job, { stateRoot: dir, timeoutMs: 1000, runRemote: () => ({ kind: 'ran', host: 'msb1', rc: c.rc, commit: head, ms: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(c.text) }) });
        const receipt = !('busy' in result) && result.receiptPath ? JSON.parse(readFileSync(result.receiptPath, 'utf8')) : {};
        const observed = 'busy' in result ? { busy: result.busy } : { rc: result.rc, why: result.why, receiptRc: receipt.rc, reason: receipt.reason };
        const expected = { rc: c.expectedRc, why: c.why, receiptRc: c.expectedRc, reason: c.reason };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${c.name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      }
      const prior = prove(dir, false);
      if (!prior.ok) failures.push(`U1 desk: expected memory refusal and retry on other host, observed ${prior.diff}`);
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
