import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Exercise the actual worker loop and watchdog; only the arbiter and train body are devices.
async function runWorker(root: string, drain: boolean) {
  const home = join(root, 'home');
  const op = join(home, 'elanous-hq/seat-state/OP');
  const assignments = join(op, 'train-manager/assignments');
  const source = join(root, 'source');
  const scripts = join(source, 'scripts/train');
  const fence = join(source, 'src/land-graph/train');
  for (const dir of [assignments, join(op, 'train-artifacts'), join(scripts, 'legacy'), fence]) mkdirSync(dir, { recursive: true });
  const repo = resolve(import.meta.dir, '../../../..');
  for (const name of ['train-auto-loop.sh', 'train-serve-watchdog.py']) copyFileSync(join(repo, 'scripts/train', name), join(scripts, name));
  symlinkSync(join(repo, 'scripts/train/legacy/train-memory.py'), join(scripts, 'legacy/train-memory.py'));
  writeFileSync(join(scripts, 'legacy/train-batch-live.py'), 'import time\nfrom pathlib import Path\nPath.home().joinpath("started").touch()\nwhile True: time.sleep(1)\n');
  writeFileSync(join(op, 'train-hosts.tsv'), 'simhost\t1\t-\t-\t-\t-\t-\tyes\n');
  const queue = join(op, 'land-queue.tsv');
  writeFileSync(queue, `123\t${'b'.repeat(40)}\n456\t${'c'.repeat(40)}\n`);
  const assignment = join(assignments, 'simhost-1.json');
  writeFileSync(assignment, JSON.stringify({ stage: 'group', host: 'simhost', id: 1, runId: 1, base: 'a'.repeat(40), prs: ['123'], heads: { '123': 'b'.repeat(40) } }));
  const lease = drain ? { run: true, drillDrainMs: 1000, drill_run_id: 'fixture', generation: 13, drillExpiresAt: '2099-01-01T00:00:00Z', drillHeartbeatMs: 100, drillLockPath: join(root, 'designation.worker.lock') } : { run: true };
  writeFileSync(join(fence, 'serve-fence.ts'), `console.log(JSON.stringify(${JSON.stringify(lease)}));\n`);
  const result = await new Promise<{ code: number | null; stderr: string }>((done, reject) => {
    const child = spawn('zsh', [join(scripts, 'train-auto-loop.sh')], { env: { ...process.env, HOME: home, HOST: 'simhost', TRAIN_SOURCE_ROOT: source, TRAIN_LOOP_SNAPSHOT: '1', TRAIN_WORKER_MODE: '1', TRAIN_SERVE_STALL_SEC: drain ? '5' : '1', TRAIN_MEMORY_PATH: join(op, 'train-memory.jsonl') }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('worker did not exit')); }, 12000);
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); done({ code, stderr }); });
  });
  return { ...result, started: existsSync(join(home, 'started')), pending: existsSync(assignment), running: existsSync(assignment + '.running'), queue: readFileSync(queue, 'utf8'), log: readFileSync(join(op, 'train-artifacts/batch-simhost-1.log'), 'utf8'), workerLog: readFileSync(join(op, 'train-artifacts/train-auto-loop-simhost.log'), 'utf8'), claim: existsSync(join(op, 'train-claims/claim-simhost.tsv')) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-E1',
  title: 'Drain timeout returns the assignment through the stall retry path',
  async run(ctx) {
    const control = await runWorker(join(ctx.universeRoot, 'control'), false);
    const drain = await runWorker(join(ctx.universeRoot, 'drain'), true);
    ctx.recorder.event('train-retry', { control, drain });
    const expectedQueue = `123\t${'b'.repeat(40)}\n456\t${'c'.repeat(40)}\n`;
    for (const [name, seen] of [['control', control], ['drain', drain]] as const) {
      if (seen.code !== 75 || !seen.started || !seen.pending || seen.running || seen.claim || seen.queue !== expectedQueue || !seen.workerLog.includes('claim released reason=manager-stall'))
        return { ok: false, reason: `${name} did not return to the retry path`, diff: JSON.stringify(seen) };
    }
    if (!drain.log.includes('train.dr-drill-drain-abort') || !control.workerLog.includes('train.serve-stall'))
      return { ok: false, reason: 'timeout cause was not observed', diff: JSON.stringify({ drain: drain.log, control: control.workerLog }) };
    return { ok: true };
  },
}];
