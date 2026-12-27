import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { conductorDir } from '../../../kit/failure-inbox/close-evidence.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOSE-RETRY-READS-THE-PRODUCT-REPOSITORY', title: 'Waiting closes ask the conductor repository and retry unknown git answers',
  async run({ universeRoot: root, seed }) {
    const repo = join(root, 'seats/OP'), empty = join(root, 'empty'), seat = join(root, 'seat-state');
    mkdirSync(repo, { recursive: true }); mkdirSync(empty); mkdirSync(seat);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('config', 'user.email', 'sim@example.test'); git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, 'file'), String(seed)); git('add', 'file'); git('commit', '-qm', 'main');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'off-main'); writeFileSync(join(repo, 'file'), 'off'); git('commit', '-qam', 'off main');
    const off = git('rev-parse', 'HEAD');
    const oldSeat = process.env.ELANOUS_SEAT_STATE, cwd = process.cwd();
    process.env.ELANOUS_SEAT_STATE = seat;
    process.chdir(repo);
    const lock = join(conductorDir(root), 'conductor.lock'); mkdirSync(conductorDir(root), { recursive: true });
    try {
      writeJsonAtomic(lock, { run: 'scene-writer', at: new Date().toISOString() });
      const ids: string[] = [], receipts: string[] = [];
      for (let i = 0; i < 50; i++) {
        const file = `case${i}.test.ts`, ref = `${file} > suite > works`;
        const receipt = join(root, `receipt-${i}.json`);
        writeFileSync(receipt, JSON.stringify({ file, main, host: 'scene', cases: { 'suite > works': 'pass' } }));
        const id = recordFailure(`failure ${i}`, { kind: 'test', ref }, root, Date.now() + i * 61_000);
        ids.push(id); receipts.push(receipt);
        assert.ok((await closeFailure(id, `test green ${receipt}`, root)).pendingClose);
      }
      const gone = recordFailure('gone test', { kind: 'test', ref: 'gone.test.ts > suite > works' }, root, Date.now() + 50 * 61_000);
      assert.ok((await closeFailure(gone, `test-gone ${main}`, root)).pendingClose);
      rmSync(lock);
      // A valid receipt changes to a real off-main commit before its pending request is checked.
      writeFileSync(receipts[0]!, JSON.stringify({ file: 'case0.test.ts', main: off, host: 'scene', cases: { 'suite > works': 'pass' } }));
      process.chdir(empty); renameSync(repo, repo + '-unavailable');
      await sweepFailures(root);
      for (const id of ids.slice(0, 20)) {
        const row = failures(root).find(r => r.id === id)!;
        assert.ok(row.pendingClose); assert.match(row.error ?? '', /Cannot verify/); assert.equal(row.closed, undefined);
      }
      renameSync(repo + '-unavailable', repo);
      await sweepFailures(root);
      let rows = failures(root);
      const history = readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      assert.ok(history.some(row => row.id === ids[0] && /not on origin\/main/.test(row.error ?? '') && !row.pendingClose));
      assert.equal(rows.find(r => r.id === ids[0])?.pendingClose, undefined);
      for (let i = 0; i < 2; i++) await sweepFailures(root);
      rows = failures(root);
      for (const id of [...ids.slice(1), gone]) assert.equal(rows.find(r => r.id === id)?.status, 'closed');
      return { ok: true };
    } finally {
      process.chdir(cwd);
      if (oldSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = oldSeat;
    }
  },
}];
