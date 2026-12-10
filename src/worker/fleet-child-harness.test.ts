import { processTreeRssBytes } from '../platform/process-tree-probe.js';
// The capsule's salvage lists only its own commits — even when the repo's remote-tracking refs are stale (22:20 measure:
// `rev-list HEAD --not --remotes` patched 6~7 default-branch commits as the capsule's). Real git in a temp repo.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { loadWorkerFleetPolicy } from './fleet.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from './fleet-child-harness.js';
import type { FleetDriverPolicy } from './fleet.js';

test('process tree RSS includes descendants, excludes siblings and preserves missing root', () => {
  const snapshot = '  30 20 300\n 10 1 100\n 20 10 200\n 40 1 400\n';
  expect(processTreeRssBytes(10, snapshot)).toBe(600 * 1024);
  expect(processTreeRssBytes(99, snapshot)).toBeNull();
});

test('graph result exposes its verified output PR, not a reference in detail', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-output-pr-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['sh', '-c', `echo '{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42","detail":"reference https://github.com/o/r/pull/99"}'`, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null,
    });
    const s = await d.spawn({ goal: 'change', owner: 'test', params: { repo } }, policy, () => {});
    await d.cleanup!(s.ref, policy);
    expect((await d.collect(s.ref, policy, 'done')).result).toMatchObject({ ok: true, outputPr: `${repo}#42` });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('graph child receives the policy verify_how in its goal file', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-brief-'));
  let goal = '';
  let parentRunId: string | undefined;
  let childSeat: string | undefined;
  let childBase: string | undefined;
  const base = loadWorkerFleetPolicy();
  const policy = { ...base, brief: { verifyHow: 'custom child verify' } };
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (argv, _cwd, env) => {
        parentRunId = env.ELANOUS_PARENT_RUN_ID;
        childSeat = env.ELANOUS_HARNESS_SEAT;
        childBase = argv[argv.indexOf('--base') + 1];
        goal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const original = 'fix it\ncause: preserve this exact line\nbody\n';
    await driver.spawn({ goal: original, owner: 'test', params: { repo, askRunId: 'ask-parent-123', base: 'feature/base', seat: 'OP' } }, policy.drivers['child-harness']!, () => {}, policy);
    expect(goal.startsWith(original)).toBe(true);
    expect(goal).toContain(policy.brief.verifyHow);
    expect(parentRunId).toBe('ask-parent-123');
    expect(childSeat).toBe('OP');
    expect(childBase).toBe('feature/base');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

async function launchFleetAsk(original: string) {
  const repo = mkdtempSync(join(tmpdir(), 'child-brief-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'requested base');
    git(repo, 'branch', 'feature/base');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'default HEAD');
    const expectedBaseSha = git(repo, 'rev-parse', 'feature/base').trim();
    const base = loadWorkerFleetPolicy();
    const policy = { ...base, brief: { verifyHow: 'custom child verify' } };
    let launch: { goal: string; parentRunId?: string; childSeat?: string; childBase?: string; baseSha: string } | undefined;
    let verificationRange: string | undefined;
    const driver = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      git: (cwd, args) => {
        if (args[0] === 'rev-list' && args[1] === '--parents') verificationRange = args[2];
        return git(cwd, ...args);
      },
      start: (argv, cwd, env) => {
        launch = {
          parentRunId: env.ELANOUS_PARENT_RUN_ID,
          childSeat: env.ELANOUS_HARNESS_SEAT,
          childBase: argv[argv.indexOf('--base') + 1],
          goal: readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8'),
          baseSha: git(cwd, 'rev-parse', 'HEAD').trim(),
        };
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const driverPolicy = policy.drivers['child-harness']!;
    const { ref } = await driver.spawn({ goal: original, owner: 'test', params: { repo, askRunId: 'ask-parent-123', base: 'feature/base', seat: 'OP' } }, driverPolicy, () => {}, policy);
    await driver.cleanup!(ref, driverPolicy);
    return { ...launch!, expectedBaseSha, verifyHow: policy.brief.verifyHow, verificationRange };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

test('fleet ask uses the explicit base for both graph argv and capsule verification', async () => {
  const ask = await launchFleetAsk('fix it');
  expect(ask.childBase).toBe('feature/base');
  expect(ask.baseSha).toBe(ask.expectedBaseSha);
  expect(ask.verificationRange).toBe(`${ask.expectedBaseSha}..HEAD`);
  expect(ask.parentRunId).toBe('ask-parent-123');
  expect(ask.childSeat).toBe('OP');
});

const verifyBlock = (body: string) => `<!-- verify_how -->\n${body}\n<!-- /verify_how -->`;

test.each([
  ['no markers', 'fix it\ncause: preserve this exact line\nbody\n'],
  ['stray opener', 'fix it\n<!-- verify_how -->'],
  ['blank block', verifyBlock('   ')],
  ['duplicate blocks', `${verifyBlock('first')}\n\n${verifyBlock('second')}`],
  ['nested markers', verifyBlock(verifyBlock('nested'))],
  ['inline marker pair', 'mention <!-- verify_how --> and <!-- /verify_how --> here'],
  ['valid block followed by a lone opener', `${verifyBlock('Run the focused tests.')}\n<!-- verify_how -->\n`],
  ['valid block followed by a lone closer', `${verifyBlock('Run the focused tests.')}\n<!-- /verify_how -->\n`],
  ['valid block followed by an inline marker pair', `${verifyBlock('Run the focused tests.')}\nmention <!-- verify_how --> and <!-- /verify_how --> here\n`],
])('fleet ask appends guidance and preserves the goal with %s', async (_name, original) => {
  const ask = await launchFleetAsk(original);
  expect(ask.goal).toBe(`${original}\n\n${verifyBlock(ask.verifyHow)}\n`);
});

test('fleet ask preserves a goal with one non-empty verify_how block', async () => {
  const original = `fix it\n\n${verifyBlock('Run the focused tests.')}\n`;
  const ask = await launchFleetAsk(original);
  expect(ask.goal).toBe(`${original}\n`);
});

test('stale remotes: salvage patches = the capsule commits only (2), not the default-branch commits after the stale ref', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-salvage-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'remote-known');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); // the remote ref stops here (stale)
    for (let i = 1; i <= 6; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `main-newer-${i}`);
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-1 && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-2 && echo "{goal}" && echo CHILD_HARNESS_END done https://github.com/o/r/pull/42002'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true }); // done names its PR (CHILD-HARNESS-DONE-NEEDS-ARTIFACT)
    const s = await d.spawn({ goal: 'two-commits https://github.com/o/r/pull/42002', owner: 'test', params: { repo } }, policy, () => {});
    const c = await d.cleanup!(s.ref, policy);
    const patches = c.salvaged.filter((f) => f.endsWith('.patch'));
    expect(patches.length).toBe(2);
    expect(c.removed.length).toBe(1);
    expect(existsSync(join(repo, '.worktrees', 'capsule', s.ref))).toBe(false);
    expect(readdirSync(join(repo, '.worktrees', 'capsule-salvage', s.ref)).filter((f) => f.endsWith('.patch')).length).toBe(2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE 12-09): the batch's brain receipt rides the capsule child's env — exactly the
// brain that answered the one-tool ping, overriding whatever brain the parent's env carried (12-09: the default/exhausted one).
test('capsule child rides the brain receipt env (model ⊕ provider), not the parent env brain', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-brain-'));
  const seen: Array<Record<string, string | undefined>> = [];
  const base = loadWorkerFleetPolicy();
  const prevModel = process.env.ELANOUS_LLM_MODEL;
  process.env.ELANOUS_LLM_MODEL = 'gpt-6.1-sol';
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (_argv, _cwd, env) => {
        seen.push({ model: env.ELANOUS_LLM_MODEL, provider: env.ELANOUS_LLM_PROVIDER });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const pol = base.drivers['child-harness']!;
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, brainEnv: { ELANOUS_LLM_MODEL: 'agy:claude-opus-5-5' }, brainReceipt: 'brain-x' } }, pol, () => {}, base);
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, brainEnv: { ELANOUS_LLM_MODEL: 'gpt-6.1-terra', ELANOUS_LLM_PROVIDER: 'openai-codex' } } }, pol, () => {}, base);
    expect(seen).toEqual([{ model: 'agy:claude-opus-5-5', provider: undefined }, { model: 'gpt-6.1-terra', provider: 'openai-codex' }]);
  } finally {
    if (prevModel === undefined) delete process.env.ELANOUS_LLM_MODEL; else process.env.ELANOUS_LLM_MODEL = prevModel;
    rmSync(repo, { recursive: true, force: true });
  }
});
