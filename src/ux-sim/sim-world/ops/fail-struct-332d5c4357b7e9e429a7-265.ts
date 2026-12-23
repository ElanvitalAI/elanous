import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { livePaths, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const HEAD = '0cb1deaa4c345296afe1fe65ea4dedf4c08f09ba';
const REF = `49429@${HEAD}/tsc`;

export async function runHostEnvSuspectedRegression(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const env = {
    RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'),
    RESOURCE_FACTS_POLICY: join(root, 'absent'),
    ELANOUS_STATE_DIR: root,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
  };
  const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const paths = { ...livePaths(), stateRoot: root, repo: root, tools: root, ledgerFile: join(root, 'land-graph/train.jsonl') };
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const at = new Date().toISOString();
    for (const host of ['worker-a', 'worker-b']) {
      appendFileSync(env.RESOURCE_FACTS_LEDGER, JSON.stringify({
        event: 'world-actor', at, by: 'loop:guardian',
        actor: {
          id: 'host:' + host, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
          meta: {
            roles: ['test'], tags: ['role:test-shard'], preemptible: false, paidApproved: true,
            health: 'healthy', registryHealth: 'ready',
            readiness: { verdict: 'ready', at, failed: [], passed: ['base', 'gate_mirror', 'pty_spawn', 'data_disk'] },
            ncpu: 32, memAvailGb: 64, diskFreeMb: 65536, factsAt: at, load1: 0,
          },
        },
      }) + '\n');
    }
    resetResourceFactsCache();

    const car: Car = { pr: 49429, head: HEAD, files: ['src/x.ts'], changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/49429' };
    const runAttempt = (host: string, main: string, opts: { pretsc?: boolean; fast?: boolean }, rc: number, out: string) =>
      runShard(paths, policy, 'tsc', { host, spot: false }, `integ-${main.slice(0, 6)}`, main, [car],
        opts.pretsc ? [host] : undefined, opts.pretsc ? [host] : undefined,
        { fast: opts.fast, execute: async () => ({ rc, out }) });

    const runCatch = (main: string) => {
      const now = Date.now() + 1_000;
      writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: new Date(now).toISOString(), head: main, status: 'green' });
      const res = catchTick(root, now, {
        snapshot: { at: now, count: 1 },
        decisions: [],
        hosts: () => ['worker-a', 'worker-b'],
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? main : '25' }),
        door: () => ({ rc: 0, out: '' }),
      });
      return res.result.active.filter(k => k.startsWith('Host environment suspected:'));
    };

    const mainA = '1'.repeat(40);
    const mainB = '2'.repeat(40);
    const mainC = '3'.repeat(40);
    const mainD = '4'.repeat(40);
    const mainE = '5'.repeat(40);

    // 1. Different main commits across attempts (green on mainA -> red on mainB -> green on mainC) must not trigger.
    await runAttempt('worker-a', mainA, { pretsc: true }, 0, `TSC_PREFLIGHT result=passed main=${mainA} head=${HEAD} host=worker-a`);
    await runAttempt('worker-b', mainA, { fast: true }, 0, `TSC_PREFLIGHT result=passed fast=complete host=worker-b`);
    await runAttempt('worker-a', mainB, { fast: true }, 1, `TSC_ERR src/x.ts(1,1): error TS2322: mismatch\nTSC_PREFLIGHT result=failed reason=tsc host=worker-a`);
    await runAttempt('worker-b', mainC, { fast: true }, 0, `TSC_PREFLIGHT result=passed fast=complete host=worker-b`);
    const hitsMain = runCatch(mainC);
    ctx.recorder.event('cross-main', { hitsMain });
    if (hitsMain.length) return simWorldFailure(JSON.stringify(hitsMain), 'Cross-main verdicts falsely triggered Host environment suspected');

    // 2. Different check modes (pretsc tsc-radius-only vs fast focused/ratchets) on the same main must not trigger.
    await runAttempt('worker-a', mainD, { pretsc: true }, 0, `TSC_PREFLIGHT result=passed main=${mainD} head=${HEAD} host=worker-a`);
    await runAttempt('worker-b', mainD, { fast: true }, 1, `TSC_ERR fast check failed: focused\nTSC_PREFLIGHT result=failed reason=focused host=worker-b`);
    const hitsMode = runCatch(mainD);
    ctx.recorder.event('cross-mode', { hitsMode });
    if (hitsMode.length) return simWorldFailure(JSON.stringify(hitsMode), 'pretsc vs fast verdicts falsely triggered Host environment suspected');

    // 3. Infra failure (missing node-pty) on one host on the same main+fast must log unmeasured+infra, never red.
    await runAttempt('worker-a', mainE, { fast: true }, 1, `TSC_ERR src/pty.ts(1,1): error TS2307: Cannot find module 'node-pty'\nTSC_PREFLIGHT result=failed host=worker-a`);
    await runAttempt('worker-b', mainE, { fast: true }, 0, `TSC_PREFLIGHT result=passed fast=complete host=worker-b`);
    const rows = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const infraRow = rows.filter(r => r.event === 'train.shard-attempt' && r.main === mainE && r.host === 'worker-a').at(-1);
    const hitsInfra = runCatch(mainE);
    ctx.recorder.event('infra-red', { infraRow, hitsInfra });
    if (infraRow?.verdict !== 'unmeasured' || infraRow?.infra !== true || hitsInfra.length)
      return simWorldFailure(JSON.stringify({ infraRow, hitsInfra }), 'Infra failure recorded as red or triggered Host environment suspected');

    // 4. Genuine same-(shard, carsKey, main, mode) non-infra disagreement still raises Host environment suspected.
    const mainF = '6'.repeat(40);
    await runAttempt('worker-a', mainF, { fast: true }, 0, `TSC_PREFLIGHT result=passed fast=complete host=worker-a`);
    await runAttempt('worker-b', mainF, { fast: true }, 1, `TSC_ERR src/x.ts(1,1): error TS2322: real error\nTSC_PREFLIGHT result=failed reason=tsc host=worker-b`);
    const hitsReal = runCatch(mainF);
    ctx.recorder.event('real-disagreement', { hitsReal });
    if (JSON.stringify(hitsReal) !== JSON.stringify([`Host environment suspected:${REF}`]))
      return simWorldFailure(JSON.stringify(hitsReal), 'Expected genuine same-code host disagreement to trigger Host environment suspected');

    // 5. Rows of the version before this one name no main and no mode: opposite verdicts among them, or against a new row, are no evidence.
    const mainG = '7'.repeat(40), carsKey = JSON.stringify([[car.pr, HEAD]]);
    const old = (host: string, verdict: string) => appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(),
      event: 'train.shard-attempt', shard: 'ratchet', host, verdict, sec: 1, rc: verdict === 'green' ? 0 : 1, carsKey }) + '\n');
    old('worker-a', 'green'); old('worker-b', 'red');
    const before = runCatch(mainG).filter(k => k.endsWith('/ratchet'));
    appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt', shard: 'ratchet',
      host: 'worker-b', verdict: 'red', sec: 1, rc: 1, carsKey, main: mainG }) + '\n');
    const mixed = runCatch(mainG).filter(k => k.endsWith('/ratchet'));
    ctx.recorder.event('old-rows', { before, mixed });
    if (before.length || mixed.length) return simWorldFailure(JSON.stringify({ before, mixed }), 'Rows without a main were compared with each other or with a new row');

    return { ok: true };
  } finally {
    for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    resetResourceFactsCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-332D5C4357B7E9E429A7-265',
    title: 'Scope host verdict checks by main, mode, and non-infra failures',
    run: runHostEnvSuspectedRegression,
  },
];
