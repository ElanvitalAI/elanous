// GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF — SPOT-DIRECT-BATCH-NO-HARVEST (0.4.21).
// S: 12-20 canary 5 — spot 57b207d0 implemented a goal with a real brain and committed bd64ffb on a local self-impl branch, but a
//    spot has no gh, so the draft PR failed · the direct `eln fleet batch` path has no conductor harvest (SPOT-SHIP-VIA-HQ), so the
//    commit stranded on a host that is taken back.
// Q: through the real batch runner, is a code goal whose capsule would run on a spot (by the `billing:spot` tag or the resource fact
//    `preemptible`) refused BEFORE launch — locally (no spawn) and on the leased remote path (the spot is skipped before its probe,
//    the next permanent host runs it, and a spot-only census is refused) — while a permanent host and a plain (non-code) body on a
//    spot still run?
// REAL path: runFleetBatch (planFleetBatch · runOne · runRemote) · isSpotHost · spotNoHarvestLine · loadFleetBatchPolicy.
// Fakes: the fleet (spawn records the host and stops there), the remote dispatch, the host facts · seeds 1..2: the spot by tag /
//   by the `preemptible` fact.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchBodyKinds, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KINDS: BatchBodyKinds = { completions: ['report'], codeCompletions: [], deliverableCompletion: { memo: 'report' }, deliverables: { memo: true } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF',
  title: 'Direct code batches refuse spot workers identified by billing tags or preemptible facts before launch',
  async run(ctx) {
    for (const seed of [1, 2]) {
      const spot = 'sim-worker-' + seed;
      const facts = seed === 1 ? [{ host: spot, tags: ['billing:spot'] }] : [{ host: spot, preemptible: true }];
      const spotHost = (h: string) => isSpotHost(h, facts);
      const spawned: string[] = [];
      const fleetOn = (host: string): RunFleetBatchInput['fleet'] => ({
        async spawn(req) { spawned.push(`${host}:${req.goal}`); return { ok: false, refused: 'fake: spawn reached', selection: null }; },
        async collect() { throw new Error('never collected'); },
        async stop() { return { ok: true as const, detail: 'nothing live' }; },
      });
      const local = (hostname: string, goals: RunFleetBatchInput['goals']) => runFleetBatch({
        goals, kind: 'child-harness', host: { hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
        hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: loadFleetBatchPolicy(), fleet: fleetOn(hostname), bodyKinds: KINDS, spotHost,
      });

      // ① the 12-20 shape: a code goal on the spot itself → refused before launch, nothing spawned
      let out = await local(spot, [{ id: 'impl', goal: 'Implement the cell' }]);
      if (out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || spawned.length)
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'a code goal on a spot is refused before any spawn');
      // ② a plain (non-code) body on the spot needs no PR → it still launches
      out = await local(spot, [{ id: 'memo', goal: 'Write the memo', deliverable: 'memo' }]);
      if (spawned.join() !== `${spot}:Write the memo`) return simWorldFailure(JSON.stringify({ seed, spawned, env: out.envelopes[0] }), 'a plain body on a spot still launches');
      // ③ a permanent host runs the code goal as before
      spawned.length = 0;
      await local('worker-b', [{ id: 'impl', goal: 'Implement the cell' }]);
      if (spawned.join() !== 'worker-b:Implement the cell') return simWorldFailure(JSON.stringify({ seed, spawned }), 'a permanent host still launches');

      // ④ the leased remote path: the spot (most idle) is skipped before its probe · the permanent host runs it
      const calls: string[] = [];
      const remote = (byHost: RunFleetBatchInput['byHost']) => runFleetBatch({
        goals: [{ id: 'impl', goal: 'Implement the cell' }], kind: 'child-harness', host: { hostname: 'hq-box', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 },
        hqHost: 'hq-box', hqIdentity: 'hq', byHost, policy: loadFleetBatchPolicy(), fleet: fleetOn('hq-box'), bodyKinds: KINDS, spotHost,
        sleep: async () => { throw new Error('no lease wait'); },
        remote: {
          leaseMs: 1,
          async ready(host) { calls.push(`probe:${host}`); return true; },
          async run(host, goal) {
            calls.push(`run:${host}`);
            return { state: 'finished', envelope: { id: 'impl', goal: goal.goal, lane: 'lane:impl', workerId: 'child-1', state: 'done', summary: 'completed', left: [] } };
          },
        },
      });
      out = await remote({ 'hq-box': { idle: 9, working: 0 }, [spot]: { idle: 8, working: 0 }, 'worker-b': { idle: 1, working: 0 } });
      if (calls.join() !== 'probe:worker-b,run:worker-b' || out.envelopes[0]?.state !== 'done' || !out.envelopes[0]!.summary.includes(`SPOT-DIRECT-BATCH-NO-HARVEST: ${spot}`))
        return simWorldFailure(JSON.stringify({ seed, calls, env: out.envelopes[0] }), 'the remote path skips the spot before its probe and runs on the permanent host');
      // ⑤ a census of spots only → refused, never launched
      calls.length = 0;
      out = await remote({ 'hq-box': { idle: 9, working: 0 }, [spot]: { idle: 8, working: 0 } });
      if (calls.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST'))
        return simWorldFailure(JSON.stringify({ seed, calls, env: out.envelopes[0] }), 'a spot-only census is refused before launch');

      // ⑥ U1: with HQ harvest enabled (shipSpots), a spot capsule commit is fetched by HQ over SSH, plain-pushed, and opened as a draft PR
      const uRoot = join(ctx.universeRoot, `u1-${seed}`);
      const origin = join(uRoot, 'origin.git');
      const hqRepo = join(uRoot, 'hq');
      const spotHome = join(uRoot, 'spot-home');
      const spotCheckout = join(spotHome, 'fleet-repo');
      const ssh = join(uRoot, 'ssh');
      mkdirSync(origin, { recursive: true }); mkdirSync(spotHome, { recursive: true });
      const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim();
      git(origin, 'init', '-q', '--bare', '-b', 'main');
      git(uRoot, 'clone', '-q', origin, spotCheckout);
      git(spotCheckout, 'commit', '-q', '--allow-empty', '-m', 'base');
      git(spotCheckout, 'push', '-q', 'origin', 'main');
      git(uRoot, 'clone', '-q', origin, hqRepo);
      const branch = `${loadShipToHqPolicy(workerFleetPolicyPath()).branchPrefix}spot-work-${seed}`;
      git(spotCheckout, 'checkout', '-q', '-b', branch);
      writeFileSync(join(spotCheckout, 'spot-work.ts'), `export const spotWork = ${seed};\n`);
      git(spotCheckout, 'add', '-A');
      git(spotCheckout, 'commit', '-q', '-m', 'spot work');
      const commitHead = git(spotCheckout, 'rev-parse', 'HEAD');
      git(spotCheckout, 'checkout', '-q', 'main');
      writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd ${spotHome} && eval "$1"\n`);
      chmodSync(ssh, 0o755);
      const shipped = loadFleetConductorPolicy();
      const conductorPolicy = { ...shipped, placement: { ...shipped.placement, remoteRepo: '~/fleet-repo' }, ship: { ...shipped.ship, gitSsh: ssh } };
      const ghCalls: string[][] = [];
      const gh = ((args: string[]) => {
        ghCalls.push(args);
        if (args[1] === 'list') return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
        return { ok: true, stdout: Buffer.from('https://github.com/acme/repo/pull/901\n'), stderr: Buffer.from('') };
      }) as NonNullable<Parameters<typeof liveBatchRemote>[2]>['gh'];
      const shipRemote = liveBatchRemote(origin, 1, {
        policy: conductorPolicy, gh,
        // The worker is synthetic: its brain availability is a fixed scene fact, not this server's logins.
        namedPin: () => null,
        pin: () => ({ account: null, why: 'scene brain', env: { ELANOUS_LLM_PROVIDER: 'fake', ELANOUS_LLM_MODEL: 'fake' } }),
        exec: (argv) => {
          const command = argv.at(-1)!;
          if (command.includes('eln fleet batch --goals-file')) {
            return spawn(process.execPath, ['-e', `let s='';process.stdin.on('data',c=>{s+=c;if(!s.includes('\\n'))return;const [g]=JSON.parse(s.split('\\n')[0]);console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'remote',workerId:'child-1',state:'done',summary:'CAPSULE_SHIP '+g.id+' branch=${branch} head=${commitHead}',left:[]}]}));process.exit(0);});`], { cwd: uRoot, env: gitEnv });
          }
          return spawn('sh', ['-c', command.replace(/^bash -lc /, 'sh -c ')], { cwd: uRoot, env: { ...gitEnv, HOME: spotHome } });
        },
      }, { shipSpots: true, repo: hqRepo, bodyKinds: KINDS, facts: { hosts: [{ host: spot, preemptible: true, health: 'healthy', source: 'ledger', cpus: 4, totalRamMb: 8192, freeRamMb: 6000, load1: 0, hq: false }] } as never });
      out = await runFleetBatch({
        goals: [{ id: 'impl', goal: 'Implement the cell' }], kind: 'child-harness', host: { hostname: 'hq-box', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 },
        hqHost: 'hq-box', hqIdentity: 'hq', byHost: { 'hq-box': { idle: 9, working: 0 }, [spot]: { idle: 8, working: 0 } }, policy: loadFleetBatchPolicy(),
        fleet: fleetOn('hq-box'), bodyKinds: KINDS, spotHost, remote: shipRemote,
      });
      const prCreate = ghCalls.find(a => a[0] === 'pr' && a[1] === 'create');
      if (out.envelopes[0]?.state !== 'done' || !out.envelopes[0]!.summary.includes('pr=901') || !out.envelopes[0]!.summary.includes('via HQ')
        || !prCreate?.includes('--draft'))
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], prCreate, ghCalls }), 'HQ harvests spot commit via SSH, plain-pushes, and opens draft PR');
      const pushedHead = git(origin, 'rev-parse', `refs/heads/${branch}`);
      if (pushedHead !== commitHead)
        return simWorldFailure(JSON.stringify({ seed, pushedHead, commitHead }), 'HQ plain-pushed the spot commit to origin');
      ctx.recorder.event(`spot-direct-batch-seed-${seed}`, { spot, refused: true, harvestedPr: 901 });
    }
    return { ok: true };
  },
}];
