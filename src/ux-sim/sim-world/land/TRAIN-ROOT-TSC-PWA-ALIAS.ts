import { readFileSync, writeFileSync } from 'node:fs';
import { join, parse as parsePath, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land/TRAIN-ROOT-TSC-PWA-ALIAS.yaml'), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { project: string; compiler: string; imports: string[] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: pack.scenarios[0]!.id,
  title: 'Train root TypeScript resolves PWA settings card imports',
  async run(ctx) {
    const { project, compiler, imports } = pack.fixture;
    if (!imports.length) return { ok: false, diff: 'No PWA imports configured for the compiler probe' };

    const probe = join(ctx.universeRoot, 'scene.ts');
    const config = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(probe, imports.map((file, index) =>
      `import type * as Card${index} from ${JSON.stringify('./' + relative(ctx.universeRoot, join(repo, file)))};`
    ).join('\n'));
    writeFileSync(config, JSON.stringify({
      extends: join(repo, project),
      // The generated scene sits outside the checkout in the isolated universe.
      compilerOptions: { rootDir: parsePath(repo).root, typeRoots: [join(repo, 'node_modules/@types'), join(repo, 'node_modules')] },
      files: [probe],
      include: [],
    }));

    const result = Bun.spawnSync([process.execPath, join(repo, compiler), '--project', config, '--noEmit', '--pretty', 'false'], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const diagnostics = result.stdout.toString() + result.stderr.toString();
    ctx.recorder.event('pretsc.pwa-alias', { imports, exitCode: result.exitCode, diagnostics });
    if (result.exitCode !== 0) return { ok: false, diff: diagnostics };
    return { ok: true };
  },
}];
