import { PAID_FALLBACK_ENV } from '../resource-facts/paid-fallback-env.js';
import { brainTokenPath, installBrainToken } from './worker-local.js';
import { spotScratch, releaseSpotScratch, spotRuntimePath } from './spot-heal.js';
import { spawn } from 'node:child_process';
import { terminateTree } from '../../shell-primitive/terminate-tree.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import { executeDetachedEnvelopeLocally, makePullReceiptUpload, type PregatePullEnvelope } from '../gate-desk/pull.js';
import { gitText, bundleHash, lendSource } from './spot-hq.js';
import type { WorkerHooks } from './spot-fleet.js';
import { loadGrantPolicy } from './policy.js';
import { pullPolicy, type SpotJob } from './spot-jobs.js';

type BundleFetch = (url: string, init: RequestInit) => Promise<Response>;
export type Assignment = SpotJob & { main: string; lease: string; heartbeatMs: number; brainToken?: string };
export async function receiveBundle(url: string, path: string, hash: string, signal: AbortSignal, get: BundleFetch = fetch) {
  if (new URL(url).protocol !== 'https:') throw Error('Insecure bundle URL');
  const download = await get(url, { redirect: 'error', signal });
  if (!download.ok || !download.body) throw Error('Bundle download failed');
  await Bun.write(path, download);
  if (bundleHash(path) !== hash) throw Error('Invalid bundle digest');
}

/** The commits a job needs, under the refs it asks for. git leaves a commit out of a bundle when this machine's own source holds it already
 *  (12-29: main was the version the server came with, the fetch failed, and HQ waited 25 minutes): that one is taken from the source. */
export function takeHeads(repo: string, file: string, id: string, heads: readonly string[], refOf: (head: string) => string) {
  const given = new Set(gitText(repo, ['bundle', 'list-heads', file]).split('\n').map(line => line.split(' ')[0]));
  const sent = heads.filter(h => given.has(h));
  if (sent.length) gitText(repo, ['fetch', '--no-tags', file, ...sent.map(h => `refs/spot/${id}/${h}:${refOf(h)}`)]);
  for (const h of heads.filter(h => !given.has(h))) gitText(repo, ['update-ref', refOf(h), h]);
}

/** Why a job did not start, in words HQ may keep: no address (it is signed) and one line. */
export const whyNot = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/https?:\/\/\S+/g, '(address)').replace(/\s+/g, ' ').slice(0, 200);

export async function runAssignment(job: Assignment, signal: AbortSignal, post: (body: object) => Promise<void>, hooks?: WorkerHooks,
  get: BundleFetch = fetch, officeLocal?: import('./office-member.js').OfficeLocal) {
  if (job.kind === 'office-check') {
    const { runLocalOfficeCheck } = await import('./office-member.js');
    const reply = await runLocalOfficeCheck(job.steps.length === 1 ? job.steps[0] : null, signal, officeLocal);
    signal.throwIfAborted();
    return post({ receipt: { id: job.id, head: job.head,
      steps: [{ rc: reply.ok ? 0 : 1, stdout: JSON.stringify(reply), stderr: '' }] } });
  }
  if (job.kind === 'browser') {
    signal.throwIfAborted();
    const { runLocalBrowserStep } = await import('../../cli/browser-door.js');
    const reply = await runLocalBrowserStep(job.steps[0]);
    signal.throwIfAborted();
    return post({ receipt: { id: job.id, head: job.head,
      steps: [{ rc: reply.ok === true ? 0 : 1, stdout: JSON.stringify(reply), stderr: '' }] } });
  }
  if (job.capsule === 'subagent') {
    if (job.kind !== 'fleet-goal' || job.risk || !hooks?.subagent?.ready()) throw Error('Spot subagent dependencies unavailable');
    signal.throwIfAborted();
    const result = await hooks.subagent.run(job, signal, hooks);
    signal.throwIfAborted();
    return post(result);
  }
  if (job.kind === 'review' && !job.bundle_url) {
    const { backend, prompt } = job.steps[0] as { backend: string; prompt: string };
    if (!job.brainToken || !hooks || !prompt || !backend) throw Error('Invalid review assignment');
    const { makeHqRelayProvider } = await import('../../llm/brain-relay/client.js');
    const { REVIEW_RELAY_CAPSULE_PREFIX } = await import('../../llm/brain-relay/policy.js');
    const provider = makeHqRelayProvider(backend, { capsuleBase: () => REVIEW_RELAY_CAPSULE_PREFIX + job.id, token: () => job.brainToken, url: () => hooks.base + '/v1/spot/brain',
      fetch: get as typeof fetch, fallback: async () => null });
    let stdout = '', resolved = '';
    for await (const text of provider.chat([{ role: 'user', content: prompt }], { signal, onResolvedProvider: (_, ref) => { resolved = ref; } })) stdout += text;
    return post({ receipt: { id: job.id, head: job.head, steps: [{ rc: stdout ? 0 : 1, stdout, stderr: '', resolved }] } });
  }
  if (['review', 'test-shard', 'judge', 'heal-recipe'].includes(job.kind)) {
    const result = await runSteps(job, signal, get, hooks);
    signal.throwIfAborted();
    return post({ receipt: result });
  }
  if (['fleet-goal', 'land-repair', 'mission', 'rail-canary'].includes(job.kind) && hooks) {
    const { runFleetAssignment } = await import('./spot-fleet.js');
    return post(await runFleetAssignment(job, signal, hooks, get));
  }
  if (!/^[a-f0-9]{32}$/.test(job.id) || job.kind !== 'pregate') throw Error('Unknown assignment');
  const mirror = join(homedir(), '.cache/elanous/spot', job.id);
  const file = join(mirror, 'input.bundle');
  mkdirSync(mirror, { mode: 0o700, recursive: true });
  const step = job.steps[0] as PregatePullEnvelope, started = Date.now();
  try {
    try {
      await receiveBundle(job.bundle_url, file, job.sha256, signal, get);
      gitText(mirror, ['init', '--bare']);
      lendSource(mirror, job);
      takeHeads(mirror, file, job.id, [...new Set([job.head, job.main])], h => 'refs/elanous/gate/' + h);
    } catch (error) {
      // HQ hears it now and sends the check elsewhere. Without an answer it would wait until the job's deadline.
      signal.throwIfAborted();
      return await post({ receipt: makePullReceiptUpload(step, { rc: 97, ms: Date.now() - started, stdout: '', stderr: `${whyNot(error)}\n__GATE_REMOTE_INFRA=spot-source\n` }) });
    }
    signal.throwIfAborted();
    const result = await executeDetachedEnvelopeLocally({ ...step, leaseUntilMs: job.deadline });
    signal.throwIfAborted();
    await post({ receipt: makePullReceiptUpload(step, result) });
    result.markCollectedLocal();
  } finally { rmSync(mirror, { recursive: true, force: true }); }
}

// Review and test-shard steps are HQ-supplied argument vectors. No shell interpolation or worker GitHub credentials.
export async function runSteps(job: Assignment, signal: AbortSignal, get: BundleFetch, hooks?: WorkerHooks,
  local = { scratch: spotScratch, tokenPath: brainTokenPath }) {
  const base = hooks?.base;
  const dir = local.scratch();
  const repo = join(dir, 'repo'), file = join(dir, 'source.bundle');
  const token = local.tokenPath();
  let installed = false;
  try {
    if (job.kind !== 'heal-recipe') {
      await receiveBundle(job.bundle_url, file, job.sha256, signal, get);
      gitText(dir, ['init', repo]);
      lendSource(repo, job);
      takeHeads(repo, file, job.id, [job.head], () => 'refs/spot/head');
      if (gitText(repo, ['rev-parse', 'refs/spot/head']) !== job.head) throw Error('Unexpected spot head');
      gitText(repo, ['checkout', '--detach', job.head]);
    } else mkdirSync(repo);
    const env: Record<string, string | undefined> = { HOME: homedir(), USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, SystemRoot: process.env.SystemRoot, PATH: spotRuntimePath(), GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', [PAID_FALLBACK_ENV]: '0' };
    if (job.kind === 'review') {
      if (!base || !job.brainToken || !/^ebt_[a-f0-9]{64}$/.test(job.brainToken)) throw Error('Missing review brain');
      installBrainToken(job.brainToken, token);
      installed = true;
      env.ELANOUS_BRAIN_RELAY_URL = base + '/v1/spot/brain';
    }
    const { tail } = pullPolicy(loadGrantPolicy().spot!);
    const steps = [];
    for (const step of job.steps) {
      const argv = (step as { argv: string[] }).argv;
      if (!Array.isArray(argv) || !argv[0] || !argv.every(arg => typeof arg === 'string')) throw Error('Invalid spot step');
      signal.throwIfAborted();
      const { rc, stdout, stderr } = await runArgv(argv, repo, env as NodeJS.ProcessEnv, signal, tail);
      steps.push({ rc, stdout, stderr });
      hooks?.step?.(rc);
      if (rc) break;
    }
    return { id: job.id, head: job.head, steps };
  } finally {
    if (installed) rmSync(token, { force: true });
    releaseSpotScratch(dir);
  }
}

export async function runArgv(argv: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, tail: number,
  start = spawn, terminate = terminateTree) {
  signal.throwIfAborted();
  const child = start(argv[0]!, argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', stopping: Promise<unknown> | undefined;
  child.stdout!.setEncoding('utf8').on('data', chunk => { stdout = (stdout + chunk).slice(-tail); });
  child.stderr!.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-tail); });
  const stop = () => { stopping ??= terminate(child, { group: false, descendants: true }); };
  try {
    const done = new Promise<number>((resolve, reject) => child.once('error', reject).once('close', code => resolve(code ?? 1)));
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const rc = await done;
    await stopping;
    return { rc: signal.aborted ? rc || 1 : rc, stdout, stderr };
  } finally { signal.removeEventListener('abort', stop); }
}
