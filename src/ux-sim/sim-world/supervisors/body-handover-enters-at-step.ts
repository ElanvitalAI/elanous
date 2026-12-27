// Partial evidence: HQ must not carry a note onto a different checkpoint, or retain a rejected note.
// The body-graph entry and fresh-check behavior still require separate evidence.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkpointPass, emptyCheckpointState, liveFetchCheckpoints, liveSeedResume, resumeGoalText } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { prepareHandover } from '../../../worker/body-wrap.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-HANDOVER-ENTERS-AT-STEP',
  title: 'Checkpoint notes stay with the commit that supplied them',
  async run(ctx) {
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(joinRoot())).hq;
    const state = emptyCheckpointState();
    const ledger = { batches: { b: { host: 'spot-a', state: 'placed', ship: true, goals: ['G1'] } }, goals: { G1: { status: 'placed', host: 'spot-a' } } };
    let refs: { goal: string; head: string; base: null; reason: null; note?: { v: 1; goal: string; plan: string } }[] = [];
    const pull = (minute: number) => checkpointPass({ ledger, state, policy, now: new Date(Date.UTC(2026, 11, 24, 0, minute)), ports: { goingAway: () => true, fetchCheckpoints: () => ({ ok: true, refs }) } });
    refs = [{ goal: 'G1', head: '1'.repeat(40), base: null, reason: null, note: { v: 1, goal: 'G1', plan: 'old plan' } }];
    pull(0);
    if (!resumeGoalText(policy, state.goals.G1!, 'Task').includes('> plan: old plan')) return simWorldFailure('matching note was lost');
    refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null }]; pull(1);
    if (resumeGoalText(policy, state.goals.G1!, 'Task').includes('old plan')) return simWorldFailure('note leaked to another commit');
    refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null, note: { v: 1, goal: 'G1', plan: 'new plan' } }]; pull(2);
    refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null }]; pull(3);
    if (resumeGoalText(policy, state.goals.G1!, 'Task').includes('new plan')) return simWorldFailure('missing note retained');
    // Real git transfer from an earlier host through HQ to the next checkout.
    const source = join(ctx.universeRoot, 'source'), target = join(ctx.universeRoot, 'target'), store = join(ctx.universeRoot, 'store');
    mkdirSync(source, { recursive: true }); mkdirSync(target, { recursive: true });
    const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(source, ['init', '-q', '-b', 'main']); git(source, ['commit', '-q', '--allow-empty', '-m', 'base']);
    git(target, ['init', '-q', '-b', 'main']); git(target, ['config', 'receive.denyCurrentBranch', 'ignore']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const checkpointPolicy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(joinRoot()));
    const ref = `${checkpointPolicy.capsule.refPrefix}G1`;
    git(source, ['update-ref', ref, head]);
    const writeNote = (parent: string, text: string) => { const n = git(source, ['commit-tree', `${head}^{tree}`, '-p', parent, '-m', text]).trim(); git(source, ['update-ref', `${ref}.note`, n]); };
    writeNote(head, JSON.stringify({ v: 1, goal: 'G1', plan: 'verify the part' }));
    const pulled = liveFetchCheckpoints('spot-a', { policy: checkpointPolicy, storeAbs: store, objectsFromAbs: source, remoteRepo: 'unused', url: () => source });
    if (!pulled.ok || !pulled.refs[0]?.note) return simWorldFailure('valid note was not fetched');
    const seeded = liveSeedResume('next', { goal: 'G1', host: 'spot-a', head, ref, base: null, reason: null, at: new Date(0).toISOString(), note: pulled.refs[0].note }, { policy: checkpointPolicy, storeAbs: store, remoteRepo: 'unused', url: () => target });
    if (!seeded.ok) return simWorldFailure('saved commit was not seeded');
    git(target, ['checkout', '-q', '--detach', head]);
    const read = () => prepareHandover(args => git(target, args), 'G1', checkpointPolicy.hq.resumeRefPrefix);
    if (read().note?.plan !== 'verify the part') return simWorldFailure('matching note did not reach prepare');
    const noteRef = `${seeded.ref}.note`;
    git(target, ['update-ref', '-d', noteRef]);
    if (read().reason !== 'absent') return simWorldFailure('absent note did not fall back');
    const wrong = git(target, ['commit-tree', `${head}^{tree}`, '-m', JSON.stringify({ v: 1, goal: 'G1', plan: 'wrong' })]).trim();
    git(target, ['update-ref', noteRef, wrong]);
    if (read().reason !== 'commit mismatch') return simWorldFailure('wrong commit note accepted');
    const broken = git(target, ['commit-tree', `${head}^{tree}`, '-p', head, '-m', 'not json']).trim();
    git(target, ['update-ref', noteRef, broken]);
    if (read().reason !== 'broken or goal mismatch') return simWorldFailure('broken note accepted');
    ctx.recorder.event('checkpoint-note-binding', { checked: true });
    return { ok: true };
  },
}];

function joinRoot(): string { return new URL('../../../..', import.meta.url).pathname; }
