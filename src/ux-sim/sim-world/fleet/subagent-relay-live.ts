// SUBAGENT-RELAY-LIVE: a code subagent that keeps losing what it knew hands its folder to a fresh one, and never while anything of the old one
// can still write there. Real: runFleetBatch, the subagent driver, its context compaction, the relay, git worktrees, processes on this host.
// Synthetic: the model (its words, tool calls and context size), the clock of the wait, the ship to HQ is only the capsule's own line.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import type { LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { liveRelay } from '../../../worker/subagent-relay-live.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';

export type RelayLiveKind = 'hands-over' | 'other-process' | 'off';
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function relayLiveScene(root: string, kind: RelayLiveKind) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'part'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const origin = join(root, 'origin.git'); git(root, ['init', '-q', '--bare', '-b', 'main', origin]); git(repo, ['remote', 'add', 'origin', origin]); git(repo, ['push', '-q', '-u', 'origin', 'main']);
  const store = new WorkerRegistryStore(':memory:'), log: string[] = [], started: number[] = [], prompts: string[] = [];
  let writing = 0, overlap = false, legs = 0;
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      const leg = ++legs; let turn = 0;
      return { definition: { name: 'member', tools: ['Write'], systemPrompt: 'Make.', omitInheritedContext: true },
        tools: [{ name: 'Write', description: 'append a line', parameters: { type: 'object' } }],
        async dispatchTool(_name, args) {
          overlap ||= writing > 0; writing++;
          try {
            writeFileSync(join(body.cwd, 'part'), `${readFileSync(join(body.cwd, 'part'), 'utf8')}${String(args.line)}\n`); log.push(String(args.line));
            if (args.line === 'leg1-1' && kind !== 'off') {
              // hands-over: a process the subagent left behind. other-process: one nobody in this body started.
              const p = kind === 'other-process' ? Number(execFileSync('sh', ['-c', 'sleep 120 >/dev/null 2>&1 & echo $!'], { cwd: body.cwd, encoding: 'utf8' }))
                : spawn('sleep', ['120'], { cwd: body.cwd, stdio: 'ignore' }).pid!;
              started.push(p);
            }
            return 'ok';
          } finally { writing--; }
        },
        provider: { name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() { /* unused */ },
          async *streamChat(messages): AsyncGenerator<LLMStreamEvent> {
            turn++;
            if (turn === 1) prompts.push(JSON.stringify(messages.filter(m => m.role === 'user')));
            // A context already past its window: the runner compacts before the next step.
            yield { type: 'usage', usage: { provider: 'openai', inputTokens: 5_000_000, outputTokens: 1 } } as LLMStreamEvent;
            const last = leg === 1 ? 5 : 1;
            if (turn <= last) yield { type: 'tool_call', id: `${leg}-${turn}`, name: 'Write', args: { line: `leg${leg}-${turn}`, why: 'x '.repeat(20_000) } };
            else yield { type: 'text', delta: 'The part is made.\nCHILD_HARNESS_END done part' };
          } } };
    }, { ...realChildHarnessHost, git, prExists: () => false }, { rulesGatePolicy: null, afterDone: null, spotCheckpointPolicy: null, salvagePushPolicy: null,
      shipToHqPolicy: loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml')), env: { ELANOUS_CAPSULE_SHIP: 'hq', ...(kind === 'off' ? {} : { ELANOUS_CAPSULE_RELAY: '1' }) } }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'member', repo }), universe: 'sim', stateRoot: join(root, 'state'),
      configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir }, owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, bodyKinds: await loadBatchBodyKinds(), sleep: () => Bun.sleep(5) });
    const end = result.envelopes[0]!, branch = /branch=(\S+)/.exec(end.summary ?? '')?.[1];
    const worktrees = join(repo, '.worktrees', 'capsule');
    return { state: end.state, legs: prompts.length, log, overlap, told: prompts[1]?.includes('You take over this work') === true && prompts[1].includes('Files changed so far: part'),
      shipped: branch ? git(repo, ['show', `${branch}:part`]).trim().split('\n') : null, left: result.worktreesLeft + (existsSync(worktrees) ? readdirSync(worktrees).length : 0), kept: end.kept?.length ?? 0,
      processes: kind === 'other-process' ? 0 : started.filter(alive).length, summary: end.summary };
  } finally { for (const pid of started) try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ } store.close(); setTestStateRoot(previous ?? null); }
}

/** The old subagent is told to stop while one of its tools does not return: the wait ends, the hand-over is refused, and nothing else may write. */
export async function toolRunningScene(root: string) {
  let release = () => {}, inTool = () => {}; const writes: string[] = [], entered = new Promise<void>(r => { inTool = r; });
  const relay = liveRelay({ registry: new AgentRegistry(), goal: 'Make the part.', cell: 'member', workspace: root, base: 'HEAD', stateRoot: root, git: () => '', processes: () => [], wait: async () => {},
    options: () => ({ definition: { name: 'member', tools: ['Write'], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [{ name: 'Write', description: 'write', parameters: { type: 'object' } }],
      async dispatchTool(_name, args) { inTool(); await new Promise<void>(r => { release = r; }); writes.push(String(args.line)); return 'ok'; },
      provider: { name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() { /* unused */ },
        async *streamChat(): AsyncGenerator<LLMStreamEvent> { yield { type: 'tool_call', id: 'slow', name: 'Write', args: { line: 'slow' } }; } } }) });
  const run = relay.port.spawn({ goal: 'Make the part.', label: 'member', owner: 'fleet' });
  await entered;
  const refused = await relay.port.relay!.freeze(run.id).then(() => 'let go', (e: unknown) => String(e));
  const sameLeg = relay.current() === run.id;
  release(); await run.done;
  return { refused, sameLeg, writes };
}

const WANT: Record<RelayLiveKind, { title: string; ok(r: Awaited<ReturnType<typeof relayLiveScene>>): boolean }> = {
  'hands-over': { title: 'After two compactions a fresh subagent goes on in the same folder, once the old one and its processes have ended',
    ok: r => r.state === 'done' && r.legs === 2 && !r.overlap && r.told && r.log.at(-1) === 'leg2-1' && r.shipped?.join() === ['base', ...r.log].join() && !r.left && !r.processes },
  'other-process': { title: 'No fresh subagent starts while a process nobody here started stands in the folder, and it is left alone', ok: r => r.state !== 'done' && r.legs === 1 && !r.overlap },
  off: { title: 'With the switch off one subagent goes on compacting in place', ok: r => r.state === 'done' && r.legs === 1 && r.log.length === 5 && !r.left },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SUBAGENT-RELAY-LIVE-TOOL-RUNNING', title: 'No fresh subagent starts while a tool of the old one still runs',
  async run(ctx) { const r = await ownBrain(() => toolRunningScene(ctx.universeRoot)); return /still running/.test(r.refused) && r.sameLeg ? { ok: true as const } : { ok: false as const, reason: 'the old tool was not waited for', diff: JSON.stringify(r) }; } },
  ...(Object.keys(WANT) as RelayLiveKind[]).map(kind => ({
  id: `SUBAGENT-RELAY-LIVE-${kind.toUpperCase()}`, title: WANT[kind].title,
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    const r = await ownBrain(() => relayLiveScene(ctx.universeRoot, kind));
    return WANT[kind].ok(r) ? { ok: true as const } : { ok: false as const, reason: `${kind} did not hold`, diff: JSON.stringify(r).slice(0, 1500) };
  },
}))];
