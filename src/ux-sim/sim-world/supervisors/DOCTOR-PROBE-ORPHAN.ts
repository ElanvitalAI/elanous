import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'doctor-probe-orphan');
  const incident = loadIncidentPolicy().policy!;
  const blocked = casePath(root, incident.domain) + incident.ledgerBackupSuffixes![0];
  mkdirSync(dirname(blocked), { recursive: true });
  execFileSync('mkfifo', [blocked], { timeout: 5000 });
  // Select only the real probe process for this isolated universe, not unrelated processes.
  const children = () => execFileSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 5000 })
    .split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(row => row && row[2]!.includes(root) && row[2]!.includes('job_kind_zero_success'))
    .map(row => Number(row![1]));
  try {
    const config = loadDoctor();
    const timeout = 1000; // Fixture budget: enough time for the real child to enter the blocked read.
    const bounded = { ...config, policy: { ...config.policy, probe_limits: { job_kind_zero_success: { timeout_ms: timeout, ttl_min: 1 } } } };
    const io = { idle: async () => ({ idleWithWork: [], stalledHolders: [] }), env: { NODE_ENV: 'test' as const, LAND_TRAIN_QUEUE: '' } };
    const now = Date.parse('2026-12-14T00:16:00Z');
    // E1: instrument only the actual probe subprocess, keeping the shipped observe/spawn path.
    // The preload installs a TERM handler before the product enters the blocked FIFO open.
    const edgeRoot = join(ctx.universeRoot, 'doctor-term-edge');
    const edgeBlocked = casePath(edgeRoot, incident.domain) + incident.ledgerBackupSuffixes![0];
    const ready = join(edgeRoot, 'term-ready');
    mkdirSync(dirname(edgeBlocked), { recursive: true });
    execFileSync('mkfifo', [edgeBlocked], { timeout: 5000 });
    const spawn = Bun.spawn;
    let edgeChild: ReturnType<typeof Bun.spawn> | undefined;
    try {
      Bun.spawn = ((cmd: string[], options: any) => {
        if (Array.isArray(cmd) && cmd[2] === 'job_kind_zero_success' && cmd[3] === edgeRoot) {
          edgeChild = spawn([cmd[0]!, '--preload', join(import.meta.dir, 'doctor-probe-term-preload.ts'), ...cmd.slice(1)], {
            ...options, env: { ...options.env, DOCTOR_TERM_READY: ready },
          });
          return edgeChild;
        }
        return spawn(cmd, options);
      }) as typeof Bun.spawn;
      const edgeFacts = await observe(edgeRoot, now, bounded, io);
      if (edgeFacts.probes?.job_kind_zero_success?.error !== `Error: timed out after ${timeout} ms`)
        return fail('term-probe-must-time-out', edgeFacts.probes?.job_kind_zero_success);
      if (!edgeChild || !existsSync(ready) || Number(readFileSync(ready, 'utf8')) !== edgeChild.pid)
        return fail('term-handler-not-installed-in-real-probe', { pid: edgeChild?.pid, ready: existsSync(ready) });
      for (let i = 0; i < 40 && edgeChild.signalCode === null; i++) await Bun.sleep(50);
      if (edgeChild.signalCode !== 'SIGKILL') return fail('term-probe-not-killed-by-sigkill', { signal: edgeChild.signalCode, pid: edgeChild.pid });
      const remaining = execFileSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 5000 })
        .split('\n').filter(line => line.includes(edgeRoot));
      if (remaining.length) return fail('term-probe-root-process-remains', remaining);
    } finally {
      Bun.spawn = spawn;
      if (edgeChild && edgeChild.signalCode === null && edgeChild.exitCode === null) { try { edgeChild.kill('SIGKILL'); } catch { /* already exited */ } }
      try { unlinkSync(edgeBlocked); } catch { /* already removed */ }
    }
    const pending = observe(root, now, bounded, io);
    let sawRealChild = false;
    for (let i = 0; i < 20 && !sawRealChild; i++) {
      sawRealChild = children().length > 0;
      if (!sawRealChild) await Bun.sleep(25);
    }
    const facts = await pending;
    if (!sawRealChild) return fail('real-doctor-probe-was-not-observed', {});
    if (facts.metrics.job_kind_zero_success !== null || facts.metrics.idle_with_work !== 0
      || facts.probes?.job_kind_zero_success?.ok !== false
      || facts.probes.job_kind_zero_success.error !== `Error: timed out after ${timeout} ms`) return fail('timeout-must-be-unmeasured', facts.probes?.job_kind_zero_success);
    for (let i = 0; i < 40 && children().length; i++) await Bun.sleep(50);
    // U1: check all commands carrying this isolated root, not only the named probe.
    const rootProcesses = execFileSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 5000 })
      .split('\n').filter(line => line.includes(root));
    if (rootProcesses.length) return fail('timed-out-probe-root-process-remains', rootProcesses);
    const left = children();
    if (left.length) return fail('timed-out-probe-child-remains', { count: left.length });
    unlinkSync(blocked);
    const recovered = await observe(root, now + MINUTE, config, io);
    if (recovered.metrics.job_kind_zero_success !== 0 || recovered.probes?.job_kind_zero_success?.ok !== true)
      return fail('probe-must-recover-after-block-is-removed', recovered.probes?.job_kind_zero_success);
    ctx.recorder.event('doctor-probe-timeout', { remainingChildren: 0, recovered: true });
    return { ok: true };
  } finally {
    for (const pid of children()) { try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ } }
    try { unlinkSync(blocked); } catch { /* already removed */ }
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'DOCTOR-PROBE-ORPHAN', title: 'A timed-out doctor probe leaves no child and recovers on the next reading', run }];
