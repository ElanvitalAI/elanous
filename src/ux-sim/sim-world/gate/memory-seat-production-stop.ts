// Production child-harness driver and fleet batch; only the external brain process and host memory are synthetic.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { KNOB } from '../../../kit/resource-facts/cap-knobs.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { bodySeatsEnv, takeBodySeats } from '../../../worker/body-seat.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';

// Exercise the shipped fleet batch command with only its host and occupied ledger synthetic.
export async function cliWait(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'slots');
  mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
  const slots = { ...loadTscRadiusPolicy().slots, dir };
  const ports = fileSlotPorts(slots, () => {}, true);
  // source: src/ux-sim/sim-world/fleet/host-memory-ledger-bodies.ts — an external live holder occupies the synthetic ledger.
  ports.write([{ id: 'occupied', pid: process.pid, kind: 'body:child-harness', gb: 100000, startedAt: Date.now(), owner: 'external' }]);
  const proof = { kind: 'sim', ref: 'gate/ELAN-ASK-RUN-AF4205E5-1E3B-4246-AF78-FB06C508A845-2-REST-OPEN', status: 'new' };
  const contract = { contract: 'goal-contract@1', sim: { device: 'gate', status: 'exists' }, core: [{ id: 'C1', claim: 'A result', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Existing results', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Run the goal', proof }] };
  const goals = join(root, 'goals.json');
  writeFileSync(goals, JSON.stringify([{ id: 'G', goal: 'Return a short answer.', contract, indivisible: true }]));
  const source = resolve(import.meta.dir, '../../../cli/fleet-cli.ts'), cwd = resolve(import.meta.dir, '../../../..');
  // source: src/worker/fixtures/fleet-batch-policy.ts — synthetic host with capacity independent of the real machine.
  const script = `import {Command} from 'commander'; import {registerFleetCommands} from ${JSON.stringify(source)}; const p=new Command(); registerFleetCommands(p,{hostname:'sim',totalRamMb:65536,freeRamMb:65536,cpus:32,load1:0}); await p.parseAsync(['node','eln','fleet','batch','--kind','subagent','--no-decompose','--repo',${JSON.stringify(repo)},'--goals-file',${JSON.stringify(goals)},'--json']);`;
  const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TSC_SLOT_DIR: dir,
    ELANOUS_BODY_SEATS: JSON.stringify({ subagent: 3, check: 14 }), ELANOUS_UNIVERSE_HEAD_SHA: git('rev-parse', 'HEAD') };
  const child = spawnElanous([script], { bin: '-e', cwd, env, stateDir: join(root, 'state'), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', waiting = false, timedOut = false;
  if (!child.stdout || !child.stderr) throw new Error('CLI output pipes are unavailable');
  child.stdout.on('data', data => { stdout += String(data); if (stdout.includes('batch stopped while waiting for a memory seat')) child.kill('SIGKILL'); });
  child.stderr.on('data', data => { stderr += String(data); if (!waiting && stderr.includes('[waiting] G · memory seat:')) { waiting = true; child.kill('SIGTERM'); } });
  // source: src/worker/fleet-child-harness.test.ts — bound startup if the command never reaches its wait.
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
  try {
    await new Promise<void>((done, fail) => { child.once('error', fail); child.once('close', () => done()); });
    let state = 'no-output';
    try { state = JSON.parse(stdout).envelopes[0].state; } catch { /* an incomplete output is not a stopped result */ }
    return [waiting, state, timedOut, ports.read().map(row => row.owner)];
  } finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
}

// Enter through the fleet CLI, with an HQ receipt and only the external brain process replaced.
export async function cliForcedStop(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'slots'), marker = join(root, 'ready'), exit = join(root, 'exit');
  mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
  const proof = { kind: 'sim', ref: 'gate/ELAN-ASK-RUN-AF4205E5-1E3B-4246-AF78-FB06C508A845-2-REST-OPEN', status: 'new' };
  const contract = { contract: 'goal-contract@1', sim: { device: 'gate', status: 'exists' }, core: [{ id: 'C1', claim: 'A result', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Existing results', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Run the goal', proof }] };
  const goal = JSON.stringify([{ id: 'G', goal: 'Return a short answer.', contract, indivisible: true, brainReceipt: 'sim-receipt', brainEnv: { ELANOUS_LLM_MODEL: 'sim' } }]);
  const cli = resolve(import.meta.dir, '../../../cli/fleet-cli.ts'), driver = resolve(import.meta.dir, '../../../worker/fleet-child-harness.ts');
  const brain = `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`;
  const script = `import {Command} from 'commander'; import {registerFleetCommands} from ${JSON.stringify(cli)}; import {realChildHarnessHost} from ${JSON.stringify(driver)}; import {writeFileSync} from 'node:fs'; const start=realChildHarnessHost.start; realChildHarnessHost.start=(argv,cwd,env)=>{ const c=start([process.execPath,'-e',${JSON.stringify(brain)}],cwd,env); c.once('exit',(_code,signal)=>writeFileSync(${JSON.stringify(exit)},String(signal))); return c; }; const p=new Command(); registerFleetCommands(p,{hostname:'sim',totalRamMb:65536,freeRamMb:65536,cpus:32,load1:0}); await p.parseAsync(['node','eln','fleet','batch','--kind','child-harness','--no-decompose','--local-only','--repo',${JSON.stringify(repo)},'--goals-file','-','--json']);`;
  const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TSC_SLOT_DIR: dir,
    ELANOUS_BODY_SEATS: JSON.stringify({ 'child-harness': 3, check: 14 }), ELANOUS_UNIVERSE_HEAD_SHA: git('rev-parse', 'HEAD'),
    ELANOUS_FLEET_BATCH_DISPATCHED: '1', ELANOUS_FLEET_BATCH_DISPATCH_RUN: 'sim-forced-stop' };
  const child = spawnElanous([script], { bin: '-e', cwd: resolve(import.meta.dir, '../../../..'), env, stateDir: join(root, 'state'), stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin!.end(goal);
  let stdout = '', stderr = '', held = false, sent = false;
  child.stdout!.on('data', data => { stdout += String(data); });
  child.stderr!.on('data', data => { stderr += String(data); });
  const done = new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('close', () => resolve()); });
  // source: src/worker/fleet-child-harness.test.ts — bound startup and cleanup if the CLI fails before the child is ready.
  const deadline = Date.now() + 30_000;
  try {
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null && !sent) {
      if (existsSync(marker) && existsSync(join(dir, 'ledger.json'))) {
        const pid = Number(readFileSync(marker, 'utf8'));
        const rows = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { group?: number }[];
        held = rows.some(row => row.group === pid);
        if (held) { child.kill('SIGINT'); sent = true; }
      }
      // Let the actual CLI and child process advance before observing their ledger again.
      await Bun.sleep(20);
    }
    if (!sent) throw new Error(`CLI did not reach a held body: ${stderr} ${stdout}`);
    // source: graphs/policies/process-terminate.yaml — fleet shutdown has a bounded grace period.
    const timeout = setTimeout(() => child.kill('SIGKILL'), 65_000);
    try { await done; } finally { clearTimeout(timeout); }
    let state = 'no-output';
    try { state = JSON.parse(stdout).envelopes[0].state; } catch { /* incomplete output is not a stopped result */ }
    const rows = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as unknown[];
    return [state, held, existsSync(exit) ? readFileSync(exit, 'utf8') : 'no-exit', rows.length];
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (existsSync(marker)) { try { process.kill(-Number(readFileSync(marker, 'utf8')), 'SIGKILL'); } catch { /* already gone */ } }
  }
}

export async function productionStop(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), marker = join(root, 'ready'), slotDir = join(root, 'slots');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
  const policy = loadTscRadiusPolicy(), slots = { ...policy.slots, dir: slotDir };
  const ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 28, availableGb: 28 }) };
  const env = bodySeatsEnv('sim', () => ({ guardian: { capacity: { [KNOB.memorySeats]: 1 } } }));
  const seats = takeBodySeats(env, { slots, ports, knobs: () => undefined });
  if (!seats) throw new Error('memory seats were not enabled');
  const store = new WorkerRegistryStore(':memory:'), base = loadWorkerFleetPolicy();
  // source: src/worker/fleet-child-harness.test.ts — substitute only the external runtime; it ignores SIGTERM to exercise SIGKILL.
  const script = `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`;
  const driverPolicy = { ...base.drivers['child-harness']!, defaultRuntime: 'sh', runtimes: { sh: ['node', '-e', script, '{goal}'] }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage' };
  let child: ChildProcess | undefined, signal: string | null | undefined, held = false;
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, start: (...args) => {
    child = realChildHarnessHost.start(...args);
    child.once('exit', (_code, endedBy) => { signal = endedBy; });
    return child;
  } }, { salvagePushPolicy: null, afterDone: null,
    // source: graphs/policies/process-terminate.yaml — shorten only the simulation's SIGTERM grace.
    stopGraceMs: 100 });
  const fleet = createWorkerFleet({ store, drivers: [driver], policy: { ...base, drivers: { ...base.drivers, 'child-harness': driverPolicy } } });
  const sha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const facts = currentElanWorkdirFacts({ run: 'sim', repo, base: { ref: sha, sha }, worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage' });
  const workdir = resolveElanWorkdirContract({ ...facts, universe: 'test', stateRoot: root, configDir: root, stateDirSource: 'explicit' }, loadElanWorkdirPolicy());
  const controller = new AbortController();
  // source: src/worker/fleet-child-harness.test.ts — bound the fake-runtime startup rather than wait forever on a failed spawn.
  const deadline = Date.now() + 10_000;
  try {
    const result = await runFleetBatch({ goals: [{ id: 'a', goal: 'work until interrupted' }], kind: 'child-harness', owner: 'sim', params: { repo, workdir }, fleet,
      host: { hostname: 'sim', totalRamMb: 28 * 1024, freeRamMb: 28 * 1024, cpus: 32, load1: 0 }, hqHost: null, byHost: {},
      policy: { ...loadFleetBatchPolicy(), room: undefined, dominantPhaseCutMin: undefined }, bodySeats: seats, signal: controller.signal,
      sleep: async () => {
        if (existsSync(marker) && child?.pid) {
          const rows = JSON.parse(readFileSync(join(slotDir, 'ledger.json'), 'utf8')) as { group?: number }[];
          held ||= rows.some(row => row.group === child!.pid);
          if (held) controller.abort('simulated early termination');
        }
        if (Date.now() >= deadline) controller.abort('startup deadline');
        // Let the real child start and write its ready marker before polling again.
        await Bun.sleep(20);
      },
    });
    const rows = JSON.parse(readFileSync(join(slotDir, 'ledger.json'), 'utf8')) as unknown[];
    return [result.envelopes[0]?.state, held, signal, rows.length];
  } finally {
    if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ } }
    store.close();
  }
}
