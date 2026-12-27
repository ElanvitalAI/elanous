import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/land/hand-back.ts';
const queue = 'src/land-graph/train/queue.ts';
const before = 'env: Record<string, string | undefined> = process.env';
const old = 'env: NodeJS.ProcessEnv = process.env';

// Copy only the two source files; symlink their siblings so relative imports still take the real path.
function tree(dir: string, files: readonly string[]) {
  const walk = (part: string) => {
    const base = join(root, part);
    mkdirSync(join(dir, part), { recursive: true });
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const path = join(part, entry.name);
      if (files.includes(path)) {
        writeFileSync(join(dir, path), readFileSync(join(root, path)));
      } else if (entry.isDirectory() && files.some(file => file.startsWith(path + '/'))) {
        walk(path);
      } else {
        symlinkSync(join(root, path), join(dir, path), entry.isDirectory() ? 'dir' : 'file');
      }
    }
  };
  walk('src');
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'src' || entry.name === 'tsconfig.json') continue;
    symlinkSync(join(root, entry.name), join(dir, entry.name), entry.isDirectory() ? 'dir' : 'file');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9F12F3A86D7BFCB6C91A-PROOF',
  title: 'Hand-back queue environment typecheck rejects the old signature',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'typecheck');
    mkdirSync(dir, { recursive: true });
    tree(dir, [target, queue]);
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { rootDir: dir, typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')], preserveSymlinks: true }, include: [], files: [join(dir, target), join(dir, 'types/next-process-env-mirror.d.ts')] }));
    const check = () => {
      const r = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], { cwd: dir, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
      if (r.error || r.signal || (r.status !== 0 && r.status !== 2 && r.status !== 1)) throw new Error(`compiler failed: ${r.error?.message ?? r.signal ?? r.status}`);
      const output = r.stdout + r.stderr;
      if (r.status !== 0 && !/error TS\d+/.test(output)) throw new Error(`compiler produced no diagnostics: ${output.slice(0, 1000)}`);
      const lines = output.split('\n');
      return { output, targetErrors: lines.filter(line => line.includes(target) && /error TS\d+/.test(line)), errors: lines.filter(line => /error TS\d+/.test(line)).length };
    };
    try {
      const current = check();
      if (current.targetErrors.length) return simWorldFailure(`main target typecheck is red: ${current.targetErrors.join('\n')}`, 'main-target');
      const file = join(dir, queue), source = readFileSync(file, 'utf8');
      if (source.split(before).length !== 2) return simWorldFailure('queue signature differs from the measured repair', 'repair-signature');
      writeFileSync(file, source.replace(before, old));
      const reverted = check();
      if (!reverted.targetErrors.some(line => /TS(?:2345|2741)/.test(line)) || !/Property 'NODE_ENV' is missing/.test(reverted.output)) return simWorldFailure(`old signature did not reproduce the target error: ${reverted.output.slice(0, 4000)}`, 'negative-control');
      ctx.recorder.event('main-types.hand-back', { currentTargetErrors: 0, otherDiagnostics: current.errors, revertedTarget: reverted.targetErrors[0], revertedMissing: 'NODE_ENV' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`typecheck unmeasured: ${String(error)}`, 'compiler');
    }
  },
}];
