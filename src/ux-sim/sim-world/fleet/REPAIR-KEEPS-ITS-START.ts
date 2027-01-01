// REPAIR-KEEPS-ITS-START — the starter of a repair ends before its answer is in the ledger, while the body it started goes on. The finished repair
// is still pushed: HQ keeps the merge it had sent. Real: the place, the start, the look at cut-off starts, the harvest and HQ's push between four git
// repositories. Synthetic: the model's reply, the list of pull requests and the ssh hop. (12-28 and 12-29: 46 finished repairs were refused as
// «Unverified gateway repair target», each three times.)
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askCutOffLaunches, nodePlace, runLaunchJob, type ConductorDeps, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { noteSentStart, ownLaunch, removeLaunchFiles, sentStart } from '../../../kit/fleet-conductor/launch-owner.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'REPAIR-KEEPS-ITS-START', GONE = 999_999, SOLVED = "printf 'change of 7\\nmain went another way\\n' > src/shared.py";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A repair whose starter ended early is still pushed, from the merge HQ had sent, and nothing else is',
  async run(ctx) {
    const previous = getTestStateRoot(), at = (name: string) => join(ctx.universeRoot, name); setTestStateRoot(at('test-state'));
    const starts = async (name: string, spoil?: (file: string) => void) => {
      const w = await world(at(name), { 7: { branch: 'fleet/seven', file: 'src/shared.py', main: 'main went another way\n' } }), was = w.tip('fleet/seven');
      const d: ConductorDeps = { ...w.deps(), deferLaunch: true }, job = (nodePlace(d).queuedLaunches as LaunchJob[] | undefined)?.[0];
      assert.ok(job?.seedRepair, w.log().slice(-1500));
      const { prepare: _checked, ...ready } = job;
      ownLaunch(d, job.batchId, GONE);   // the starter that is about to end
      const { result } = await runLaunchJob(w.deps(), ready);
      assert.equal(result.ok, true, result.detail);
      assert.ok(result.seed?.start, 'HQ sent no merge');
      // Its answer is lost here: nobody writes `result` into the ledger.
      const file = join(d.dir, 'launching', `${job.batchId}.start`);
      spoil?.(file);
      const end = await w.body(w.launches.at(-1), SOLVED);
      assert.equal(end.state, 'done', end.summary);
      const book = join(d.dir, 'ledger.json'), l = JSON.parse(readFileSync(book, 'utf8'));
      l.batches[job.batchId].launching.pid = GONE; writeFileSync(book, JSON.stringify(l));   // the round that reserved it has ended too
      await w.settle(askCutOffLaunches(w.deps()));
      return { w, was, start: result.seed!.start!, batch: w.batches().find(b => b.id === job.batchId)!, left: existsSync(file) };
    };
    try {
      const a = await starts('whole');
      ctx.recorder.event('repair-pushed', { was: a.was, tip: a.w.tip('fleet/seven') });
      assert.deepEqual([a.batch.gatewayRepair?.start, a.left, a.w.show('fleet/seven', 'src/shared.py'), a.w.grew(a.was, 'fleet/seven')],
        [a.start, false, 'change of 7\nmain went another way\n', true], a.w.log().slice(-1500));

      // What was written for another head, or cannot be read, counts for nothing: the push is refused as before.
      for (const [name, spoil] of [
        ['other-head', (f: string) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), head: '0'.repeat(40) }))],
        ['unreadable', (f: string) => writeFileSync(f, '{')],
      ] as const) {
        const b = await starts(name, spoil);
        assert.deepEqual([b.batch.gatewayRepair?.start, b.w.tip('fleet/seven') === b.was, /Unverified gateway repair target/u.test(b.w.log())], [undefined, true, true], `${name}: ${b.w.log().slice(-1500)}`);
      }

      // A start that is taken away takes its note with it.
      const d = { dir: at('files') }, head = 'a'.repeat(40), start = 'b'.repeat(40);
      noteSentStart(d, 'x', { head, start }); const read = sentStart(d, 'x', head); removeLaunchFiles(d, 'x');
      assert.deepEqual([read, sentStart(d, 'x', head)], [start, null]);
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
