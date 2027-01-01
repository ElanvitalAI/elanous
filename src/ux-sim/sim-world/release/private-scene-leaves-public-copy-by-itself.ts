import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { exportImportCheck } from '../../../../scripts/ci-public-export-import-gate.js';
import { loadExportConfig, selectExportFiles } from '../../../../scripts/public-export.js';
import type { SimWorldScenario } from '../types.js';

const source = resolve(import.meta.dir, '../../../..');
const base = 'src/ux-sim/sim-world/release/';
const companions = (name: string) => [
  `${base}${name}.ts`, `${base}${name}.test.ts`,
  `src/ux-sim/worlds/packs/release/${name}.yaml`, `src/ux-sim/worlds/expect/release/${name}.json`,
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRIVATE-SCENE-LEAVES-PUBLIC-COPY-BY-ITSELF',
  title: 'A private-dependent scene and its companions leave the public copy together',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const out = join(ctx.universeRoot, 'public');
    mkdirSync(repo, { recursive: true });
    const put = (path: string, text: string) => { const dest = join(repo, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, text); };
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    };
    // Copy the shipped command and its local imports, but keep the test universe's
    // manifest and git index independent of the checkout's contents.
    for (const file of ['scripts/public-export.ts', 'scripts/skill-boundary.ts', 'scripts/open-core-boundary.ts', 'src/cli/stdout-json.ts', 'src/ux-sim/secret-canary.ts', 'src/util/spawn-sync-output.ts', 'src/closed-folder.ts', 'src/kit/customer-name-guard/index.ts']) {
      const dest = join(repo, file); mkdirSync(dirname(dest), { recursive: true }); copyFileSync(join(source, file), dest);
    }
    symlinkSync(join(source, 'node_modules'), join(repo, 'node_modules'), 'dir');
    put('release/public-export.yaml', 'include:\n  - src/**\nexclude:\n  - src/private/**\nreplace: {}\n');
    put('src/private/secret.ts', 'export const secret = 1;\n');
    put('src/product.ts', "import { secret } from './private/secret.js';\nexport { secret };\n");
    for (const name of ['private-scene', 'public-scene']) {
      const [scene, test, pack, expect] = companions(name);
      put(scene!, name === 'private-scene' ? "import { secret } from '../../../private/secret.js';\nexport { secret };\n" : 'export const scene = true;\n');
      // Deliberately does not import the scene: companionship, not a dependency, removes it.
      put(test!, 'export const independentTest = true;\n');
      put(pack!, 'schema: 1\n'); put(expect!, '{}\n');
    }
    git('init', '-q'); git('add', '.');
    const trackedResult = spawnSync('git', ['ls-files', '-z'], { maxBuffer: 256 * 1024 * 1024, cwd: repo, encoding: 'utf8' });
    if (trackedResult.status !== 0) throw new Error('could not list fixture files');
    const tracked = trackedResult.stdout.split('\0').filter(Boolean);
    const config = loadExportConfig(repo);
    const legacy = selectExportFiles(tracked, config);
    const gate = await exportImportCheck(['src/product.ts'], repo);
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(join(state, 'land-graph'), { recursive: true });
    writeFileSync(join(state, 'land-graph/customer-names.txt'), '');
    const result = spawnSync(process.execPath, [join(repo, 'scripts/public-export.ts'), '--out', out, '--no-private-list'], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_EXPORT_REDACTIONS: join(ctx.universeRoot, 'no-redactions'), ELANOUS_SECRET_CANARIES: '' },
    });
    const privateFiles = companions('private-scene'); const publicFiles = companions('public-scene');
    const facts = {
      exportSucceeded: result.status === 0,
      privateAbsent: privateFiles.every(file => !existsSync(join(out, file))),
      publicComplete: publicFiles.every(file => existsSync(join(out, file))),
      legacyList: privateFiles.every(file => legacy.includes(file)),
      productRefused: gate.measured && gate.hits.some(hit => hit.file === 'src/product.ts' && hit.target === 'src/private/secret.ts'),
      manifestHasNoSceneRule: !readFileSync(join(repo, 'release/public-export.yaml'), 'utf8').includes('private-scene'),
    };
    if (Object.values(facts).some(value => !value)) return { ok: false, diff: `${JSON.stringify(facts)}\n${result.stderr}` };
    return { ok: true };
  },
}];
