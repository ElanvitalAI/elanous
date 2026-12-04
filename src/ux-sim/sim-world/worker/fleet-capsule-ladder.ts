// SIM-WORLD worker · W-FLEET-CAPSULE-LADDER (CAPSULE-LADDER-RAM-PER-RESULT · WORKER-UNIFY §18 · 12-02 21:0x).
// One fleet · one registry file · a real git repo with a bare origin (test universe tmp dir):
//   ① the selector offers candidates by the job's nature; the ladder + measured cost table pick:
//      a lookup → subagent (rss 0) · a code change + test → child-harness (first on the ladder above hand-less candidates)
//   ② subagent: steer reaches it before it ends · collect = final with its text · send refused (no mailbox)
//   ③ child harness A runs one real process in its own worktree, commits → result ok with its reply line → cleanup
//      salvages the commit no remote has (1 patch) and removes the worktree
//   ④ child harness B is stopped mid-run with an uncommitted file → the process group ends → cleanup saves
//      uncommitted.diff and removes the worktree · steer refused (one process, one goal)
//   ⑤ KPI: 3 capsules ended · worktrees left 0 · `git worktree list` = the main checkout only
// Expectations are literals — never read back from the policy file.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetSpawnRequest, type WorkerFleetPolicy } from '../../../worker/fleet.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { createSubagentFleetDriver, type SubagentPort } from '../../../worker/fleet-subagent.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });
const settle = () => new Promise<void>((r) => setTimeout(r, 20));
async function waitFor(check: () => boolean, rounds = 400): Promise<boolean> {
  for (let i = 0; i < rounds; i += 1) { if (check()) return true; await settle(); }
  return check();
}
const GIT_ID = ['-c', 'user.email=sim@fleet.test', '-c', 'user.name=fleet-sim'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...GIT_ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A fake in-process agent: answers after `release`, with every steered line it got. */
function fakeSubagents() {
  const runs = new Map<string, { goal: string; steered: string[]; resolve: (r: { ok: boolean; text: string }) => void; ended: boolean }>();
  let n = 0;
  const port: SubagentPort = {
    spawn({ goal }) {
      n += 1;
      const id = `agent-${n}`;
      let resolve!: (r: { ok: boolean; text: string }) => void;
      const done = new Promise<{ ok: boolean; text: string }>((r) => { resolve = r; });
      runs.set(id, { goal, steered: [], resolve, ended: false });
      return { id, done };
    },
    steer(id, text) { const r = runs.get(id); if (!r || r.ended) throw new Error(`no live agent ${id}`); r.steered.push(text); return 'steer'; },
    abort(id) { const r = runs.get(id); if (!r || r.ended) return false; r.ended = true; r.resolve({ ok: false, text: 'aborted' }); return true; },
  };
  const release = (id: string) => { const r = runs.get(id)!; r.ended = true; r.resolve({ ok: true, text: `looked up: ${r.goal}\nnotes: ${r.steered.join(' | ')}` }); };
  return { port, release };
}

function simPolicy(): WorkerFleetPolicy {
  const p = loadWorkerFleetPolicy();
  const ch = p.drivers['child-harness']!;
  return { ...p, drivers: { ...p.drivers, 'child-harness': { ...ch, runtimes: {
    'sim-commit': ['sh', '-c', `echo "{goal}" > change.txt && git add change.txt && git ${GIT_ID.join(' ')} commit -qm "{goal}" && echo '{"reply":"committed {goal} https://github.com/example/repo/pull/1"}'`],
    'sim-hold': ['sh', '-c', 'echo wip > wip.txt && sleep 30'],
  } } } };
}

async function runLadder(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `fleet-ladder-s${ctx.seed}-`));
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(Date.parse('2026-12-02T13:00:00.000Z') + ctx.seed * 60_000));
  try {
    // repo with a bare origin: the base is on a remote, so only a capsule's own commits are «not on any remote»
    const origin = join(dir, 'origin.git');
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', '--bare', origin]);
    execFileSync('git', ['init', '-q', repo]);
    writeFileSync(join(repo, 'README'), `seed ${ctx.seed}\n`);
    git(repo, 'add', 'README');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    git(repo, 'fetch', '-q', 'origin');

    const subs = fakeSubagents();
    const select = (req: FleetSpawnRequest) => (req.cellId?.startsWith('LOOKUP')
      ? { candidates: ['ta', 'child-harness', 'hand', 'subagent'], reason: 'short lookup' }
      : { candidates: ['ta', 'child-harness'], reason: 'code change + test' });
    const fleet = createWorkerFleet({ store, policy: simPolicy(), select,
      drivers: [createSubagentFleetDriver(subs.port), createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true })] });

    // ① ladder picks
    const sub = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: `LOOKUP-${ctx.seed}`, goal: 'which file owns the stop door' });
    const chA = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: `CODE-A${ctx.seed}`, goal: `fix ${ctx.seed}`, params: { repo, runtime: 'sim-commit' } });
    const chB = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: `CODE-B${ctx.seed}`, goal: 'long one', params: { repo, runtime: 'sim-hold' } });
    if (!sub.ok || sub.driver !== 'subagent' || sub.selection?.reason !== 'short lookup · ladder pick subagent of [subagent · hand · child-harness · ta] (rss 0MB)') return fail('pick-sub', JSON.stringify(sub));
    if (!chA.ok || chA.driver !== 'child-harness' || chA.selection?.reason !== 'code change + test · ladder pick child-harness of [child-harness · ta] (rss unmeasured)') return fail('pick-ch', JSON.stringify(chA));
    if (!chB.ok) return fail('spawn-b', JSON.stringify(chB));

    // ② subagent
    const steer = await fleet.steer(sub.workerId, 'only src/worker');
    const send = await fleet.send(sub.workerId, { id: 'm1', from: 'OP', to: sub.workerId, kind: 'request', priority: 'normal', body: 'x' });
    if (!steer.ok) return fail('sub-steer', JSON.stringify(steer));
    if (send.ok || !send.refused.includes('a subagent has no mailbox')) return fail('sub-send', JSON.stringify(send));
    subs.release(sub.workerId.slice('sub:'.length));
    await settle();
    const subOut = await fleet.collect(sub.workerId);
    if ('refused' in subOut || !subOut.final || subOut.result?.ok !== true || subOut.result.summary !== 'notes: only src/worker') return fail('sub-collect', JSON.stringify(subOut));

    // ③ child harness A ends by itself; its cleanup ran without anyone collecting first
    const aEnded = await waitFor(() => { const o = fleet.observe(chA.workerId); return 'state' in o && o.state === 'done'; });
    if (!aEnded) return fail('a-end', JSON.stringify(fleet.observe(chA.workerId)));
    const aOut = await fleet.collect(chA.workerId);
    if ('refused' in aOut || aOut.result?.summary !== `committed fix ${ctx.seed} https://github.com/example/repo/pull/1` || !aOut.cleanup) return fail('a-collect', JSON.stringify(aOut));
    const aSalvage = aOut.cleanup.salvaged.map((p) => p.split('/').at(-1));
    if (JSON.stringify(aSalvage) !== JSON.stringify([`0001-fix-${ctx.seed}.patch`])) return fail('a-salvage', JSON.stringify(aOut.cleanup));
    if (aOut.cleanup.left.length !== 0 || aOut.cleanup.removed.length !== 1 || existsSync(aOut.cleanup.removed[0]!)) return fail('a-removed', JSON.stringify(aOut.cleanup));
    if (!readFileSync(aOut.cleanup.salvaged[0]!, 'utf8').includes(`+fix ${ctx.seed}`)) return fail('a-patch', 'patch body');

    // ④ child harness B: steer refused · stopped mid-run → uncommitted.diff salvaged, worktree removed
    const bSteer = await fleet.steer(chB.workerId, 'faster');
    if (bSteer.ok || !bSteer.refused.includes('a child harness is one process with one goal')) return fail('b-steer', JSON.stringify(bSteer));
    const bWorktree = join(repo, '.worktrees/capsule', chB.workerId.slice('capsule:'.length));
    if (!(await waitFor(() => existsSync(join(bWorktree, 'wip.txt'))))) return fail('b-wip', 'wip.txt never written');
    const bStop = await fleet.stop(chB.workerId, 'cell moved');
    if (!bStop.ok || !bStop.detail.endsWith('cleanup: salvaged 1 · removed 1') || existsSync(bWorktree)) return fail('b-stop', JSON.stringify(bStop));
    const bDiff = join(repo, '.worktrees/capsule-salvage', chB.workerId.slice('capsule:'.length), 'uncommitted.diff');
    if (!existsSync(bDiff) || !readFileSync(bDiff, 'utf8').includes('+wip')) return fail('b-diff', 'uncommitted.diff');

    // ⑤ KPI · rows · no worktree left
    const kpi = fleet.kpi({ landings: 1 });
    if (kpi.capsulesEnded !== 3 || kpi.worktreesLeft !== 0) return fail('kpi', JSON.stringify(kpi));
    const worktrees = git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
    if (worktrees !== 1) return fail('worktrees', `git worktree list = ${worktrees}`);
    if (readdirSync(join(repo, '.worktrees/capsule')).length !== 0) return fail('capsule-dir', readdirSync(join(repo, '.worktrees/capsule')).join(','));
    const rows = store.listWorkers().map((w) => `${w.id.split(':')[0]}:${w.kind}:${w.actualState}`).sort();
    const want = ['capsule:pane-agent:done', 'capsule:pane-agent:failed', 'sub:inline-agent:done'];
    if (JSON.stringify(rows) !== JSON.stringify(want)) return fail('rows', JSON.stringify(rows));

    // Exercise the actual batch boundary with three deterministic capsule measurements and both cleanup outcomes.
    const batch = async (leak: boolean) => {
      let next = 0;
      const fake: RunFleetBatchInput['fleet'] = {
        async spawn() { return { ok: true, workerId: `fake:${++next}`, driver: 'child-harness', selection: null }; },
        async collect(workerId) {
          const left = leak && workerId === 'fake:2' ? [{ path: '/fake/2', reason: 'busy' }] : [];
          return { workerId, state: 'done', final: true, result: { ok: true, outputPr: `example/repo#${workerId.split(':')[1]}`, summary: `https://github.com/example/repo/pull/${workerId.split(':')[1]} reference https://github.com/example/repo/pull/999` }, tail: null,
            cleanup: { salvaged: [], removed: left.length ? [] : [workerId], left },
            measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'fake' } };
        },
        async stop() { return { ok: true, detail: 'stopped' }; },
      };
      return runFleetBatch({ goals: [{ goal: 'one' }, { goal: 'two' }, { goal: 'three' }], kind: 'child-harness', fleet: fake,
        host: { hostname: 'sim', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 }, policy: loadFleetBatchPolicy() });
    };
    const clean = await batch(false);
    const leaked = await batch(true);
    if (clean.envelopes.length !== 3 || clean.envelopes.some((e) => e.measurement?.rss_mb !== 1024 || e.measurement.minutes !== 60)
      || !clean.summary.includes('GB·h/PR 1.0000 · idle RSS unmeasured · worktrees left 0')
      || !leaked.summary.includes('worktrees left 1 · RED')) return fail('batch-kpi', `${clean.summary} / ${leaked.summary}`);
    ctx.recorder.event('fleet-capsule-ladder:run', { seed: ctx.seed, engine: ctx.engine, ended: kpi.capsulesEnded, left: kpi.worktreesLeft, unmeasured: kpi.unmeasured, clean: clean.summary, leaked: leaked.summary });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'W-FLEET-CAPSULE-LADDER',
    title: 'capsule ladder: the selector offers candidates, the ladder + cost table pick subagent for a lookup and child-harness for a code change · subagent steered then collected · child harness A commits in its own worktree → 1 patch salvaged, worktree removed · B stopped mid-run → uncommitted.diff salvaged, removed · KPI 3 ended, 0 worktrees left',
    run: runLadder,
  },
];
