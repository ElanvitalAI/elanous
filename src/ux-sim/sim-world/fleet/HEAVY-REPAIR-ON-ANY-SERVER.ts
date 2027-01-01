import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { nodeExecution } from '../../../kit/fleet-conductor/graph-nodes.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function runHeavyRepair(root: string, seed: number): Promise<string[]> {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state-root'));
  try {
    const problems: string[] = [];
    const make = async (name: string, guarded = false, two = false, behind = false) => {
      const prs: Parameters<typeof world>[1] = { 42: { branch: `fleet/part-${seed}`, file: guarded ? 'src/auth/session.py' : 'src/shared.py', conflict: !guarded } };
      if (two) prs[43] = { branch: 'fleet/part-second', file: 'src/part.py' };
      if (behind) for (const n of [44, 45, 46]) prs[n] = { branch: `fleet/part-${n}`, file: `src/auth/session${n}.py` };
      const w = await world(join(root, name), prs);
      const path = join(w.state, 'loop-agents/fleet-conductor/ledger.json');
      const ledger = JSON.parse(readFileSync(path, 'utf8'));
      for (const g of Object.values(ledger.goals) as { isolationLevel?: string; notLight?: string }[]) { g.isolationLevel = 'L3'; g.notLight = 'too large'; }
      writeFileSync(path, JSON.stringify(ledger));
      // The synthetic repository has no TypeScript project; the fixture's typecheck intentionally fails.
      w.deps().ports.typecheckSlot = () => false;
      w.deps().ports.preemptible = () => true;
      w.deps().ports.githubLogin = () => false;
      w.deps().ports.missionAvailable = () => ({ door: 'none', why: 'no login' });
      // As headquarters runs it: missions can start, a plan of this run exists, and capsules are stopped by policy.
      w.deps().ports.launchMission = () => ({ ok: false, notStarted: true, detail: 'no login' });
      nodeExecution(w.deps());
      return w;
    };
    const w = await make('normal'); const before = w.tip(`fleet/part-${seed}`); const [launch] = w.placed();
    if (!launch || launch.kind !== 'child-harness') problems.push('C1: no child harness started');
    else {
      const body = await w.capsuleBody(launch, `await Bun.write('src/shared.py', 'conflict resolved\\n');`); await w.harvest();
      const branch = `fleet/part-${seed}`, tip = w.tip(branch);
      const parents = git(w.at('origin.git'), ['rev-list', '--parents', '-n', '1', tip]).trim().split(' ');
      const mergeParents = parents.length === 2 ? git(w.at('origin.git'), ['rev-list', '--parents', '-n', '1', parents[1]!]).trim().split(' ') : [];
      if (body.envelope.state !== 'done' || !w.grew(before, branch) || w.show(branch, 'src/shared.py') !== 'conflict resolved\n' || mergeParents.length !== 3 || mergeParents[1] !== before) problems.push(`C1: body or HQ ship failed: ${JSON.stringify(body.envelope)}`);
    }
    const guard = await make('guard', true);
    if (guard.placed().length) problems.push('C2: guarded repair was placed');
    const moved = await make('moved'); const [x] = moved.placed();
    if (!x) problems.push('E1: no child harness started');
    else {
      await moved.capsuleBody(x, `await Bun.write('src/shared.py', 'conflict resolved\\n');`);
      moved.push(`fleet/part-${seed}`, 'src/part.py', 'someone else\n');
      const other = moved.tip(`fleet/part-${seed}`); await moved.harvest();
      const queued = moved.row().status === 'verified', refused = moved.log().includes('repair-head-moved');
      if (moved.tip(`fleet/part-${seed}`) !== other || !queued || !refused) problems.push(`E1: moved head not kept, refused or queued: ${moved.row().status}`);
    }
    // At most `heavy_repair_max` at once: the second waits for the first, and its reason says so.
    const full = await make('full', false, true); (full.policy.yield as { heavyRepairMax: number }).heavyRepairMax = 1;
    const one = full.placed().length, none = full.placed().length, said = full.log().includes('1 heavy repairs at work of 1');
    (full.policy.yield as { heavyRepairMax: number }).heavyRepairMax = 2; const next = full.placed().length;
    if (one !== 1 || none !== 0 || !said || next !== 1) problems.push(`E2: at most one at once: ${JSON.stringify([one, none, said, next])}`);
    // Three guarded repairs stand in front and one round reads two: each is read once at its head, and the one behind them gets its turn.
    const line = await make('line', false, false, true); (line.policy.yield as { heavyRepairMax: number }).heavyRepairMax = 1;
    (line.policy.mix as { oldestRepairShare?: number }).oldestRepairShare = 0;   // the newest first, so the guarded ones stand in front
    const path = join(line.state, 'loop-agents/fleet-conductor/ledger.json'), ledger = JSON.parse(readFileSync(path, 'utf8'));
    for (const [id, g] of Object.entries(ledger.goals) as [string, { at: string }][]) if (id.endsWith('-42')) g.at = new Date(Date.parse(g.at) - 86_400_000).toISOString();
    writeFileSync(path, JSON.stringify(ledger));
    const started = [line.placed(), line.placed(), line.placed(), line.placed()].flat();
    const reads = (n: number) => line.log().split('\n').filter(row => row.includes('"repair-stays-heavy"') && row.includes(`-${n}"`)).length;
    const once = [44, 45, 46].map(reads);
    if (started.length !== 1 || !JSON.stringify(started[0]).includes('-42') || once.some(n => n > 1) || !once.some(n => n === 1)) problems.push(`E3: the repair behind the guarded ones: ${JSON.stringify([started.length, once])}`);
    return problems;
  } finally { setTestStateRoot(previous ?? null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAVY-REPAIR-ON-ANY-SERVER', title: 'A child harness repairs without a login and HQ ships the pinned commit',
  async run(ctx) { const failures = await runHeavyRepair(ctx.universeRoot, ctx.seed); return failures.length ? simWorldFailure('heavy repair failed', failures.join('; ')) : { ok: true as const }; },
}];
