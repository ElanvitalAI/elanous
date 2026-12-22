import assert from 'node:assert/strict';
import { runFleetBatch, loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { captainFleetOpen, memberAutopsy } from '../../../kit/elan-organ/live-wiring.js';
import { driveLiveOrgan, type CaptainPlacement } from '../../../kit/elan-organ/live.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { fileLeaseStore, foldLeases, releaseLease, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-UNION-CAPTAIN-REMOTE-CODE-PLACEMENT-PROOF',
  title: 'Captain CODE units cross the remote fleet door and reclaim a lost host',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/elan-organ-cross-host.facts.yaml'), 'utf8'));
    const hosts: string[] = world.hosts;
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: process.env }).trim();
    const branch = 'OP/sim-union';
    git('init', '-q', '-b', branch);
    git('commit', '-q', '--allow-empty', '-m', 'union base');
    const base = git('rev-parse', 'HEAD');
    const parsed = parseOrganSpec(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
    const units = Array.from({ length: 5 }, (_, i) => ({ id: `code-${i}`, goal: `${['implement', 'test', 'review'][i % 3]} CODE unit ${i}` }));
    const spec = { ...parsed, members: parsed.members.map(m => m.kind === 'task' ? { ...m, max: units.length } : m) };
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'code', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['sh', '-c', `echo '{"stage":"pr-opened","ok":true,"prNumber":42,"detail":"verified"}'`, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'synthetic command' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/salvage',
    };
    for (const fault of [false, true]) {
      let clock = Date.parse(world.startedAt);
      let state: OrganState | null = null;
      let board = emptyBoard();
      let lost = false;
      let fenced = false;
      const branches = new Set<string>();
      const paths = new Set<string>();
      const dispatches: string[] = [];
      const store = fileLeaseStore(join(ctx.universeRoot, `leases-${fault}.jsonl`));
      const start = captainCodeStart(async () => { throw Error('CODE must not launch locally'); }, {
        code: () => true, source: () => ({ branch, base }), localHost: world.captain,
        room: () => ({ slots: Object.fromEntries(hosts.map(h => [h, units.length])), skipped: [] }),
        sleep: async () => { fenced = true; },
        remote: {
          leaseMs: 1, ready: async () => true,
          async run(host, input) {
            const goal = parseGoalsText(JSON.stringify([input]))[0]!;
            dispatches.push(host);
            assert.equal(goal.base, base);
            assert.ok(goal.branch?.startsWith(`${branch}-unit-`));
            assert.ok(!branches.has(goal.branch!));
            branches.add(goal.branch!);
            if (fault && !lost) { lost = true; return { state: 'lost', detail: 'synthetic host loss' }; }
            const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true,
              git(cwd, args) {
                const out = realChildHarnessHost.git(cwd, args);
                if (args[0] === 'worktree' && args[1] === 'add') {
                  const path = args.at(-2)!;
                  assert.ok(!paths.has(path)); paths.add(path);
                  assert.equal(realChildHarnessHost.git(path, ['symbolic-ref', '--short', 'HEAD']).trim(), goal.branch);
                  assert.equal(realChildHarnessHost.git(path, ['rev-parse', 'HEAD']).trim(), base);
                }
                return out;
              },
            }, {
              engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md',
                doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
              graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null, afterDone: null,
            });
            // Wire JSON -> runFleetBatch -> actual capsule spawn, retaining the caller's branch.
            const batch = await runFleetBatch({ goals: [{ ...goal, contract: undefined }], kind: 'child-harness',
              params: { repo }, policy: loadFleetBatchPolicy(), spotHost: () => false,
              host: { hostname: host, totalRamMb: null, freeRamMb: 64 * 1024, cpus: 16, load1: 0 },
              fleet: {
                async spawn(request) {
                  const spawned = await driver.spawn(request, policy, () => {});
                  await driver.cleanup!(spawned.ref, policy);
                  return { ok: true, workerId: spawned.ref, driver: driver.id, selection: null };
                },
                async collect(workerId) {
                  const c = await driver.collect(workerId, policy, 'done');
                  return { workerId, state: 'done', final: true, result: c.result ?? null, cleanup: null, tail: null };
                },
                async stop() { return { ok: true, detail: 'stopped' }; },
              },
            });
            assert.equal(batch.envelopes[0]?.state, 'done');
            return { state: 'finished', envelope: batch.envelopes[0]! };
          },
        },
      });
      const result = await driveLiveOrgan({ spec, units, maxTicks: 20, tickEveryMs: 1 }, {
        start, now: () => new Date(clock), sleep: ms => Bun.sleep(ms), emit: () => {},
        door: {
          open: captainFleetOpen({ policy: loadAssignPolicy()!, store, silenceMin: writerLeaseSilenceMin(), now: () => clock }, spec.id, s => s, world.captain),
          release(_, slot) { const c = goalCell(slot); releaseLease(store, { version: c.version, cell: c.id, seat: spec.id, nowMs: clock }); },
        },
        brainOf: need => elanBrain({ agent: need.template! }, loopVoicePolicy(), liveRouteLookup(), loadBrainFamilies()),
        autopsy: reason => memberAutopsy(ctx.universeRoot, reason),
        async tick(facts, now, deps) {
          const next = await organTick(spec, state, facts, board, now, deps);
          state = next.state; board = next.board; clock += 60_000;
          return next;
        },
      });
      const rows = result.events.filter(e => e.type === 'memory.saved').flatMap(e => e.placements as CaptainPlacement[]);
      assert.ok(rows.length >= units.length, JSON.stringify({ ticks: result.ticks, elans: result.elans, dispatches }));
      assert.equal(new Set(dispatches.slice(0, units.length)).size, 2);
      const leases = [...foldLeases(store.read()).values()];
      assert.ok(leases.every(l => l.endedAt));
      for (const row of rows) {
        assert.equal(leases.find(l => l.cell === goalCell(row.slot).id)?.assignment?.host, row.host);
        assert.ok(branches.has(row.branch!)); assert.equal(row.base, base);
      }
      assert.equal(paths.size, units.length);
      if (fault) {
        assert.ok(fenced);
        assert.ok(result.events.some(e => e.kind === 'autopsy@1' && e.route === 'recover'));
        assert.notEqual(dispatches.at(-1), dispatches[0]);
        assert.equal(dispatches.length, units.length + 1);
      }
      ctx.recorder.event('captain.remote-code', { fault, placements: rows, branches: [...branches] });
    }
    return { ok: true };
  },
}];
