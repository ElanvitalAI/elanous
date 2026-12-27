import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-PUBLISH-STOPS-AT-PAID-CODE',
  title: 'Hand publishing stops before paid code leaves',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'source');
    mkdirSync(join(root, 'proprietary'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    const repo = resolve(import.meta.dir, '../../../..');
    const source = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'private-sim-fixture', version: '1.0.0', files: ['proprietary/', 'scripts/'], scripts: { prepublishOnly: source.scripts.prepublishOnly } }));
    copyFileSync(join(repo, 'scripts/assert-publish-open.ts'), join(root, 'scripts/assert-publish-open.ts'));
    writeFileSync(join(root, 'proprietary/paid.txt'), 'paid fixture\n');
    for (const command of ['npm', 'bun']) {
      const result = spawnSync(command, ['publish', '--dry-run', '--registry=http://127.0.0.1:9'], { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, npm_config_userconfig: join(root, 'no-npmrc') } });
      const output = result.stdout + result.stderr;
      if (result.error || result.status === null || result.status === 0 || !output.includes('Cannot publish paid code: proprietary/paid.txt')) return { ok: false, diff: `${command} did not stop on the paid file: ${output} ${result.error ?? ''}` };
    }
    const pack = spawnSync('bun', ['pm', 'pack', '--quiet'], { cwd: root, encoding: 'utf8', timeout: 30000 });
    if (pack.error || pack.status !== 0) return { ok: false, diff: `own-server pack failed: ${pack.stderr}` };
    const list = spawnSync('tar', ['-tzf', join(root, 'private-sim-fixture-1.0.0.tgz')], { encoding: 'utf8' });
    if (list.error || list.status !== 0 || !list.stdout.split('\n').includes('package/proprietary/paid.txt')) return { ok: false, diff: `own-server pack lacks paid file: ${list.stdout} ${list.stderr}` };
    return { ok: true };
  },
}];
