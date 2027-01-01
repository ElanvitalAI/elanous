// Partial evidence: event-driven job waiting. This scene does not establish the HQ CPU KPI or poller migrations.
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { waitForJobs } from '../../../cli/job-wait.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POLL-TO-EVENT-TOP5',
  title: 'Job status waits on filesystem events',
  async run(ctx) {
    // The real condition probes talk to a fake els server on a private Unix socket, without a CLI child.
    // The simulation root is longer than sockaddr_un; /proc fd addresses the same directory without moving the device.
    const rootFd = openSync(ctx.universeRoot, 'r');
    const socketPath = `/proc/self/fd/${rootFd}/els.sock`;
    let requests = 0;
    const server = createServer(socket => {
      let pending = '';
      socket.on('data', data => {
        pending += data.toString();
        for (let n = pending.indexOf('\n'); n >= 0; n = pending.indexOf('\n')) {
          const line = pending.slice(0, n); pending = pending.slice(n + 1);
          const request = JSON.parse(line) as { op: string };
          if (request.op === 'auth') socket.write('{"exitCode":0,"message":"auth: owner"}\n');
          else if (request.op === 'ls') {
            requests++;
            socket.write(JSON.stringify({ exitCode: 0, message: JSON.stringify({ panes: [
              { seat: 'TC', workspace: 'TC', status: { state: 'IDLE', since: 123 } },
              { seat: 'OP', workspace: 'OP', status: { state: 'WORKING', since: 456 } },
            ] }) }) + '\n');
          }
        }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
      const probes = defaultConditionProbes({ elsSocketPath: socketPath });
      const idle = await probes.idleSeats!();
      if (JSON.stringify(idle) !== '[{"seat":"TC","sinceMs":123}]') return simWorldFailure('els-idle', 'idle seats not read from socket');
      if (await probes.seatsWithPane!() !== 2 || requests !== 2) return simWorldFailure('els-seats', 'seat count not read from socket');
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); closeSync(rootFd); }
    const root = join(ctx.universeRoot, 'gate-desk');
    const dir = join(root, 'jobs'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'config.json'), '{}');
    const write = (key: string, status: string) => {
      const tmp = join(dir, `${key}.tmp`);
      writeFileSync(tmp, JSON.stringify({ key, status, ...(status === 'done' ? { result: { rc: 0 } } : {}) })); renameSync(tmp, join(dir, `${key}.json`));
    };
    for (const key of ['a', 'b', 'c']) write(key, 'running');
    const pending = waitForJobs(root, ['a', 'b', 'c'], 2000);
    const start = performance.now();
    write('a', 'done'); write('b', 'failed'); write('c', 'cancelled');
    const rows = await pending;
    if (!rows || rows.map(row => row.status).join(',') !== 'done,failed,cancelled') return simWorldFailure('states', 'terminal states not returned');
    if (performance.now() - start >= 1000) return simWorldFailure('latency', 'update took at least one second');
    for (const key of ['a', 'b', 'c']) write(key, 'running');
    const abort = new AbortController();
    let reportPid!: (pid: number) => void;
    const pidReady = new Promise<number>(resolve => { reportPid = resolve; });
    const run = simCli(['--config-dir', ctx.universeRoot, 'job', 'wait', 'a', 'b', 'c', '--timeout', '70', '--json'], { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['job', 'wait']], timeoutMs: 80000, signal: abort.signal, onSpawn: reportPid });
    try {
      const pid = await Promise.race([pidReady, run.then(() => { throw new Error('CLI exited before spawning'); })]);
      const inode = statSync(dir, { bigint: true }).ino;
      const watching = () => { try { return readdirSync(`/proc/${pid}/fd`).some(fd => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`).includes('inotify') && readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8').split('\n').some(line => { const m = /\bino:([0-9a-f]+)/.exec(line); return m !== null && BigInt(`0x${m[1]}`) === inode; }); } catch { return false; } }); } catch { return false; } };
      const deadline = Date.now() + 15000;
      while (!watching() && Date.now() < deadline) await Bun.sleep(20);
      if (!watching()) return simWorldFailure('cli-watch-unmeasured', 'real CLI ledger watch was not observed');
      const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
      if (!Number.isFinite(ticksPerSecond) || ticksPerSecond <= 0) return simWorldFailure('cli-cpu-unmeasured', 'could not determine CPU tick frequency');
      const cpu = () => { const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' '); return Number(fields[11]) + Number(fields[12]); };
      await Bun.sleep(10000); // exclude CLI initialization from the waiting interval
      const cpuBefore = cpu(); const sampleStart = performance.now();
      let childrenSeen = false;
      while (performance.now() - sampleStart < 20000) {
        childrenSeen ||= readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim() !== '';
        await Bun.sleep(100);
      }
      const elapsed = performance.now() - sampleStart;
      const cpuFraction = (cpu() - cpuBefore) / ticksPerSecond / (elapsed / 1000);
      if (!Number.isFinite(cpuFraction) || cpuFraction >= 0.01) return simWorldFailure('cli-cpu', `waiting CPU fraction ${cpuFraction} is not below 0.01`);
      if (childrenSeen) return simWorldFailure('cli-children', 'a child was observed while the CLI waited');
      ctx.recorder.event('job-wait-process-sample', { sampleMs: elapsed, cpuFraction, childrenSeen });
      const changed = performance.now();
      for (const key of ['a', 'b', 'c']) write(key, 'done');
      const result = await run;
      if (performance.now() - changed >= 1000) return simWorldFailure('cli-latency', 'real CLI took at least one second after update');
      if (result.exitCode !== 0) return simWorldFailure('cli-exit', `real CLI exited ${result.exitCode}: ${result.stderr}`);
      const actual = JSON.parse(result.stdout) as { status: string }[];
      if (actual.map(row => row.status).join(',') !== 'done,done,done') return simWorldFailure('cli-states', 'real CLI did not return all three terminal states');
    } finally { abort.abort(); await run; }
    write('a', 'running');
    const waitingRow = readFileSync(join(dir, 'a.json'), 'utf8');
    if (await waitForJobs(root, ['a'], 10) !== null) return simWorldFailure('timeout', 'timeout returned a job');
    const cli = await simCli(['--config-dir', ctx.universeRoot, 'job', 'wait', 'a', '--timeout', '0.01'], { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['job', 'wait']], timeoutMs: 30000 });
    if (cli.exitCode !== 75 || cli.stdout !== '' || cli.stderr !== 'job wait: timeout\n') return simWorldFailure('cli-timeout', `exit ${cli.exitCode}: ${cli.stderr}`);
    if (readFileSync(join(dir, 'a.json'), 'utf8') !== waitingRow) return simWorldFailure('timeout-mutated', 'timeout changed the job');
    const before = readFileSync(join(dir, 'a.json'), 'utf8');
    const emptyRoot = join(ctx.universeRoot, 'empty-desk');
    const emptyDir = join(emptyRoot, 'jobs'); mkdirSync(emptyDir, { recursive: true });
    try { await waitForJobs(emptyRoot, ['a'], 10); return simWorldFailure('empty-ledger', 'empty ledger was accepted'); }
    catch (error) { if (!(error instanceof Error) || !error.message.trim()) return simWorldFailure('empty-reason', 'empty ledger refusal had no reason'); }
    if (readdirSync(emptyDir).length !== 0) return simWorldFailure('empty-mutated', 'empty ledger refusal changed state');
    const deniedRoot = join(ctx.universeRoot, 'denied-desk');
    const deniedDir = join(deniedRoot, 'jobs'); mkdirSync(deniedDir, { recursive: true });
    const deniedPath = join(deniedDir, 'a.json');
    const deniedRow = JSON.stringify({ key: 'a', status: 'running' });
    writeFileSync(deniedPath, deniedRow); chmodSync(deniedPath, 0);
    try {
      try { await waitForJobs(deniedRoot, ['a'], 10); return simWorldFailure('permission-unmeasured', 'permission denial was not enforced'); }
      catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'EACCES' || !error.message.trim()) return simWorldFailure('permission-reason', 'permission refusal was not observed');
      }
    } finally { chmodSync(deniedPath, 0o600); }
    if (readFileSync(deniedPath, 'utf8') !== deniedRow) return simWorldFailure('permission-mutated', 'permission refusal changed the job');
    // Exercise the real command boundary too: each CLI owns a separate test state root.
    const emptyCliRoot = join(ctx.universeRoot, 'empty-cli');
    const deniedCliRoot = join(ctx.universeRoot, 'denied-cli');
    const emptyCliDir = join(emptyCliRoot, 'gate-desk', 'jobs');
    const deniedCliDir = join(deniedCliRoot, 'gate-desk', 'jobs');
    mkdirSync(emptyCliDir, { recursive: true }); mkdirSync(deniedCliDir, { recursive: true });
    writeFileSync(join(emptyCliRoot, 'config.json'), '{}'); writeFileSync(join(deniedCliRoot, 'config.json'), '{}');
    const deniedCliPath = join(deniedCliDir, 'a.json'); writeFileSync(deniedCliPath, deniedRow); chmodSync(deniedCliPath, 0);
    try {
      const invoke = (stateRoot: string) => simCli(['--config-dir', stateRoot, 'job', 'wait', 'a', '--timeout', '0.01'], {
        mode: 'spawn', stateRoot, configRoot: stateRoot, allowPaths: [['job', 'wait']], timeoutMs: 30000,
      });
      const [emptyResult, deniedResult] = await Promise.all([invoke(emptyCliRoot), invoke(deniedCliRoot)]);
      if (emptyResult.exitCode !== 1 || !/^job wait: [^\r\n]+\n$/.test(emptyResult.stderr) || emptyResult.stdout.trim() || readdirSync(emptyCliDir).length !== 0)
        return simWorldFailure('empty-cli', 'empty ledger CLI must refuse with a reason and leave no job');
      if (deniedResult.exitCode !== 1 || !/^job wait: [^\r\n]*EACCES[^\r\n]*\n$/.test(deniedResult.stderr) || deniedResult.stdout.trim())
        return simWorldFailure('permission-cli', 'unreadable job CLI must refuse with an EACCES reason');
    } finally { chmodSync(deniedCliPath, 0o600); }
    if (readFileSync(deniedCliPath, 'utf8') !== deniedRow) return simWorldFailure('permission-cli-mutated', 'CLI permission refusal changed the job');
    const missing = await simCli(['--config-dir', ctx.universeRoot, 'job', 'wait', 'missing', '--timeout', '0.01'], { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['job', 'wait']], timeoutMs: 30000 });
    if (missing.exitCode !== 1 || !/^job wait: [^\r\n]+\n$/.test(missing.stderr) || missing.stdout.trim() !== '') return simWorldFailure('missing', 'missing job was not refused by the CLI');
    if (readFileSync(join(dir, 'a.json'), 'utf8') !== before) return simWorldFailure('missing-mutated', 'a refusal changed an existing job');
    try { await waitForJobs(root, ['missing'], 10); return simWorldFailure('missing-function', 'missing job accepted'); } catch { /* refused */ }
    ctx.recorder.event('job-wait-partial', { terminal: 3, timedOut: true, missingRejected: true });
    return simWorldFailure('hq-cpu-unmeasured', 'poller migration and one-hour HQ CPU have not been measured');
  },
}];
