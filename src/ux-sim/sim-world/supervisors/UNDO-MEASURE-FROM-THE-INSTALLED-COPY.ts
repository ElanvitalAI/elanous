import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

/** Stands in for `sim run` of the measured repository: red when the product says 2. */
const SCENE_COMMAND = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const value = Number(/= (\\d)/u.exec(readFileSync('src/product.ts', 'utf8'))[1]), bad = value === 2;
const dir = join(process.env.ELANOUS_STATE_DIR, 'out'); mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'summary.json'), JSON.stringify({ scenarios: [] }));
const seeds = process.argv[process.argv.indexOf('--seeds') + 1].split(',').map(Number);
console.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict: bad ? 'red' : 'green', runs: seeds.map(seed => ({ seed, runId: 'run-' + value, status: bad ? 'fail' : 'pass', firstDiff: bad ? 'expected n < 2' : null, summaryPath: join(dir, 'summary.json') })) }));
`;

const FAKE_ENTRY = {
  path: 'bin/elanous.mjs',
  text: SCENE_COMMAND,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURE-FROM-THE-INSTALLED-COPY',
  title: 'The measuring command of an unpacked install package measures in the checkout of its host',
  async run(ctx) {
    const root = join(ctx.universeRoot, `installed-${ctx.seed}`), origin = join(root, 'origin'), home = join(root, 'home'), modules = join(root, 'node_modules');
    const at = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(origin, path)), { recursive: true }); writeFileSync(join(origin, path), text); };
    try {
      // The package a server gets: packed and unpacked, with the dependencies beside it.
      mkdirSync(modules, { recursive: true });
      execFileSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--destination', root], { cwd: runtimeRoot(), stdio: 'ignore', timeout: 120_000 });
      const archive = readdirSync(root).find(name => name.endsWith('.tgz'));
      if (!archive) throw new Error('no package was made');
      execFileSync('tar', ['-xzf', join(root, archive), '-C', root], { timeout: 120_000 });
      rmSync(join(root, archive));
      const installed = join(root, 'package'); symlinkSync(join(runtimeRoot(), 'node_modules'), join(installed, 'node_modules'), 'dir');
      if (existsSync(join(installed, '.git'))) throw new Error('an installed copy is no git checkout');

      mkdirSync(origin, { recursive: true }); at(origin, 'init', '-q', '-b', 'main'); at(origin, 'config', 'user.name', 'Sim'); at(origin, 'config', 'user.email', 'sim@example.invalid');
      const scene = 'src/ux-sim/scenes/fixture.ts';
      put('src/product.ts', 'export const n = 1;\n'); put(scene, 'export const scene = 1;\n'); put(FAKE_ENTRY.path, FAKE_ENTRY.text);
      put('src/ux-sim/worlds/packs/demo/fixture.yaml', `scenarios:\n  - id: fixture\n    module: ${scene}\n`);
      at(origin, 'add', '.'); at(origin, 'commit', '-qm', 'fixture');
      mkdirSync(join(home, 'source'), { recursive: true }); execFileSync('git', ['clone', '-q', origin, join(home, 'source/elanous-agent')], { stdio: 'ignore' });
      put('README.md', 'later\n'); at(origin, 'add', '.'); at(origin, 'commit', '-qm', 'main moves after the clone');

      const proposals = join(root, 'proposals.json'), state = join(root, 'state'); mkdirSync(state);
      const patch = '--- a/src/product.ts\n+++ b/src/product.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
      writeFileSync(proposals, JSON.stringify({ rows: [{ cell: 'CELL', row: 'C1', text: 'one part', scene: 'demo/fixture', parts: [{ text: 'count', patch }] }] }));
      const measure = () => spawnElanousSync([`--test=${state}`, 'sim', 'undo-measure', '--file', proposals, '--json', '--worker-no-store'], {
        stateDir: state, cwd: home, encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, HOME: home, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`, ELANOUS_RUNTIME_ROOT: '', ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
        bin: join(installed, 'bin/elanous.mjs'),
      });
      const child = measure();
      const line = String(child.stdout).split('\n').find(text => text.startsWith('[{'));
      if (!line) throw new Error(`the installed command gave no measurement: ${String(child.stderr).split('\n').find(text => text.startsWith('sim undo-measure')) ?? String(child.stderr).slice(-300)}`);
      const results = JSON.parse(line) as { reason: string; record: { without: string; commit: string; firstRedLine: string } }[];
      const only = results[0]?.record;
      if (results.length !== 1 || only?.without !== 'red' || only.firstRedLine !== 'expected n < 2') throw new Error(`one red record expected, got ${line.slice(0, 300)}`);
      if (only.commit !== at(origin, 'rev-parse', 'HEAD')) throw new Error('the main of its last fetch was measured, not the main of now');
      renameSync(origin, join(root, 'gone'));
      const cut = measure(), said = String(cut.stdout) + String(cut.stderr);
      if (cut.status === 0 || said.includes('[{') || !said.includes('not measured: main could not be fetched')) throw new Error(`an unreachable main must not be measured, got ${said.slice(-200)}`);
      ctx.recorder.event('undo-measure.installed-copy', { records: results.length, without: only.without });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'the installed measuring command failed', diff: String(e).slice(0, 600) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
