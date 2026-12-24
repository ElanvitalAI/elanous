// RESIDENCE-NO-STALL: several subagents in one process, each needing slow folder work, never stop each other's event loop.
// Real: runFleetBatch, the subagent driver, its threads, git worktrees and dependencies. Synthetic: the model's words and how slow git is.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createResidenceHands } from '../../../worker/residence-hands.js';
import { codeMemberScene } from './subagent-code-member.js';
import type { SimWorldScenario } from '../types.js';
import { options, slowHost, SLOW_MS } from './subagent-no-stall-hands.js';

const GOALS = ['one', 'two', 'three', 'four'], account = new AsyncLocalStorage<string>();

/** One batch of four subagents · `hands` 0 = the folder work stays on the loop, as before. */
export async function noStallScene(root: string, hands: number, die = false, pollMs = 5, ids = GOALS) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'part'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
  writeFileSync(join(root, 'die'), '');
  const before = process.env.NO_STALL_DIE; if (die) process.env.NO_STALL_DIE = join(root, 'die');
  const store = new WorkerRegistryStore(':memory:'), accounts: (string | undefined)[] = [], folders = new Set<string>();
  let longest = 0, onLoop = 0, last = performance.now();
  const pulse = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
  // Without threads the loop does every checkout in one stretch: a quarter as slow shows it (two engines took 52 s of the test's 60, 12-25).
  const slow = slowHost(false, hands ? SLOW_MS : SLOW_MS / 4);
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      accounts.push(account.getStore()); folders.add(body.cwd);
      return { definition: { name: 'part', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, provider: testFakeLlmProvider, tools: [] };
    }, { ...slow, git: (cwd, args, ms) => { if (args[0] === 'worktree' && args[1] === 'add') onLoop++; return slow.git(cwd, args, ms); } }, { ...options, env: {} }, { read: () => undefined }, hands ? createResidenceHands(hands, new URL('./subagent-no-stall-hands.ts', import.meta.url)) : undefined);
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'no-stall', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await account.run('third', () => runFleetBatch({ goals: ids.map(id => ({ id, goal: `Make ${id}.`, isolationTags: ['verb:make'], files: [id] })),
      kind: 'subagent', params: { repo, workdir, base: 'HEAD' }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(pollMs) }));
    return { longest: Math.round(longest), onLoop, together: result.maxConcurrent, states: result.envelopes.map(e => e.state), said: result.envelopes.map(e => e.summary), accounts, folders: folders.size,
      left: git('worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length - 1 };
  } finally {
    clearInterval(pulse); store.close(); setTestStateRoot(previous ?? null);
    if (before === undefined) delete process.env.NO_STALL_DIE; else process.env.NO_STALL_DIE = before;
  }
}

const judge = (ok: boolean, got: unknown) => (ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(got).slice(0, 1500) });
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-NO-STALL', title: 'Four subagents share one process; slow folder work never holds its event loop, and each keeps its own account and folder',
  async run(ctx) {
    const inline = await noStallScene(join(ctx.universeRoot, 'inline'), 0), got = await noStallScene(join(ctx.universeRoot, 'hands'), 2);
    // Counted, not timed: with threads no checkout runs on the loop. A stall under SLOW_MS was asked of the clock before; on a server with work of its own the loop
    // stood 2.0 s with no checkout on it and the scene was red (four times, 12-24 and 12-25). The inline run shows what the loop looks like when it does the work.
    return judge(inline.onLoop > 0 && inline.longest >= SLOW_MS && got.onLoop === 0 && got.longest < inline.longest && got.together >= 2 && got.folders === 4 && got.accounts.every(a => a === 'third') && got.accounts.length === 4
      && JSON.stringify(got.states) === JSON.stringify(inline.states) && got.left === inline.left, { inline, got });
  },
}, {
  id: 'SUBAGENT-NO-STALL-LATE-COLLECT', title: 'A goal that ended and was cleaned before the batch looked again still reports how it ended',
  async run(ctx) {
    // A clean folder is gone well within half a second; two goals show the late look as well as four.
    const pollMs = 500, two = GOALS.slice(0, 2);
    const inline = await noStallScene(join(ctx.universeRoot, 'inline'), 0, false, pollMs, two), got = await noStallScene(join(ctx.universeRoot, 'hands'), 2, false, pollMs, two);
    const plain = (said: string[]) => said.map(s => s.replace(/[0-9a-f]{7,40}(-[0-9a-f]{3,12})*/g, '#'));
    return judge(JSON.stringify(got.states) === JSON.stringify(inline.states) && JSON.stringify(plain(got.said)) === JSON.stringify(plain(inline.said)), { inline, got });
  },
}, {
  id: 'SUBAGENT-NO-STALL-THREAD-DIES', title: 'A thread that dies fails its own goals by name instead of leaving the batch waiting',
  async run(ctx) {
    const got = await noStallScene(ctx.universeRoot, 2, true);
    return judge(got.states.length === 4 && got.states.every(s => s !== 'done') && got.said.every(s => s.includes('residence hands lost')) && got.accounts.length === 0, got);
  },
}, {
  id: 'SUBAGENT-NO-STALL-PUSH-REPAIR', title: 'A push refused on a thread goes back to the same subagent session, which repairs it',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'opened'), before = process.env.NO_STALL_OPENED; mkdirSync(ctx.universeRoot, { recursive: true }); process.env.NO_STALL_OPENED = file;
    try {
      const got = await codeMemberScene(join(ctx.universeRoot, 'repair'), 'push-red', { hands: createResidenceHands(1, new URL('./subagent-no-stall-hands.ts', import.meta.url)),
        opened: () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []) });
      return judge(got.ok && got.state === 'done', got);
    } finally { if (before === undefined) delete process.env.NO_STALL_OPENED; else process.env.NO_STALL_OPENED = before; }
  },
}];

/** A body on a thread that says blocked asks RUN-DOCTOR once, under the name of its own goal, and the same session gets the answer.
 *  Only its test file runs it: the scene runner is cut after 300 s with a thread inside (main too, 12-23). */
export async function asksDoctorOverAThread(root: string) {
  const file = join(root, 'opened'), before = process.env.NO_STALL_OPENED; mkdirSync(root, { recursive: true }); process.env.NO_STALL_OPENED = file;
  try {
    const asked = { goals: [] as string[], prompts: [] as string[] };
    await codeMemberScene(join(root, 'asks'), 'push-red', { hands: createResidenceHands(1, new URL('./subagent-no-stall-hands.ts', import.meta.url)), opened: () => [] }, asked);
    return judge(JSON.stringify(asked.goals) === '["member"]' && !!asked.prompts[1]?.includes('Read the note of the doctor.'), asked);
  } finally { if (before === undefined) delete process.env.NO_STALL_OPENED; else process.env.NO_STALL_OPENED = before; }
}
