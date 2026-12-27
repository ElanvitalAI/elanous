import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from '../../../cli/cli-shutdown.js';
import { runGuardianPulseTurn } from '../../../kit/guardian-pulse/pulse-turn.js';
import type { SimWorldScenario } from '../types.js';

const entry = fileURLToPath(import.meta.url);
async function child() {
  const root = process.env.PULSE_SCENE_ROOT!;
  const args = process.argv.slice(2);
  if (needsCliWatchdog(args)) return runCliWatchdog({ pulseScene: { root, capSec: 60 } });
  installCliShutdown(args);
  await runGuardianPulseTurn(root, async step => {
    step('scene-work');
    writeFileSync(join(root, 'ready'), JSON.stringify({ pid: process.pid, guard: process.ppid }));
    while (!existsSync(join(root, 'finish'))) await Bun.sleep(10);
    return { at: new Date().toISOString() };
  });
}
async function until(f: () => boolean) {
  const end = Date.now() + 15000;
  while (Date.now() < end) { if (f()) return; await Bun.sleep(10); }
  throw new Error('scene timed out waiting for process state');
}
function cases(root: string) {
  const path = join(root, 'loop-agents/guardian/cases.jsonl');
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1',
  title: 'A completed pulse leaves no cut row',
  async run(ctx) {
    if (process.platform !== 'linux') return { ok: false, diff: 'scene requires Linux process state' };
    async function run(name: string, finished: boolean) {
      const root = join(ctx.universeRoot, name);
      mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true });
      const proc = Bun.spawn([process.execPath, entry, 'loop', 'guardian', 'pulse'], { env: { ...process.env, PULSE_SCENE_ROOT: root }, stdout: 'ignore', stderr: 'pipe' });
      let guard = 0;
      try {
        await until(() => existsSync(join(root, 'ready')));
        const p = JSON.parse(readFileSync(join(root, 'ready'), 'utf8')) as { pid: number; guard: number };
        guard = p.guard;
        if (finished) {
          process.kill(guard, 'SIGSTOP');
          writeFileSync(join(root, 'finish'), 'finish');
          await until(() => {
            try { return readFileSync(`/proc/${p.pid}/stat`, 'utf8').split(' ')[2] === 'Z'; } catch { return false; }
          });
          process.kill(guard, 'SIGTERM');
          process.kill(guard, 'SIGCONT');
        } else proc.kill('SIGTERM');
        const code = await proc.exited;
        const stderr = await new Response(proc.stderr).text();
        return { code, stderr, rows: cases(root) };
      } finally {
        if (guard) { try { process.kill(guard, 'SIGCONT'); } catch {} }
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    const natural = await run('natural', true);
    const cut = await run('cut', false);
    ctx.recorder.event('pulse-cut', { natural, cut });
    if (natural.rows.length !== 0) return { ok: false, diff: `natural pulse expected no row: ${JSON.stringify(natural)}` };
    if (cut.code !== 143 || cut.rows.length !== 1 || cut.rows[0].subject !== 'pulse-timeout' || cut.rows[0].extra?.step !== 'scene-work')
      return { ok: false, diff: `active pulse expected one timeout row with step: ${JSON.stringify(cut)}` };
    return { ok: true };
  },
}];
if (import.meta.main) await child();
