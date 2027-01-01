import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { setTestStateRoot } from '../src/nexus/paths.js';
import { applyConfigDirFlagFromArgv } from '../src/cli/config-dir-flag.js';
import { followSceneStateRoot } from '../src/ux-sim/sim-world/state-root.js';

if (process.env.ELANOUS_CONFIG_DIR !== undefined) {
  console.error('ELANOUS_CONFIG_DIR is not supported by sim-world-runner; use --config-dir instead');
  process.exit(2);
}
applyConfigDirFlagFromArgv();
followSceneStateRoot();

const root = process.env.ELANOUS_SIM_WORLD_STATE_ROOT;
const worldId = process.env.ELANOUS_SIM_WORLD_ID;
const scenarioFile = process.env.ELANOUS_SIM_WORLD_SCENARIO;
// SIM-WORLD-KERNEL: one reserved world pack per sandboxed process (src/ux-sim/sim-world/kernel.ts).
const kernelRequest = process.env.ELANOUS_SIM_WORLD_KERNEL_REQUEST;
if (process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED !== '1' || !root || (!kernelRequest && (!worldId || !scenarioFile))) {
  console.error('sim-world-runner requires state root, world id, and scenario path');
  process.exit(2);
}

// The watch is a separate process: an in-process timer cannot interrupt a CPU-bound scene.
// Observe reparenting as well as parent liveness, including an abruptly SIGKILLed parent.
const policy = parse(readFileSync(new URL('../graphs/policies/simkit.yaml', import.meta.url), 'utf8')).run;
const wallMs = kernelRequest ? policy.pack_kill_ms : policy.scene_kill_ms;
const intervalMs = policy.orphan_watch_ms;
if (![wallMs, intervalMs].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('invalid sim runner lifetime policy');
// The launcher may already have died before Bun loaded this module. A Linux
// sandbox (bwrap --die-with-parent) can interpose a monitor in the ancestry.
const launcherPid = Number(process.env.ELANOUS_SIM_WORLD_PARENT_PID);
const parentPid = process.ppid;
if (!Number.isSafeInteger(launcherPid) || launcherPid <= 1) process.exit(2);
let ancestor = parentPid;
while (ancestor !== launcherPid) {
  if (process.platform !== 'linux' || ancestor <= 1 || !Number.isSafeInteger(ancestor)) process.exit(2);
  try {
    const stat = readFileSync(`/proc/${ancestor}/stat`, 'utf8');
    ancestor = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  } catch { process.exit(2); }
}
const watchdog = spawn(process.execPath, ['-e', `
  const [runner, parent, wall, interval] = process.argv.slice(1).map(Number);
  const fs = require('node:fs');
  const cp = require('node:child_process');
  const deadline = performance.now() + wall;
  const timer = setInterval(() => {
    try { process.kill(runner, 0); }
    catch (error) {
      if (error.code === 'ESRCH') return clearInterval(timer);
    }
    let stop = performance.now() >= deadline;
    if (!stop) try {
      let ppid;
      if (process.platform === 'linux') {
        const stat = fs.readFileSync('/proc/' + runner + '/stat', 'utf8');
        ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      } else {
        ppid = Number(cp.execFileSync('ps', ['-o', 'ppid=', '-p', String(runner)], {
          encoding: 'utf8', timeout: Math.max(1, Math.min(interval, Math.ceil(deadline - performance.now()))), killSignal: 'SIGKILL',
        }).trim());
      }
      stop = ppid !== parent;
    } catch { /* Retry transient errors on the next tick. */ }
    stop ||= performance.now() >= deadline;
    if (stop) {
      try { process.kill(runner, 'SIGKILL'); clearInterval(timer); }
      catch (error) { if (error.code === 'ESRCH') clearInterval(timer); }
    }
  }, interval);
`, String(process.pid), String(parentPid), String(wallMs), String(intervalMs)], { stdio: 'ignore' });
watchdog.unref();
process.once('exit', () => { try { watchdog.kill(); } catch { /* already exited */ } });

setTestStateRoot(root);
try {
  if (kernelRequest) {
    const { runSimWorldPackInProcess } = await import('../src/ux-sim/sim-world/kernel.js');
    const result = await runSimWorldPackInProcess(JSON.parse(kernelRequest));
    // A completed pack can leave a worker thread alive in Bun even after its event loop is unreferenced.
    // Flush the receipt before exiting; all scene cleanup has completed inside the kernel.
    await new Promise<void>((resolve, reject) => process.stdout.write(`${JSON.stringify(result)}\n`, error => error ? reject(error) : resolve()));
    process.exit(0);
  } else if (process.env.ELANOUS_SIM_WORLD_NETWORK_PROBE === '1') {
    try {
      await fetch('https://example.com');
      console.log(JSON.stringify({ networkBlocked: false }));
      process.exitCode = 1;
    } catch {
      console.log(JSON.stringify({ networkBlocked: true }));
    }
  } else {
    // The guard above exits unless both are set when there is no kernel request.
    const { executeWorldScenario, loadWorld } = await import('../src/ux-sim/world.js');
    const world = loadWorld(worldId!);
    const result = await executeWorldScenario(world, scenarioFile!);
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(`sim world run: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
// A completed isolated run must not stay alive because a scene left an unref'ed worker.
// Drain the receipt before ending this dedicated process; the exit hook stops its watchdog.
await new Promise<void>(resolve => process.stdout.write('', () => resolve()));
process.exit(process.exitCode ?? 0);
