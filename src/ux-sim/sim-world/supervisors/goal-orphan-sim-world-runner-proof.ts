import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { parsePs, planReap, orphanMinAgeMs } from '../../../kit/reap/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48530-PROOF',
  title: 'Runner parent death, policy wall cap, and guardian orphan recognition',
  async run(ctx) {
    const policy = parse(readFileSync('graphs/policies/simkit.yaml', 'utf8')).run;
    const runner = resolve('scripts/sim-world-runner.ts');
    // The real entry point is held in a network probe by a preload that never settles.
    // Its immediate parent is killed without running exit handlers.
    const preload = resolve(ctx.universeRoot, `orphan-preload-${process.pid}.ts`);
    const env = { ...process.env, ELANOUS_SIM_WORLD_STATE_ROOT: ctx.universeRoot, ELANOUS_SIM_WORLD_ID: 'supervisors',
      ELANOUS_SIM_WORLD_SCENARIO: 'unused', ELANOUS_SIM_WORLD_OS_SANDBOXED: '1', ELANOUS_SIM_WORLD_NETWORK_PROBE: '1',
      ELANOUS_SIM_WORLD_KERNEL_REQUEST: '', ELANOUS_SIM_WORLD_PARENT_PID: String(process.pid) };
    const hold = 'globalThis.fetch = () => new Promise(() => {}); setInterval(() => {}, 1000);';
    await Bun.write(preload, hold + `
      require('node:child_process').execFileSync('ps', ['-ww', '-o', 'pid=,ppid=,pgid=,etime=,pcpu=,command=', '-p',
        process.pid + ',' + process.ppid], { stdio: 'inherit', timeout: ${policy.orphan_proof_start_ms} });`);
    // A real Linux subreaper adopts the child before it enters the runner. Keep the adopter alive.
    let earlyExit = true;
    let adoptedCandidate = true;
    if (process.platform === 'linux') {
      const adoption = spawnSync('python3', ['-c', `
import ctypes, os, sys, time, signal
assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0  # PR_SET_CHILD_SUBREAPER
adopter = os.getpid()
assert adopter > 1
parent = os.fork()
if parent == 0:
    os.environ['ELANOUS_SIM_WORLD_PARENT_PID'] = str(os.getpid())
    if os.fork(): os._exit(0)
    while os.getppid() != adopter: time.sleep(0.01)
    signal.setitimer(signal.ITIMER_REAL, ${policy.orphan_proof_wait_ms - policy.orphan_watch_ms} / 1000)
    os.execv(sys.argv[1], sys.argv[1:] + ['--sim-launcher-pid=' + os.environ['ELANOUS_SIM_WORLD_PARENT_PID']])
os.waitpid(parent, 0)
pid, status = os.wait()
sys.exit(0 if os.waitstatus_to_exitcode(status) == 2 else 1)
`, process.execPath, '--preload', preload, runner], { env, timeout: policy.orphan_proof_wait_ms, encoding: 'utf8' });
      earlyExit = adoption.status === 0;
      // Keep the live snapshot's command and relationships. Advance only the runner's age.
      const snapshot = parsePs(adoption.stdout ?? '');
      const child = snapshot.find(p => p.command.includes('--sim-launcher-pid=') && snapshot.some(a => a.pid === p.ppid && a.pid > 1));
      adoptedCandidate = !!child && planReap(snapshot.map(p => p === child ? { ...p, ageMs: orphanMinAgeMs } : p), [], Date.now())
        .some(c => c.pid === child.pid);
    }
    // Inject one failed OS observation in each real watchdog, then restore the native operation.
    const fault = `{
      const linux = process.platform === 'linux';
      const api = linux ? require('node:fs') : require('node:child_process');
      const key = linux ? 'readFileSync' : 'execFileSync';
      const original = api[key];
      api[key] = (...args) => {
        if (linux ? !String(args[0]).startsWith('/proc/') : args[0] !== 'ps') return original(...args);
        api[key] = original;
        require('node:fs').writeFileSync(process.env.FAULT_MARKER, 'injected');
        throw new Error('transient observation failure');
      };
    }`;
    await Bun.write(preload, hold + `
      const cp = require('node:child_process');
      const original = cp.spawn;
      cp.spawn = (exe, args, opts) => {
        if (exe === process.execPath && args[0] === '-e') args[1] = (process.env.STALL_PS
          ? "Object.defineProperty(process, 'platform', { value: 'darwin' });"
          : ${JSON.stringify(fault)}) + args[1];
        return original(exe, args, opts);
      };`);
    const marker = preload + '.fault';
    const script = `const c = Bun.spawn([process.execPath, '--preload', ${JSON.stringify(preload)}, ${JSON.stringify(runner)}], {env:{...process.env,ELANOUS_SIM_WORLD_PARENT_PID:String(process.pid)},stdout:'ignore',stderr:'ignore'}); console.log(c.pid); setInterval(()=>{},1000);`;
    const parent = spawn(process.execPath, ['-e', script], { env: { ...env, FAULT_MARKER: marker }, stdio: ['ignore', 'pipe', 'ignore'] });
    let pid = 0;
    try {
      const line = await new Promise<string>((done, reject) => {
        const timer = setTimeout(() => reject(new Error('parent did not start runner')), policy.orphan_proof_wait_ms);
        parent.stdout.once('data', data => { clearTimeout(timer); done(String(data)); });
        parent.once('error', reject);
      });
      pid = Number(line.trim());
      // Allow the entry point to arm its watch before abruptly killing the parent.
      const ready = Date.now() + policy.orphan_proof_wait_ms;
      while (!existsSync(marker) && Date.now() < ready) await Bun.sleep(policy.orphan_watch_ms);
      if (!existsSync(marker)) return { ok: false, diff: 'watchdog fault was not injected' };
      const before = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
      if (before.status !== 0 || before.stdout.trim().startsWith('Z')) return { ok: false, diff: 'runner died before parent' };
      parent.kill('SIGKILL');
      const deadline = Date.now() + policy.orphan_proof_wait_ms;
      let gone = false;
      while (Date.now() < deadline) {
        const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
        if (ps.status !== 0 || ps.stdout.trim().startsWith('Z')) { gone = true; break; }
        await Bun.sleep(policy.orphan_watch_ms);
      }
      const candidates = planReap([{ pid, ppid: 1, pgid: pid, ageMs: orphanMinAgeMs, cpu: 145, command: `bun ${runner}` }], [], Date.now());
      // Copy the real entry point into an isolated policy root. The only changed input
      // is a short wall budget; the live runner and a busy scene are unmodified.
      const isolated = resolve(ctx.universeRoot, `wall-${process.pid}`);
      mkdirSync(resolve(isolated, 'scripts'), { recursive: true });
      mkdirSync(resolve(isolated, 'graphs/policies'), { recursive: true });
      symlinkSync(resolve('src'), resolve(isolated, 'src'), 'dir');
      symlinkSync(resolve('node_modules'), resolve(isolated, 'node_modules'), 'dir');
      copyFileSync(runner, resolve(isolated, 'scripts/sim-world-runner.ts'));
      const doc = parse(readFileSync('graphs/policies/simkit.yaml', 'utf8'));
      doc.run.scene_kill_ms = policy.orphan_proof_start_ms;
      writeFileSync(resolve(isolated, 'graphs/policies/simkit.yaml'), stringify(doc));
      // Force the watchdog's Darwin path even on Linux. The stand-in ps outlives the proof guard.
      writeFileSync(resolve(isolated, 'ps'), '#!/bin/sh\necho stalled > "$FAULT_MARKER"\nexec /bin/sleep ' +
        Math.ceil(policy.orphan_proof_wait_ms / 1000) + '\n', { mode: 0o755 });
      const started = performance.now();
      const wall = spawn(process.execPath, ['--preload', preload, resolve(isolated, 'scripts/sim-world-runner.ts')], {
        env: { ...env, PATH: isolated + ':' + process.env.PATH, STALL_PS: '1', FAULT_MARKER: marker + '.wall' },
        stdio: 'ignore',
      });
      const wallResult = await new Promise<{ signal: string | null; elapsed: number }>(done => {
        const guard = setTimeout(() => wall.kill('SIGKILL'), policy.orphan_proof_wait_ms);
        wall.once('exit', (_code, signal) => { clearTimeout(guard); done({ signal, elapsed: performance.now() - started }); });
      });
      const bounded = existsSync(marker + '.wall') && wallResult.signal === 'SIGKILL' && wallResult.elapsed >= policy.orphan_proof_start_ms
        && wallResult.elapsed < policy.orphan_proof_wait_ms;
      ctx.recorder.event('sup:orphan-runner', { earlyExit, adoptedCandidate, gone, bounded, candidates: candidates.length });
      return earlyExit && adoptedCandidate && gone && bounded && candidates.some(c => c.pid === pid) ? { ok: true } : { ok: false, diff: JSON.stringify({ earlyExit, adoptedCandidate, gone, bounded, candidates }) };
    } finally {
      parent.kill('SIGKILL');
      if (pid > 1) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
  },
}];
