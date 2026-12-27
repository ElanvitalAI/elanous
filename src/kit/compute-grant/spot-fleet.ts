import { brainTokenPath, installBrainToken } from './worker-local.js';
import type { SpotSubagentPort } from './spot-subagent.js';
import { spotScratch, releaseSpotScratch, spotRuntimePath } from './spot-heal.js';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';
import { loadFleetConductorPolicy, type BatchGoalRow } from '../fleet-conductor/graph-nodes.js';
import { parseBatchOut, shipBranchOf } from '../fleet-conductor/index.js';
import { WORK_LIMITS_ENV } from '../../worker/work-limits.js';
import { bundleHash, gitText } from './spot-hq.js';
import { receiveBundle, type Assignment } from './spot-run.js';

type FleetAssignment = Assignment & {
  brainToken: string; upload: string; save: string; resume: string;
  checkpoint?: { artifact?: { sha256: string } };
};
export type WorkerHooks = { base: string; subagent?: SpotSubagentPort; step?: (rc: number) => void; checkpoint?: (park: boolean) => Promise<void>;
  save: (body: object) => Promise<void> };

type Send = (url: string, init: RequestInit) => Promise<Response>;
async function upload(url: string, file: string, signal: AbortSignal, send: Send) {
  if (new URL(url).protocol !== 'https:') throw Error('Insecure upload URL');
  const r = await send(url, { method: 'PUT', redirect: 'error', body: Bun.file(file), signal });
  if (!r.ok) throw Error('Spot upload failed');
  return { sha256: bundleHash(file) };
}

export function fetchFleetSource(repo: string, file: string, job: Pick<Assignment, 'id' | 'main' | 'head'>) {
  const git = (...args: string[]) => gitText(repo, args);
  const source = 'refs/spot/' + job.id + '/';
  git('fetch', '--no-tags', file, source + job.main + ':refs/remotes/origin/main',
    ...(job.main === job.head ? [] : [source + job.head + ':refs/spot/base']));
  if (git('rev-parse', 'origin/main') !== job.main ||
      (job.main !== job.head && git('rev-parse', 'refs/spot/base') !== job.head)) throw Error('Invalid spot base');
}

export async function runFleetAssignment(input: Assignment, signal: AbortSignal, hooks: WorkerHooks, send: Send = fetch, runtime: { scratch?: typeof spotScratch; spawn?: typeof spawnElanous; tokenFile?: string; tokenPath?: typeof brainTokenPath } = {}) {
  const job = input as FleetAssignment;
  const { workLimits, ...goal } = job.steps[0] as BatchGoalRow & { model?: string; workLimits?: string };
  const limits = workLimits ? { [WORK_LIMITS_ENV]: workLimits } : {};
  if (!/^ebt_[a-f0-9]{64}$/.test(job.brainToken) || (['fleet-goal', 'land-repair'].includes(job.kind) && !goal.model?.startsWith('hq:'))) throw Error('Missing job brain');
  const dir = (runtime.scratch ?? spotScratch)();
  const repo = join(dir, 'repo'), file = join(dir, 'source.bundle'), goals = join(dir, 'goals.json');
  const git = (...args: string[]) => gitText(repo, args);
  const token = runtime.tokenFile ?? (runtime.tokenPath ?? brainTokenPath)();
  let installed = false;
  try {
    await receiveBundle(job.bundle_url, file, job.sha256, signal, send);
    gitText(dir, ['init', repo]);
    fetchFleetSource(repo, file, job);
    const policy = loadFleetConductorPolicy();
    const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../..'))).capsule;
    const ref = checkpoint.refPrefix + goal.id;
    let start = job.head;
    if (job.checkpoint?.artifact) {
      await receiveBundle(job.resume, file, job.checkpoint.artifact.sha256, signal, send);
      git('fetch', '--no-tags', file, ref + ':' + ref);
      git('merge-base', '--is-ancestor', start, ref);
      start = git('rev-parse', ref);
    }
    git('checkout', '--detach', start);
    git('config', 'remote.origin.pushurl', 'disabled://gateway');
    writeFileSync(goals, JSON.stringify([{ ...goal, base: start }]));

    let previous = job.checkpoint?.artifact;
    hooks.checkpoint = async park => {
      if (git('for-each-ref', '--format=%(refname)', ref) === ref) {
        const path = join(dir, 'checkpoint.bundle');
        git('bundle', 'create', path, ref, '^' + job.head);
        previous = await upload(job.save, path, signal, send);
      }
      if (park || previous) await hooks.save({ park, artifact: previous });
    };
    signal.throwIfAborted();
    let branch: string | null | undefined;
    if (job.kind === 'mission' || job.kind === 'rail-canary') {
      const { prepareHqRelayMission } = await import('../../agent-mission/hq-relay-mission.js');
      const outputPath = join(dir, 'answer'), now = new Date().toISOString();
      const record = { missionId: job.id, prompt: goal.goal, cwd: repo, outputPath, targetOutputPath: outputPath,
        createdAt: now, updatedAt: now, status: 'running', agent: 'acp-hq-relay' } as const;
      const mission = await prepareHqRelayMission(record, {
        env: { ...process.env, ...limits, ...(goal.model ? { ELANOUS_LLM_MODEL: goal.model } : {}), ELANOUS_MISSION_RELAY_HOST: job.host },
        relay: { token: () => job.brainToken, url: () => hooks.base + '/v1/spot/brain',
          fetch: (async (url, init) => send(String(url), { ...init, signal })) as typeof fetch },
        localBranch: name => { branch = name; },
      });
      try {
        const r = await mission.run(record, goal.goal);
        signal.throwIfAborted();
        if (r.code !== 0 || mission.blocked) throw Error('Spot mission incomplete');
        await mission.publish();
      } finally { mission.release(); }
    } else {
      installBrainToken(job.brainToken, token);
      installed = true;
      const child = (runtime.spawn ?? spawnElanous)(['fleet', 'batch', ...(job.capsule === 'subagent' ? ['--kind', 'subagent'] : []), '--goals-file', goals, '--json'], { cwd: repo, signal,
        stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...limits, ...policy.ship.env, PATH: spotRuntimePath(), GIT_ALLOW_PROTOCOL: 'file',
          [policy.placement.account.preemptible.modelEnv]: goal.model, ELANOUS_BRAIN_RELAY_URL: hooks.base + '/v1/spot/brain' } });
      let output = '';
      child.stdout!.on('data', b => { output += b; });
      await new Promise<void>((resolve, reject) => child.once('error', reject).once('close', () => resolve()));
      const done = parseBatchOut(output)?.envelopes.find(e => e.id === goal.id);
      branch = done && shipBranchOf(done.summary, policy);
      const reply = done && 'reply' in done && typeof done.reply === 'string' ? done.reply : '';
      const answer = `${done?.summary ?? ''}\n${reply}`;
      if (!branch && job.kind === 'land-repair' && answer.includes('PROOF_ONLY_ANSWER:')) {
        return { receipt: { id: goal.id, head: job.head, answer: answer.slice(-16000) } };
      }
    }
    if (!branch) throw Error('Fleet worker produced no branch');
    const head = git('rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}');
    git('merge-base', '--is-ancestor', start, head);
    git('update-ref', 'refs/heads/spot-result', head);
    git('bundle', 'create', file, 'refs/heads/spot-result', '^' + job.head);
    return { artifact: await upload(job.upload, file, signal, send), receipt: { id: goal.id, head } };
  } finally {
    delete hooks.checkpoint;
    if (installed) rmSync(token, { force: true });
    releaseSpotScratch(dir);
  }
}
