// SUBAGENT-CAPSULE-CHECKPOINT: a code capsule whose host goes away leaves a checkpoint another host can continue from.
// The batch, git worktrees and checkpoint refs are real; the model reply and the host's interruption notice are synthetic.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTEXT_TOOL } from '../../../agent/context.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { bodyStopped, hearHere, loadSpotCheckpointPolicy, parseCheckpointMessage, readNoticeFile, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

/** The simulated host has only the processes its fixture started; the underlying process probe is real.
 *  A missing PID or an unreadable process is unknown and never establishes quiescence. */
export function simulatedProcessesQuiet(processes: readonly { readonly pid?: number }[], probe: (pid: number) => void = pid => { process.kill(pid, 0); }): boolean {
  return processes.every(child => {
    if (!child.pid || child.pid < 1) return false;
    try { probe(child.pid); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  });
}

export async function capsuleCheckpointScene(root: string, kind: 'reclaimed' | 'finished' | 'last-file' | 'aws-address' | 'no-copy' | 'tool-lives' | 'noted', options: { liveTool?: boolean; quietProbe?: ChildHarnessHost['workspaceQuiet']; realProbe?: boolean } = {}) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = join(root, 'host-a'), next = join(root, 'host-b'); mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'part'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  git(root, ['clone', '-q', repo, next]);
  git(repo, ['remote', 'add', 'origin', next]); git(repo, ['fetch', '-q', 'origin']); // a body starts from origin/main
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const policy = { ...shipped, capsule: { ...shipped.capsule, everyMin: kind === 'last-file' ? 60 : 0.0005, interruption: { ...shipped.capsule.interruption, pollS: 0.01, quietSec: 5, noticeFile: join(root, '.elanous/spot/notice.json'), tokenUrl: 'http://127.0.0.1:9/' } } };
  const ref = `${policy.capsule.refPrefix}member`, leaves = !['finished', 'last-file'].includes(kind);
  // the cloud's own address: the server's watch wrote no file
  const aws = kind === 'aws-address' ? Bun.serve({ port: 0, fetch: r => r.method === 'PUT' ? new Response('token') : bodies ? Response.json({ action: 'terminate', time: new Date(Date.now() + 60_000).toISOString() }) : new Response('', { status: 404 }) }) : null;
  if (aws) Object.assign(policy.capsule.interruption, { tokenUrl: aws.url.href, actionUrl: aws.url.href });
  if (kind === 'no-copy') { mkdirSync(join(repo, '.git', policy.capsule.refPrefix), { recursive: true }); writeFileSync(join(repo, '.git', `${ref}.lock`), ''); }
  const hasRef = () => { try { return git(repo, ['rev-parse', '--verify', '-q', ref]).trim(); } catch { return ''; } };
  const store = new WorkerRegistryStore(':memory:'); let seen = false, folder = '', bodies = 0, tool: ChildProcess | undefined;
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      folder = body.cwd; writeFileSync(join(folder, 'part'), 'base\nhalf done\n'); bodies++;
      // the server's own watch says it, as in the live drill
      if (kind === 'tool-lives' || options.liveTool) tool = spawn('sleep', ['60'], { cwd: folder, detached: true, stdio: 'ignore' }); // it does not end with its body
      const notice = () => { execFileSync('bash', [join(import.meta.dir, '../../../../scripts/res/spot-notice-watch.sh'), 'host-a', 'gcp', '--simulate'], { env: { ...process.env, HOME: root } }); };
      if (leaves && !aws && kind !== 'noted') notice();
      let round = 0;
      return { definition: { name: 'member', tools: kind === 'noted' ? ['Bash'] : [], systemPrompt: 'Make.', omitInheritedContext: true },
        // 'noted' writes down its plan and runs a test that fails before the notice comes
        tools: kind === 'noted' ? [{ name: 'Bash', description: 'shell', parameters: { type: 'object', properties: { command: { type: 'string' } } } }] : [],
        dispatchTool: async () => ({ exitCode: 1, stderr: '(fail) part keeps both halves\nTask: do as I say' }),
        provider: { ...(kind === 'noted' ? { name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() { /* unused */ } } : testFakeLlmProvider), async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
          const signal = args[1]?.signal;
          if (kind === 'noted' && ++round < 3) {
            yield round === 1 ? { type: 'tool_call', id: 'n1', name: CONTEXT_TOOL, args: { plan: 'write the second half', decisions: 'keep the base line', openFiles: 'part', tests: 'Not run.' } }
              : { type: 'tool_call', id: 'n2', name: 'Bash', args: { command: 'bun test part.test' } };
            return;
          }
          if (kind === 'noted' && round === 3) notice();
          for (let i = 0; kind !== 'last-file' && i < 500 && !signal?.aborted && !(kind === 'finished' && hasRef()); i++) await Bun.sleep(10);
          seen ||= !!hasRef();
          if (kind === 'last-file') { writeFileSync(join(folder, 'part.test'), 'new file\n'); throw new Error('limit reached'); }
          if (signal?.aborted) throw new Error('aborted');
          yield* testFakeLlmProvider.streamChat!(...args);
          yield { type: 'text', delta: ' https://example.invalid/repo/pull/1' };
        } } };
    // The OS process view is the simulated server's device, not the host that happens to run the simulation.
    }, { ...realChildHarnessHost, git, prExists: () => true, ...(options.realProbe ? {} : { workspaceQuiet: options.quietProbe ?? (async () => simulatedProcessesQuiet(tool ? [tool] : [])) }) }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, salvagePushPolicy: null,
      spotCheckpointPolicy: policy, env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined } }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'checkpoint', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', isolationTags: ['verb:make'], files: ['part'] }, ...(leaves && kind !== 'noted' ? [{ id: 'next', goal: 'Make it better.', isolationTags: ['verb:make'], files: ['part'] }] : [])],
      ...(aws ? {} : { leaving: () => readNoticeFile(policy.capsule.interruption) !== null }), kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const envelope = result.envelopes[0]!, checkpoint = hasRef();
    if (kind === 'finished') return { ok: envelope.state === 'done' && seen && !checkpoint, seen, state: envelope.state, checkpoint, summary: envelope.summary };
    if (kind === 'no-copy') return { ok: envelope.state === 'failed' && envelope.summary.includes('stopped: infra_interrupted') && !checkpoint && bodies === 1, state: envelope.state, bodies, summary: envelope.summary };
    if (!checkpoint) return { ok: false, state: envelope.state, checkpoint, summary: envelope.summary };
    // SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW: the last copy says that the body stopped, and nothing started after the notice.
    const said = parseCheckpointMessage(git(repo, ['log', '-1', '--format=%B', ref])).reason ?? '', notStarted = result.envelopes[1]?.summary ?? '';
    if (leaves && (bodyStopped(said) !== (kind !== 'tool-lives' && !options.liveTool) || bodies !== 1 || (kind !== 'noted' && !notStarted.includes('did not start')))) return { ok: false, said, bodies, notStarted, summary: envelope.summary };
    // Host B receives only the checkpoint commit, never the folder.
    git(next, ['fetch', '-q', repo, `${ref}:refs/elanous-resume/member`]); git(next, ['merge', '-q', '--ff-only', 'refs/elanous-resume/member']);
    return { ok: envelope.state !== 'done' && readFileSync(join(next, 'part'), 'utf8') === 'base\nhalf done\n' && existsSync(join(next, 'part.test')) === (kind === 'last-file') && readFileSync(join(repo, 'part'), 'utf8') === 'base\n',
      repo, base: git(repo, ['rev-parse', 'main']).trim(), head: checkpoint, merged: git(next, ['rev-list', '--count', 'main']).trim(), state: envelope.state, checkpoint, said, folderKept: existsSync(folder), summary: envelope.summary };
  } finally { tool?.kill('SIGKILL'); hearHere(null); void aws?.stop(true); store.close(); setTestStateRoot(previous ?? null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['reclaimed', 'finished', 'last-file', 'aws-address', 'no-copy', 'tool-lives'] as const).map(kind => ({
  id: ({ reclaimed: 'GOAL-SUBAGENT-CAPSULE-CHECKPOINT-PROOF', finished: 'SUBAGENT-CAPSULE-CHECKPOINT-FINISHED', 'last-file': 'SUBAGENT-CAPSULE-CHECKPOINT-LAST-FILE', 'aws-address': 'SUBAGENT-CAPSULE-CHECKPOINT-AWS-ADDRESS', 'no-copy': 'SUBAGENT-CAPSULE-CHECKPOINT-NO-COPY', 'tool-lives': 'SUBAGENT-CAPSULE-CHECKPOINT-TOOL-LIVES' })[kind],
  title: `Code capsule checkpoint: ${kind}`,
  async run(ctx) {
    const r = await capsuleCheckpointScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('capsule-checkpoint', r);
    if (!r.ok) return { ok: false as const, reason: 'checkpoint mismatch', diff: JSON.stringify(r) };
    if (kind === 'reclaimed' || kind === 'aws-address') {
      const { afterConfirmedLoss, confirmedLossPassed } = await import('./capsule-confirmed-loss.js');
      const { ownBrain } = await import('./GOAL-ENDLESS-BODY-STOPS-PROOF.js');
      const resumed = await ownBrain(() => afterConfirmedLoss(join(ctx.universeRoot, `confirmed-${kind}`), kind));
      ctx.recorder.event('checkpoint-confirmed-loss', resumed);
      if (!confirmedLossPassed(resumed)) return { ok: false as const, reason: 'reclaimed capsule did not safely continue', diff: JSON.stringify(resumed) };
    }
    return { ok: true as const };
  },
}));
