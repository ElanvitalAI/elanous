// BODY-TYPES-ELSEWHERE: no compiler starts in the folder of a subagent, whoever asks for it, and its work still leaves through every other check.
// The batch, the driver, the shell tool, git, the push check and scripts/ci-typecheck-changed.ts are real; only the model's reply is synthetic.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createWorkerFleet, loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const REAL = join(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts'), CHECK = 'bun run scripts/ci-typecheck-changed.ts --local';
const TOOLS = join(import.meta.dir, '../../../../node_modules');
/** The compiler ran and named the wrong line. */
const found = (text: string) => /src\/part\.ts.*error.*TS2322/.test(text.replace(/\x1b\[[0-9;]*m/g, ''));
/** The compiler's queue and caches in the scene's own folder. */
const own = (root: string) => ({ ...process.env, ELANOUS_TSC_SLOT_DIR: join(root, 'slots'), ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base'), ELANOUS_TSC_CACHE_DIR: '', ELANOUS_IMPORT_SCAN_CACHE: '0' });
const said = (text: string) => text.includes('NOT MEASURED HERE');

export function fixture(root: string, rule: 'green' | 'red') {
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), asked = join(root, 'asked');
  for (const d of ['src', 'scripts/ratchets', 'test']) mkdirSync(join(repo, d), { recursive: true });
  const put = (f: string, text: string) => writeFileSync(join(repo, f), text);
  put('src/part.ts', 'export const part = 1;\n');
  // What the real check needs to give a verdict: a config, and the installed compiler where the checkout is a check host's or a person's.
  put('tsconfig.json', JSON.stringify({ compilerOptions: { noEmit: true, strict: true, skipLibCheck: true, module: 'ESNext', moduleResolution: 'bundler', target: 'ESNext', types: [] }, include: ['src'] }));
  put('.gitignore', 'node_modules\n');
  put('src/part.test.ts', `import { expect, test } from 'bun:test'; test('part', () => { expect(1).toBe(1); });\n`);
  // The checkout's script is the real one, behind a line that notes who asked.
  put('scripts/ci-typecheck-changed.ts', `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(asked)}, 'x');\nprocess.exit(Bun.spawnSync(['bun', ${JSON.stringify(REAL)}, ...process.argv.slice(2)], { stdio: ['ignore', 'inherit', 'inherit'] }).exitCode ?? 1);\n`);
  put('scripts/ci-isolation-hardcode-gate.ts', `process.exit(${rule === 'red' ? 1 : 0});\n`);
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) put(f, `import { test } from 'bun:test'; test('ok', () => {});\n`);
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  git(repo, ['init', '-q', '--bare', remote]); git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  return { git, repo, remote, asked, put };
}

/** The check host: the commit that was handed over, in a checkout of its own, through the real light check before landing. */
function checkHost(root: string, git: ChildHarnessHost['git'], repo: string, branch: string, asked: string) {
  const at = join(root, 'check-host'), before = readFileSync(asked, 'utf8').length;
  git(root, ['clone', '-q', '-b', branch, repo, at]);
  symlinkSync(TOOLS, join(at, 'node_modules'));
  const run = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: at, encoding: 'utf8', timeout: 120_000, env: own(root) }), out = run.stdout;
  const receipt = JSON.parse(/__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out)![1]!) as { failure: string | null };
  return { times: readFileSync(asked, 'utf8').length - before, failure: receipt.failure, found: found(run.stdout + run.stderr), out: (run.stdout + run.stderr).slice(-900) };
}

/** A child harness that ends with unfinished work in its folder: the fleet saves it as a draft. */
async function save(root: string) {
  const { git, repo, remote, asked } = fixture(root, 'green'), policy = loadWorkerFleetPolicy().drivers['child-harness']!, salvage = loadSalvagePushPolicy(workerFleetPolicyPath())!;
  const runtime = Object.keys(policy.runtimes).find(key => policy.runtimes[key]?.[1] === 'agent')!; let drafts = 0;
  const driver = createChildHarnessFleetDriver({ git, rssBytes: () => null, prExists: () => false, openDraftPr: () => `https://example.invalid/repo/pull/${++drafts}`,
    start: (_argv, cwd) => spawn(process.execPath, ['-e', `await Bun.write('src/part.ts', 'export const half: number = "text";'); console.log(JSON.stringify({ sessionId: 'sim', reply: 'CHILD_HARNESS_END done staged locally' }));`], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }) },
    { afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null, salvagePushPolicy: salvage });
  const { ref } = await driver.spawn({ owner: 'sim', budget: JSON.stringify({ turns: 1 }), goal: 'half', params: { repo, runtime } }, policy, () => {});
  await driver.cleanup!(ref, policy);
  const saved = git(remote, ['for-each-ref', '--format=%(refname)', 'refs/heads']).includes(salvage.branchPrefix + ref);
  return { saved, drafts, asked: existsSync(asked), why: driver.end(ref)!.reason.slice(-400) };
}

async function body(root: string, rule: 'green' | 'red') {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const { git, repo, asked, put } = fixture(root, rule);
  const store = new WorkerRegistryStore(':memory:'); let shell = '';
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), at => ({
      definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
      provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
        // The change has a type error on purpose: the check host is the one to find it.
        shell ||= JSON.stringify(await buildCliAgentTools(undefined, undefined, at.cwd).dispatch('Bash', { command: `echo 'export const wrong: number = "text";' >> src/part.ts; ${CHECK}; echo "answer=$?"; git worktree add -q --detach inner HEAD && (cd inner && ${CHECK}; echo "inner=$?"); git worktree remove --force inner` })) || 'no output';
        yield* testFakeLlmProvider.streamChat!(...args);
      } },
    }), { ...realChildHarnessHost, git, prExists: () => true }, { rulesGatePolicy: null, afterDone: null, interruptionPoll: async () => null, env: { ...process.env, ELANOUS_CAPSULE_SHIP: 'hq' } }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'types', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const { state, summary = '' } = result.envelopes[0]!;
    const branches = git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').filter(b => b !== 'main');
    const checks = existsSync(asked) ? readFileSync(asked, 'utf8').length : 0;
    const landing = branches[0] ? checkHost(root, git, repo, branches[0], asked) : null;
    // The same command in a folder that is no body's: there it is a real check.
    git(repo, ['switch', '-qc', 'person']); put('src/part.ts', 'export const part: number = "text";\n'); git(repo, ['commit', '-qam', 'person']);
    symlinkSync(TOOLS, join(repo, 'node_modules'));
    const person = spawnSync('sh', ['-c', CHECK], { cwd: repo, encoding: 'utf8', timeout: 60_000, env: own(root) });
    return { shell: /NOT MEASURED HERE.*answer=0.*NOT MEASURED HERE.*inner=0/s.test(shell), state, handed: branches.length, checks, landing, person: [said(person.stdout + person.stderr), person.status !== 0, found(person.stdout + person.stderr)], personOut: (person.stdout + person.stderr).slice(-900), summary: summary.slice(-600), out: shell.slice(-600) };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-TYPES-ELSEWHERE',
  title: 'A subagent starts no compiler in its folder; its commit, and unfinished work that is saved, leave without one',
  run: ctx => ownBrain(async () => {
    const green = await body(join(ctx.universeRoot, 'green'), 'green'), red = await body(join(ctx.universeRoot, 'red'), 'red'), half = await save(join(ctx.universeRoot, 'half'));
    ctx.recorder.event('body-types-elsewhere', { green, red, half });
    const seen = (r: typeof green) => ({ shell: r.shell, done: r.state === 'done', handed: r.handed, checks: r.checks, landing: r.landing && { times: r.landing.times, failure: r.landing.failure, found: r.landing.found }, person: r.person });
    const got = { green: seen(green), red: seen(red), half: [half.saved, half.drafts, half.asked] };
    // checks 2 = the ones the model asked for, in its folder and in a checkout it made there; the hand-over asked for none.
    const want = { green: { shell: true, done: true, handed: 1, checks: 2, landing: { times: 1, failure: 'changed-tsc', found: true }, person: [false, true, true] }, red: { shell: true, done: false, handed: 0, checks: 2, landing: null, person: [false, true, true] }, half: [true, 1, false] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a compiler started in the folder of a subagent, or its work did not leave through the other checks', diff: JSON.stringify({ got, want, green, red, half }) };
  }),
}];
