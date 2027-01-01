// SHIPPED-REPAIR-KEEPS-MAIN: a repair whose pull request already ends in a merge, and whose body takes in a newer main, hands over its own files only.
// 12-30, 18:00 to 24:00 KST: 21 finished repairs were refused, all of this shape. The hand-over put one commit on the start, so main's commits were gone
// from the history and main's files stood in it as the repair's (#58991: 5 files of its own, 6,971 handed over).
// Real: placement, the seed, the subagent driver with its checkout and push check, the hand-over branch and the push of HQ. Synthetic: the model's reply, the ssh hop.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveFetchCheckpoints, resumeFor } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { git, world } from './repair-goals-go-to-subagents.js';

const MOVED = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => `src/moved/${x}.py`);   // more than the push check lets a repair touch outside its pull request

/** `takes` = the body merges the newer main, as a repair of a conflict or of a red that main has mended does. */
export async function runShippedRepair(root: string, seed: number, takes: boolean): Promise<string[]> {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'test-state'));
  try {
    const branch = `fleet/part-${seed}`, problems: string[] = [];
    const w = await world(root, { 42: { branch } }), author = w.at('seed'), save = (say: string) => { git(author, ['add', '-A']); git(author, ['commit', '-qm', say]); };
    // main goes on, the landing line merges it into the pull request, and main goes on again
    git(author, ['fetch', '-q', 'origin']); git(author, ['checkout', '-q', '--detach', 'origin/main']);
    writeFileSync(join(author, 'src/shared.py'), 'main went on\n'); save('main 1'); git(author, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    const first = git(author, ['rev-parse', 'HEAD']).trim();
    git(author, ['checkout', '-q', '--detach', `origin/${branch}`]); git(author, ['merge', '-q', '--no-ff', '-m', 'smart-merge: main into #42', first]); git(author, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    const start = git(author, ['rev-parse', 'HEAD']).trim();
    git(author, ['checkout', '-q', '--detach', first]); mkdirSync(join(author, 'src/moved'), { recursive: true });
    for (const f of MOVED) writeFileSync(join(author, f), 'of main\n');
    save('main 2'); git(author, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    const main = git(author, ['rev-parse', 'HEAD']).trim();
    for (const at of ['hq', 'host']) git(w.at(at), ['fetch', '-q', 'origin']);

    const [placed] = w.placed();
    const made = await w.body(placed, `${takes ? 'git -c user.name=body -c user.email=body@example.invalid merge -q --no-edit origin/main && ' : ''}echo repaired >> src/part.py`);
    await w.harvest();
    const origin = w.at('origin.git'), tip = w.tip(branch), files = git(origin, ['diff', '--name-only', `main...${tip}`]).trim();
    if (tip === start) return [`the finished repair never reached its pull request: ${JSON.stringify(made).slice(0, 700)}`];
    if (files !== 'src/part.py') problems.push(`the pull request changes ${files.split('\n').length} files instead of its one: ${files.replaceAll('\n', ', ')}`);
    if (!w.show(branch, 'src/part.py').endsWith('repaired\n')) problems.push('the repair itself is not in the pull request');
    const [, ...parents] = git(origin, ['rev-list', '--parents', '-n', '1', tip]).trim().split(' ');
    if (parents.join() !== (takes ? [start, main] : [start]).join()) problems.push(`the hand-over stands on ${parents.map(p => p.slice(0, 8)).join()}, not on the start${takes ? ' and the main it took in' : ''}`);
    return problems;
  } finally { setTestStateRoot(previous ?? null); }
}

/** A finished repair that its server's push check refuses: the next body goes on from its files, once, and hears the refusal. */
export async function runRefusedRepair(root: string, seed: number): Promise<string[]> {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'test-state'));
  try {
    const branch = `fleet/part-${seed}`, w = await world(root, { 42: { branch } }), before = w.tip(branch);
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))), store = w.at('store');
    const deps = () => { const x = w.deps(); return { ...x, checkpoint: policy, ports: { ...x.ports,
      fetchCheckpoints: (h: string) => liveFetchCheckpoints(h, { policy, storeAbs: store, objectsFromAbs: w.at('hq'), remoteRepo: '', url: () => w.at('host') }) } }; };
    await w.body(w.placed()[0], `echo repaired >> src/part.py && mkdir -p src/moved && for x in ${MOVED.join(' ')}; do echo too much > $x; done`);
    await w.settle(deps()); await runConductorNode('autopsy', deps());
    const row = w.row(), said = row.summary ?? '', problems: string[] = [];
    const state = JSON.parse(readFileSync(join(w.state, 'loop-agents/fleet-conductor/checkpoints.json'), 'utf8')) as Parameters<typeof resumeFor>[0];
    if (w.tip(branch) !== before) problems.push('the refused repair was pushed');
    if (!said.includes('outside target 6')) problems.push(`the push check did not refuse it: ${said.slice(0, 300)}`);
    const next = resumeFor(state, row, 'worker-2');
    if (!next) return [...problems, `the next body begins again: ${row.status} ${row.why}`];
    if (!git(store, ['show', `${next.head}:src/part.py`]).endsWith('repaired\n')) problems.push('the copy the next body gets does not hold the repair');
    if (!next.reason?.includes(MOVED[0]!)) problems.push(`the next body does not hear what was refused: ${next.reason}`);
    return problems;
  } finally { setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHIPPED-REPAIR-KEEPS-MAIN', title: 'A repair that took in a newer main reaches its pull request with its own files only',
  async run(ctx) {
    const taken = await runShippedRepair(join(ctx.universeRoot, 'taken'), ctx.seed, true), plain = await runShippedRepair(join(ctx.universeRoot, 'plain'), ctx.seed, false), refused = await runRefusedRepair(join(ctx.universeRoot, 'refused'), ctx.seed);
    const failures = [...refused.map(x => `refused: ${x}`), ...taken.map(x => `with a newer main: ${x}`), ...plain.map(x => `without: ${x}`)];
    return failures.length ? simWorldFailure('a finished repair is lost or carries files of main', failures.join('; ')) : { ok: true as const };
  },
}];
