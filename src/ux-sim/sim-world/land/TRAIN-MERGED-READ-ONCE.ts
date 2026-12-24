// TRAIN-MERGED-READ-ONCE. S: every new build of the landing train looks at the receipts of the last hours again. C: it asked GitHub about each landed PR
// again. Q: is a landed PR asked once? A: the shipped intake over the shipped facts, on real receipts; only GitHub and the queue file are stand-ins.
// Done-when: After a restart no landed PR is asked again, and what the intake decides is the same.
// Done-when: E1 a closed PR and one that GitHub did not answer are asked again · E2 a broken file is the same as none · E3 a PR that was closed and then lands is taken as landed ·
// Done-when: E4 two processes at the same time: nothing fails, and nothing is taken as landed that is not.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { liveGreenSource, type GreenGitHub, type LivePaths } from '../../../land-graph/train/live.js';
import { mergedPrsFile, readMergedPrs } from '../../../land-graph/train/merged-prs.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

const LANDED = [101, 102, 103], CLOSED = 104, SILENT = 105, head = (n: number): string => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-MERGED-READ-ONCE', title: 'A new build of the landing train does not ask GitHub again about PRs that landed',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state'), seatState = join(ctx.universeRoot, 'seat'), repo = join(ctx.universeRoot, 'repo'), asked: number[] = [];
    for (const d of [stateRoot, seatState, repo]) mkdirSync(d, { recursive: true });
    const paths: LivePaths = { seatState, repo, tools: repo, stateRoot, ledgerFile: join(stateRoot, 'train.jsonl'), landLock: join(stateRoot, 'lock'), predictorFile: join(stateRoot, 'p'), knowhowFile: join(stateRoot, 'k'), greenDir: join(seatState, 'green') };
    const landed = new Set(LANDED);
    const github: GreenGitHub = {
      listPrs: async () => [], prNow: async () => null, heads: () => new Map(), head: () => null,
      view: n => { asked.push(n); return n === SILENT ? { ok: false, stdout: Buffer.from('') } : { ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: head(n) }, state: 'closed', draft: false, merged_at: landed.has(n) ? '2026-12-24T00:00:00Z' : null })) }; },
    };
    // a new process: a new source and a new intake, as `land train serve` makes them
    const start = async (): Promise<{ asked: number[]; queue: string; skipped: string[] }> => {
      const source = liveGreenSource(paths, github, { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, 60_000), file = join(stateRoot, 'lane.queue'), rows: string[] = [];
      writeFileSync(file, '');
      for (const n of [...LANDED, CLOSED, SILENT]) writePregateReceipt(join(source.dir, `${n}-${head(n).slice(0, 12)}-sim`), { pr: n, head: head(n), status: 'LIGHT_PASS_NOT_FULL_GATE' });
      asked.length = 0;
      await createGreenIntake({ ...source, queue: fileQueueStore(file), ledger: r => { rows.push(`${String(r.event)} ${String(r.pr)} ${String(r.why)}`); }, ledgerFile: paths.ledgerFile }, { cap: 3, windowMs: 3_600_000, tickMs: 1000 }).sweep();
      return { asked: [...asked].sort(), queue: readFileSync(file, 'utf8'), skipped: rows.sort() };
    };
    const first = await start(), again = await start();
    assert.deepEqual(first.asked, [...LANDED, CLOSED, SILENT]);
    assert.deepEqual(again, { ...first, asked: [CLOSED, SILENT] });
    assert.equal(first.queue, '');
    writeFileSync(mergedPrsFile(stateRoot), '[[101,{"head"');
    assert.deepEqual(await start(), first);
    writeFileSync(mergedPrsFile(stateRoot), JSON.stringify([[CLOSED, { head: head(CLOSED), state: 'CLOSED', draft: false }], [101, { head: 'short', state: 'MERGED' }]]));
    assert.deepEqual((await start()).asked, first.asked);   // a row that is not «merged» with a full head is no row
    landed.add(CLOSED); await start();
    assert.deepEqual((await start()).asked, [SILENT]);
    landed.delete(CLOSED); writeFileSync(mergedPrsFile(stateRoot), '[]');
    const source = liveGreenSource(paths, github, process.env, 60_000);
    await Promise.all([source.facts([101, CLOSED]), source.facts([102, 103, SILENT])]);
    assert.ok([...readMergedPrs(stateRoot).keys()].every(n => LANDED.includes(n)));
    ctx.recorder.event('train.merged-read', { first: first.asked.length, again: again.asked.length });
    return { ok: true };
  },
}];
