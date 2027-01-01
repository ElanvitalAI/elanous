// WORK-LIMITS: the real child entry on the other host writes the value into the log `eln logs` reads, over ssh and over the spot queue.
// Real: the launch script, the queue envelopes, the spot worker, `fleet batch`, `eln logs`. Synthetic: the bundle transfer and the brain.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { elanousInvocation, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { bundleHash, gitText, type JobInput } from '../../../kit/compute-grant/spot-hq.js';
import { runFleetAssignment } from '../../../kit/compute-grant/spot-fleet.js';
import type { Assignment } from '../../../kit/compute-grant/spot-run.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetBatchScript } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { gatewayInput, gatewayMission } from '../../../kit/fleet-conductor/spot-repair.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveShellStallMs } from '../../../tool-runtime/shell-watchdog.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { WORK_LIMITS_ENV } from '../../../worker/work-limits.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);

async function inState<T>(root: string, run: () => Promise<T> | T): Promise<T> {
  const before = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, NODE_ENV: process.env.NODE_ENV };
  process.env.ELANOUS_STATE_DIR = root;
  delete (process.env as Record<string, string | undefined>).NODE_ENV; // a child that thinks it is a unit test keeps no log
  try { return await run(); }
  finally { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}
const bare = (root: string) => ({ PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root }) as unknown as NodeJS.ProcessEnv;
async function hq(root: string): Promise<string> {
  const dir = join(root, 'hq'); mkdirSync(dir, { recursive: true });
  const out = await setOpsValue({ key: 'work-limits.yaml#body_wall_min', value: '240', by: 'OP', why: 'SUBAGENT-NO-LIMITS' }, { stateRoot: dir });
  if (!out.ok) throw new Error(out.error);
  return dir;
}
/** The start records the host's own `eln logs` shows. */
function records(root: string): unknown[] {
  const out = spawnElanousSync(['logs', '--category', 'worker.limits', '--json'], { stateDir: root, encoding: 'utf8', env: bare(root) });
  return String(out.stdout).split('\n').filter(line => line.includes('"worker.limits"')).map(line => JSON.parse(JSON.parse(line).data)).map(d => [d.body, d.body_wall_min ?? null]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WORK-LIMITS-REAL-CHILD-PROOF',
  title: 'HQ sends 240; the real batch on the other host logs 240 where eln logs shows it',
  async run(ctx) {
    const spot = join(ctx.universeRoot, 'spot'); mkdirSync(spot, { recursive: true });
    writeFileSync(join(spot, 'goals.json'), '[]');
    const script = await inState(await hq(ctx.universeRoot), () => fleetBatchScript({ kind: 'child-harness', workDir: '~/w', runId: 'r',
      universe: { patch: null, stamp: { kind: 'prod', headSha: HEAD, baseSha: HEAD, patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'x' } } }, loadRemoteUniversePolicy(), 'true', {}));
    const exports = script.split('\n').filter(line => line.startsWith(`export ${WORK_LIMITS_ENV}=`)).join('\n');
    const child = elanousInvocation(['fleet', 'batch', '--goals-file', join(spot, 'goals.json'), '--json'], { stateDir: spot, env: bare(spot) });
    execFileSync('bash', ['-c', `${exports}\n"$0" "$@" || true`, child.command, ...child.args], { env: child.env, stdio: 'ignore' });
    const got = JSON.stringify(records(spot));
    return got === '[["batch:child-harness",240]]' ? { ok: true } : simWorldFailure('the start record is missing or wrong', got);
  },
}, {
  id: 'GOAL-WORK-LIMITS-REAL-CHILD-PROOF-QUEUE',
  title: 'A goal and a mission taken from the spot queue start with the value HQ holds',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), spot = join(ctx.universeRoot, 'spot'), file = join(ctx.universeRoot, 'source');
    for (const dir of [repo, spot]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => gitText(repo, args), policy = loadFleetConductorPolicy();
    git('init', '-q');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Base');
    const head = git('rev-parse', 'HEAD'), goalId = 'c'.repeat(32), missionId = 'd'.repeat(32);
    git('update-ref', `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, head);
    // The goal names no test file, so the real batch refuses it after its start record: no brain and no body is needed.
    git('branch', 'fix'); git('remote', 'add', policy.ship.remote, repo);
    const sent: JobInput[] = await inState(await hq(ctx.universeRoot), () => [
      gatewayInput(repo, policy, goalId, 'spot', 'i-1', { id: 'g', goal: 'Change src/a.ts', files: ['src/a.ts'] }, 'hq:agy').input,
      { ...gatewayMission(missionId, repo, 'spot', head, 60_000, { id: 'm', files: ['src/a.ts'] }, 'Change it'), target: 'i-1', ref: head },
      gatewayInput(repo, policy, 'r', 'spot', 'i-1', { id: 'r', goal: 'Fix it', files: ['src/a.ts'], pr: 1, gatewayRepair: { pr: 1, branch: 'fix', head } }, 'hq:agy').input]);
    const repair = sent.pop()!.steps[0] as { workLimits?: string };
    const starts: unknown[] = [], ended: string[] = [], log = debug.log;
    debug.log = ((category: string, event: string, data: Record<string, unknown>, ...rest: never[]) => {
      if (category === 'worker.limits') starts.push([data.body, data.body_wall_min ?? null]);
      return log.call(debug, category, event, data, ...rest);
    }) as typeof debug.log;
    try {
      await inState(spot, async () => {
        for (const input of sent) {
          git('update-ref', `refs/spot/${input.id}/${head}`, head);
          git('bundle', 'create', file, `refs/spot/${input.id}/${head}`);
          const job = { ...JSON.parse(JSON.stringify(input)) as JobInput, main: head, sha256: bundleHash(file), bundle_url: 'https://queue.invalid/source',
            upload: 'https://queue.invalid/result', brainToken: 'ebt_' + 'e'.repeat(64), lease: 'l', heartbeatMs: 1000 } as unknown as Assignment;
          const transfer = async (url: string) => url.endsWith('/source') ? new Response(Bun.file(file))
            : new Response('{"event":{"type":"text","delta":"Nothing to change"}}\n{"done":true}', { headers: { 'content-type': 'application/x-ndjson' } });
          await runFleetAssignment(job, new AbortController().signal, { base: 'https://queue.invalid', save: async () => {} }, transfer, { tokenPath: () => join(spot, 'token') }).catch(error => { ended.push(String(error)); });
        }
      });
    } finally { debug.log = log; }
    ctx.recorder.event('work-limits.queue', { ended });
    const repairLimit = repair.workLimits ? JSON.parse(repair.workLimits).body_wall_min : undefined;
    const got = JSON.stringify([...(ended[0]?.includes('no branch') ? records(spot) : ended), ...starts, repairLimit]);
    return got === '[["batch:child-harness",240],["mission",240],240]' ? { ok: true } : simWorldFailure('a queued body did not start with the value', got);
  },
}, {
  id: 'GOAL-WORK-LIMITS-REAL-CHILD-PROOF-ON-PURPOSE',
  title: 'A silence limit from a caller or environment respects the shared floor',
  async run() {
    const env = { [WORK_LIMITS_ENV]: '{"command_silent_sec":7200}' } as unknown as NodeJS.ProcessEnv;
    const got = JSON.stringify([resolveShellStallMs(undefined, env), resolveShellStallMs(5000, env), resolveShellStallMs(undefined, { ...env, ELANOUS_SHELL_STALL_MS: '0' })]);
    return got === '[7200000,7200000,7200000]' ? { ok: true } : simWorldFailure('a chosen limit fell below the floor', got);
  },
}];
