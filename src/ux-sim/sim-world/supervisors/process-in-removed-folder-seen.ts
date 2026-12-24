import { mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROCESS-IN-REMOVED-FOLDER-SEEN', title: 'Guardian reports processes in removed working folders',
  async run(ctx) {
    const home = ctx.universeRoot, procRoot = join(home, 'proc'), root = join(home, 'hands');
    mkdirSync(root, { recursive: true });
    for (const pid of [101, 102]) mkdirSync(join(procRoot, String(pid)), { recursive: true });
    symlinkSync('/work/live', join(procRoot, '101', 'cwd'));
    symlinkSync('/work/live2', join(procRoot, '102', 'cwd'));
    const at = { home, root, host: 'aws8', deps: { ...liveHandWtAgeDeps, busyPaths: () => [] },
      removedCwd: { platform: 'linux', procRoot, ps: () => '101 alice 123\n102 bob 45\n' } };
    const pass = async () => {
      let text = ''; const old = process.stdout.write;
      process.stdout.write = ((chunk: string | Uint8Array) => { text += String(chunk); return true; }) as typeof process.stdout.write;
      try { await handWorktreeAgeGc({ json: true, hqHost: 'hq' }, at); } finally { process.stdout.write = old; }
      return JSON.parse(text).removedCwd as { processes: unknown[] } | undefined;
    };
    const before = await pass();
    if (!before || before.processes.length !== 0) return { ok: false, diff: 'Live folders must not be reported' };
    unlinkSync(join(procRoot, '101', 'cwd'));
    symlinkSync('/work/live (deleted)', join(procRoot, '101', 'cwd'));
    const after = await pass();
    if (JSON.stringify(after?.processes) !== JSON.stringify([{ host: 'aws8', pid: 101, owner: 'alice', ageSeconds: 123 }]))
      return { ok: false, diff: `Next host pass must report only removed cwd: ${JSON.stringify(after)}` };
    return { ok: true };
  },
}];
