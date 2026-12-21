// REVIEW-PLACEMENT-OUTBOX-RC-FU (#48511 r2) — the ordinary placement path must keep the remote outbox when the fetch rc ≠ 0.
// The remote host is a fake directory under ctx.universeRoot; placeSelfReview, seedOutboxTar and livePlacementDeps are production code.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview, seedOutboxTar, type PlacementRunDeps,
} from '../../../agent-substrate/review-placement.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pr = 48511;
const ledgerRel = 'stage-ledger/review.jsonl';
const row = JSON.stringify({ phase: 'result', meta: { pr, verdict: 'pass' } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-PLACEMENT-OUTBOX-RC-FU',
  title: 'Ordinary placement keeps the remote outbox when the fetch rc is non-zero',
  async run(ctx) {
    const root = ctx.universeRoot;
    const remote = join(root, 'remote-outbox');
    const hq = join(root, 'hq');
    mkdirSync(dirname(join(remote, ledgerRel)), { recursive: true });
    writeFileSync(join(remote, ledgerRel), `${row}\n`);
    const archive = seedOutboxTar(remote, [pr]);
    if (!archive) return simWorldFailure('fake remote outbox could not be archived');
    const localHost = randomUUID(), host = randomUUID(), id = randomUUID();
    let fetchRc = 255;
    const calls: string[] = [];
    const deps: PlacementRunDeps = {
      hosts: () => ({ localCap: 0, hosts: [{ host, cap: 1, load1: 0, ncpu: 1 }] }),
      // Keep the simulated host independent of live fleet capacity.
      place: ({ candidates }) => candidates.map(candidate => candidate.host),
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null,
      seedOutbox: () => null, callId: () => id,
      sleep: () => { throw new Error('Unexpected placement wait'); }, now: () => 0,
      log: event => { if (event.startsWith('outbox-')) calls.push(event); },
      ssh: (_, command) => {
        if (command.includes('tar -cf - .') && command.includes(id)) {
          // Even a readable archive cannot override a failed SSH exit.
          calls.push('fetch');
          return { rc: fetchRc, stdout: archive };
        }
        if (command.startsWith('rm -rf ') && command.includes(id)) {
          calls.push('remove');
          rmSync(remote, { recursive: true, force: true });
        }
        return { rc: 0, stdout: Buffer.alloc(0) };
      },
      mergeOutbox: livePlacementDeps(hq).mergeOutbox,
    };
    const run = () => placeSelfReview({
      localHost, policy: loadReviewPlacementPolicy(), reviewArgv: [String(pr)], prArgs: [String(pr)], env: { NODE_ENV: 'test' },
    }, deps);
    const diffs: string[] = [];
    const expectEq = (what: string, got: unknown, want: unknown) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    };

    const first = await run();
    ctx.recorder.event('placement.fetch-rc-255', { rc: first, calls: [...calls] });
    expectEq('rc after a failed fetch (rc 255)', first, 75);
    expectEq('calls after a failed fetch', calls, ['fetch', 'outbox-retained']);
    expectEq('remote outbox kept after a failed fetch', existsSync(join(remote, ledgerRel)), true);
    expectEq('HQ ledger untouched after a failed fetch', existsSync(join(hq, ledgerRel)), false);

    fetchRc = 0;
    const second = await run();
    ctx.recorder.event('placement.fetch-rc-0', { rc: second, calls: [...calls] });
    expectEq('rc after a successful fetch', second, 0);
    expectEq('calls after the retry', calls.slice(2), ['fetch', 'outbox-merged', 'remove']);
    expectEq('verdict saved at HQ', existsSync(join(hq, ledgerRel)) ? readFileSync(join(hq, ledgerRel), 'utf8').trim() : null,
      '{"phase":"result","meta":{"pr":48511,"verdict":"pass"}}');
    expectEq('remote outbox removed after the verdict is saved', existsSync(remote), false);
    return diffs.length ? simWorldFailure(diffs.join('\n')) : { ok: true };
  },
}];
