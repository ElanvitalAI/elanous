import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from '../../../cli/cli-shutdown.js';
import { runGuardianPulseTurn } from '../../../kit/guardian-pulse/pulse-turn.js';
import type { SimWorldScenario } from '../types.js';

// The watchdog and locked turn are the real pulse entry; only the pulse body is synthetic.
async function child() {
  const args = process.argv.slice(2);
  const root = process.env.PULSE_SCENE_ROOT!;
  if (needsCliWatchdog(args)) return runCliWatchdog({ pulseScene: { root, capSec: 5 } });
  installCliShutdown(args);
  await runGuardianPulseTurn(root, async step => {
    step('synthetic-work');
    await Bun.sleep(3000);
    writeFileSync(join(root, 'body-finished'), 'finished');
    return { at: new Date().toISOString() };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-U1',
  title: 'A pulse ending before the cut writes no timeout row',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
    const start = Date.now();
    const proc = Bun.spawn([process.execPath, fileURLToPath(import.meta.url), 'loop', 'guardian', 'pulse'], {
      env: { ...process.env, PULSE_SCENE_ROOT: root }, stdout: 'pipe', stderr: 'pipe',
    });
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    const elapsed = Date.now() - start;
    // Wait beyond the scheduled cut, including enough time for an erroneous ledger write.
    await Bun.sleep(Math.max(0, 6000 - elapsed));
    const path = join(root, 'loop-agents', 'guardian', 'cases.jsonl');
    const rows = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const timeoutRows = rows.filter(row => row.subject === 'pulse-timeout').length;
    const finished = existsSync(join(root, 'body-finished')) && readFileSync(join(root, 'body-finished'), 'utf8') === 'finished';
    ctx.recorder.event('pulse-ended-before-cut', { code, elapsed, finished, timeoutRows });
    if (code !== 0 || elapsed >= 5000 || !finished || rows.length !== 0) return { ok: false, diff: `code=${code} elapsed=${elapsed} finished=${finished} rows=${rows.length} timeoutRows=${timeoutRows} stderr=${stderr}` };
    return { ok: true };
  },
}];

if (import.meta.main) await child();
