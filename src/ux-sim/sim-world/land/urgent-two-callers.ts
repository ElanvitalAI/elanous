import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { changeUrgent, isUrgent, readUrgent, urgentFile } from '../../../land-graph/train/urgent.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'URGENT-TWO-CALLERS-KEEP-BOTH',
  title: 'Concurrent urgent requests keep both heads',
  async run(ctx) {
    const root = ctx.universeRoot, head = 'a'.repeat(40), next = 'b'.repeat(40);
    const module = new URL('../../../land-graph/train/urgent.ts', import.meta.url).pathname;
    const script = `import { existsSync, writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { changeUrgent } from ${JSON.stringify(module)};
      const root = process.argv[1], pr = Number(process.argv[2]);
      if (pr === 92) writeFileSync(join(root, 'started'), '');
      changeUrgent(root, { pr, head: 'a'.repeat(40), by: 'test', why: 'urgent', at: 1 }, false, pr !== 91 ? undefined : () => {
        writeFileSync(join(root, 'ready'), ''); const end = Date.now() + 5000;
        while (!existsSync(join(root, 'release')) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      });`;
    const start = (pr: number) => Bun.spawn([process.execPath, '-e', script, root, String(pr)], { stdout: 'pipe', stderr: 'pipe' });
    const waitFor = async (name: string) => { for (let i = 0; i < 500 && !existsSync(join(root, name)); i++) await Bun.sleep(10); }; // not-policy: bounded synthetic process rendezvous
    const first = start(91); await waitFor('ready'); const second = start(92); await waitFor('started');
    await Bun.sleep(100); writeFileSync(join(root, 'release'), ''); // not-policy: let the competing process reach the lock
    const children = [first, second];
    const exits = await Promise.all(children.map(child => child.exited));
    const rows = readUrgent(root);
    changeUrgent(root, { pr: 91, head, by: 'again', why: 'again', at: 9 });
    const firstKept = readUrgent(root).find(row => row.pr === 91)?.at === 1;
    const moved = isUrgent(rows, 91, next);
    const interruptedScript = `import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { changeUrgent } from ${JSON.stringify(module)};
      changeUrgent(process.argv[1], { pr: 93, head: 'a'.repeat(40), by: 'test', why: 'urgent', at: 1 }, false, () => {
        writeFileSync(join(process.argv[1], 'interrupted-ready'), ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
      });`;
    const interrupted = Bun.spawn([process.execPath, '-e', interruptedScript, root], { stdout: 'pipe', stderr: 'pipe' });
    await waitFor('interrupted-ready');
    const reached = existsSync(join(root, 'interrupted-ready'));
    interrupted.kill(); await interrupted.exited;
    changeUrgent(root, { pr: 93, head, by: 'retry', why: 'urgent', at: 2 });
    const recovered = readUrgent(root).map(row => row.pr).sort().join(',') === '91,92,93';
    writeFileSync(urgentFile(root), '{');
    const broken = readUrgent(root);
    const got = { exits, prs: rows.map(row => row.pr).sort(), firstKept, moved, reached, recovered, broken };
    ctx.recorder.event('land.urgent-concurrent', got);
    return exits.every(code => code === 0) && got.prs.join(',') === '91,92' && firstKept && !moved && reached && recovered && !broken.length
      ? { ok: true } : { ok: false, reason: 'urgent records lost or not pinned', diff: JSON.stringify(got) };
  },
}];
