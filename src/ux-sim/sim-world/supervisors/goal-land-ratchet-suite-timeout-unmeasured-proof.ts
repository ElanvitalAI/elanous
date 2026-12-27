import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { classifyLandExit, stickyRefusal, tickLand, readLedger } from '../../../land-graph/land-graph.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { runShard, ratchetLowerLoadHosts, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-RATCHET-SUITE-TIMEOUT-UNMEASURED-PROOF',
  title: 'A measured ratchet failure survives a suite timeout',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const loadAt = '2026-12-15T12:49:00Z';
    const lighter = ratchetLowerLoadHosts('first', ['first', 'busy', 'light'], [
      { host: 'first', load1: 20, ncpu: 32, loadAt }, { host: 'busy', load1: 25, ncpu: 32, loadAt },
      { host: 'light', load1: 2, ncpu: 32, loadAt },
    ] as never, { minFreeCores: 0, maxLoadPerCpu: 1, maxFactAgeMin: 5 }, Date.parse(loadAt));
    if (lighter.join(',') !== 'light') return { ok: false, diff: `lower-load fallback: expected ${JSON.stringify(['light'])}, observed ${JSON.stringify(lighter)}.` };
    const ledger: Record<string, unknown>[] = [];
    const hosts: string[] = [];
    const check = createTrainCheck({
      check: async () => ({ verdict: 'green', detail: '' }),
      shards: {
        pool: async () => [{ host: 'msb1', spot: false }, { host: 'aws2', spot: false }],
        run: async (_kind, host) => {
          hosts.push(host.host);
          return { verdict: 'red', detail: 'RATCHET_TEST (fail) actual assertion [10ms]\nRATCHET_TEST error: script was terminated by signal SIGTERM (Polite quit request)', signature: 'ratchet:failure' };
        },
      },
      now: () => 0,
      ledger: row => { ledger.push(row); },
    }, { ...policy, check: { ...policy.check, shards: ['ratchet'], hostRedStreak: 0 } });
    const result = await check('candidate', 'base', [], false);
    const timeout = 'RATCHET_TEST error: script was terminated by signal SIGTERM (Polite quit request)\nSTOP preflight rc=1';
    const cls = classifyLandExit(6, timeout);
    const root = resolve(ctx.universeRoot, 'land');
    mkdirSync(root, { recursive: true });
    const org = resolve(root, 'org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: OP\n    veto: JUD\n');
    const pr = { number: 46607, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 'timeout', author: 'AUTHOR', files: ['src/x.ts'] };
    const receipt = { dir: '/r/46607-aaaaaaaaaaaa-host', head: pr.head, host: 'host', focused: ['src/x.test.ts'], rawDir: '/raw' };
    const posts: { to: string; body: string }[] = [];
    const trainEvents: Record<string, unknown>[] = [];
    const shardPaths = { stateRoot: root, ledgerFile: resolve(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const car = { pr: 46607, head: pr.head, files: ['src/ux-sim/bundle/example.test.ts'], changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/example' };
    const trainPolicy = { ...policy, check: { ...policy.check, shards: ['ratchet' as const], hostRedStreak: 0, unmeasuredKeepBundle: 0 } };
    // The child is the outside transport: it calls the actual dispatcher with fake SSH, probe and bundle devices.
    const child = `
      import { dispatchRatchet, loadLandChecksPolicy } from './src/land-graph/land-checks-remote.ts';
      const hosts=JSON.parse(process.argv.at(-1)), calls=[], output=[];
      console.log=(...a)=>output.push(a.join(' ')); console.error=(...a)=>output.push(a.join(' '));
      const rc=dispatchRatchet({pr:'46607',head:'a'.repeat(40),main:'b'.repeat(40),repo:'/fake',worker:'/fake',hosts}, {
        createBundle:()=>'/fake/bundle',removeLocal(){},copy:()=>true,now:()=>0,
        probe:()=>({status:0,stdout:'134217728 134217728 0 0'}),
        ssh:host=>{calls.push(host);return {status:2,stdout:'RATCHET_PREFLIGHT result=unmeasured reason=wall-timeout-900s exitCode=124\\nRATCHET_TEST error: script was terminated by signal SIGTERM (Polite quit request)',stderr:''};},
      },loadLandChecksPolicy());
      process.stdout.write(JSON.stringify({rc,calls,output:output.join('\\n')}));`;
    const previous = { ledger: process.env.RESOURCE_FACTS_LEDGER, policy: process.env.RESOURCE_FACTS_POLICY, state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
    const scratch = mkdtempSync('/tmp/land-ratchet-scene-');
    process.env.RESOURCE_FACTS_LEDGER = resolve(scratch, 'world.jsonl');
    process.env.RESOURCE_FACTS_POLICY = resolve(root, 'no-policy.json');
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    const { recordWorldEvents } = await import('../../../resource-ledger/resource-ledger.js');
    const { resetResourceFactsCache, resourceFacts } = await import('../../../kit/resource-facts/facts.js');
    const at = new Date().toISOString();
    const loads = [['msb1', 20], ['minih', 12], ['minim5', 2]] as const;
    recordWorldEvents(loads.map(([host, load1]) => ({ event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host' as const, host, mode: 'owner' as const, registered: true, owner: 'RES', meta: { roles: ['gate'], paid: host !== 'msb1', paidApproved: host !== 'msb1', preemptible: host !== 'msb1', health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32, load1, readiness: { at, verdict: 'ready', passed: ['base', 'pty_spawn', 'gate_mirror'], failed: [] }, diskFreeMb: 65536, capacity: { memGb: 256 }, memAvailGb: 240 } } })), process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    const calls: string[] = []; let remoteOutput = ''; let remoteRc = -1; let dispatches = 0;
    let train: Awaited<ReturnType<typeof runLandTrain>>;
    try {
      const facts = resourceFacts({ fresh: true }).hosts;
      train = await runLandTrain([car], {
        main: async () => 'b'.repeat(40), build: async (_base, cars) => ({ commit: 'c'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: '' }), land: async () => ({ landed: true, detail: 'landed' }),
        now: Date.now, ledger: e => { trainEvents.push(e); }, history: () => [],
        shards: { pool: async () => loads.map(([host]) => ({ host, spot: false })),
          ratchetPool: () => loads.map(([host]) => ({ host, spot: false })),
          run: (kind, host, commit, main, cars, signal, gates, excluded) => runShard(shardPaths, trainPolicy, kind, host, commit, main, cars, undefined, undefined, {
            signal, gates, excluded, resources: { facts, ranked: loads.map(([h]) => h), slots: null },
            execute: async (_cmd, args) => {
              dispatches++;
              const hosts = args[args.indexOf('--hosts') + 1]!.split(' ');
              const run = spawnSync(process.execPath, ['-e', child, '--', JSON.stringify(hosts)], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8' });
              if (run.status !== 0) throw new Error(run.stderr);
              const remote = JSON.parse(run.stdout) as { rc: number; calls: string[]; output: string };
              calls.push(...remote.calls); remoteOutput = remote.output; remoteRc = remote.rc;
              return { rc: remote.rc, out: remote.output };
            },
          }) },
      }, trainPolicy, { root: resolve(root, 'graph') });
    } finally {
      if (previous.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous.ledger;
      if (previous.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = previous.policy;
      if (previous.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous.state;
      if (previous.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previous.source;
      resetResourceFactsCache(); rmSync(scratch, { recursive: true, force: true });
    }
    const remote = { rc: remoteRc, calls, output: remoteOutput, dispatches };
    const evidence = `${remote.output}\nSTOP preflight rc=${remote.rc}`;
    await tickLand({ now: () => new Date('2026-12-15T12:49:00Z'), stateRoot: root, mode: 'live', slots: 1,
      org: { path: org }, listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
      olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 6, text: evidence }), post: (to, body) => { posts.push({ to, body }); }, record: () => {} });
    const landRows = readLedger(root);
    const refusal = landRows.find(r => r.event === 'refused');
    const binding = stickyRefusal(landRows, 46607, pr.head, refusal?.ctx ?? '').binding;
    async function retry(secondFails: boolean) {
      const attempted: string[] = [];
      const rows: Record<string, unknown>[] = [];
      const run = createTrainCheck({
        check: async () => ({ verdict: 'green', detail: '' }),
        shards: { pool: async () => [{ host: 'msb1', spot: false }, { host: 'aws2', spot: false }],
          run: async (_kind, host) => {
            attempted.push(host.host);
            return attempted.length === 1 || secondFails
              ? { verdict: 'red', detail: timeout, signature: 'ratchet:timeout' }
              : { verdict: 'green', detail: 'passed' };
          } },
        now: () => 0, ledger: row => { rows.push(row); },
      }, { ...policy, check: { ...policy.check, shards: ['ratchet'], hostRedStreak: 0 } });
      return { result: await run('candidate', 'base', [], false), attempted, rows };
    }
    const recovered = await retry(false);
    const failedAgain = await retry(true);
    ctx.recorder.event('ratchet-failure', { result, hosts, ledger, cls, binding, refusal, posts, recovered, failedAgain, remote, train, trainEvents });
    const ok = result.verdict === 'red' && hosts.join(',') === 'msb1' && !ledger.some(row => row.event === 'train.infra_retry')
      && cls === 'ratchet-unmeasured' && binding === undefined && refusal?.cls === 'ratchet-unmeasured' && !!refusal.why?.includes('unmeasured-timeout')
      && remote.rc === 2 && remote.calls.length === 2 && remote.calls[0] !== remote.calls[1] && remote.dispatches === 1
      && (loads.find(([h]) => h === remote.calls[1])?.[1] ?? Infinity) < (loads.find(([h]) => h === remote.calls[0])?.[1] ?? -Infinity)
      && trainEvents.filter(e => e.event === 'train.shard-rehost').length === 0
      && trainEvents.some(e => e.event === 'train.unmeasured-lands' && String(e.detail).includes('unmeasured'))
      && train.landed.length === 1 && train.culprits.length === 0 && train.refused.length === 0
      && posts.some(p => p.to === 'GUARDIAN' && remote.calls.every(host => p.body.includes(host))) && !posts.some(p => p.to === 'AUTHOR')
      && recovered.result.verdict === 'green' && recovered.attempted.join(',') === 'msb1,aws2'
      && failedAgain.result.verdict === 'unmeasured' && failedAgain.result.infra === true && failedAgain.attempted.join(',') === 'msb1,aws2';
    const failures: string[] = [];
    const compare = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    const ledgerTimeout = { cls: refusal?.cls, timeout: !!refusal?.why?.includes('unmeasured-timeout') };
    const retryHosts = { count: remote.calls.length, different: remote.calls.length >= 2 && remote.calls[0] !== remote.calls[1], lower: (loads.find(([h]) => h === remote.calls[1])?.[1] ?? Infinity) < (loads.find(([h]) => h === remote.calls[0])?.[1] ?? -Infinity), dispatches: remote.dispatches };
    const guardian = posts.some(p => p.to === 'GUARDIAN' && remote.calls.every(host => p.body.includes(host)));
    const author = posts.some(p => p.to === 'AUTHOR');
    compare('C1 ledger class and timeout note after the first gate run', { cls: 'ratchet-unmeasured', timeout: true }, ledgerTimeout);
    compare('C1 refusal bound to the head', undefined, binding);
    compare('C1 remote calls and hosts of the second run', { count: 2, different: true, lower: true, dispatches: 1 }, retryHosts);
    compare('E1 verdict when a fail line stands beside the timeout', 'red', result.verdict);
    compare('E1 infra flag and mail addressees after the second timeout', remote.calls.length >= 2 ? { infra: true, guardian: true, author: false } : { infra: true }, remote.calls.length >= 2 ? { infra: failedAgain.result.infra === true, guardian, author } : { infra: failedAgain.result.infra === true });
    compare('E1 mail to AUTHOR', false, author);
    compare('U1 ledger class and timeout note', { cls: 'ratchet-unmeasured', timeout: true }, ledgerTimeout);
    compare('U1 refusal bound to the head', undefined, binding);
    compare('U1 remote call count and hosts', { count: 2, different: true, dispatches: 1 }, { count: remote.calls.length, different: remote.calls.length >= 2 && remote.calls[0] !== remote.calls[1], dispatches: remote.dispatches });
    if (!ok) failures.push('whole result: expected true, observed false.');
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
