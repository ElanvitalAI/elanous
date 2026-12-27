import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, relative } from 'node:path';
import { elanousCliArgv, runtimeRoot } from '../../../instance/cli-bin.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { sceneRunner } from '../../../kit/undo-records/measure.js';
import { readUndoStore } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import type { SimWorldScenario } from '../types.js';

const fixtureBin = relative(runtimeRoot(), elanousCliArgv()[1]!);
const entry = `import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const source = join(process.env.HOME, 'source/elanous-agent');
for (const app of existsSync(join(source, '.fixture-dependency-source')) ? readdirSync(join(source, 'apps'), { withFileTypes: true }) : []) {
  if (!app.isDirectory()) continue;
  const original = join(source, 'apps', app.name, 'node_modules');
  const disposable = join('apps', app.name, 'node_modules');
  if (existsSync(original) && !existsSync(disposable)) throw Error('C1.1 dependency path in the checkout for ' + app.name + ': expected ' + original + ', observed no ' + disposable);
  if (!existsSync(original) && lstatSync(disposable, { throwIfNoEntry: false })) throw Error('E1.1 dependency path in the checkout for ' + app.name + ': expected none, observed ' + disposable);
}
const scene = process.argv[process.argv.indexOf('run') + 1];
if (scene.endsWith('missing') && lstatSync('apps/missing/node_modules', { throwIfNoEntry: false })) throw Error('E1 expected no missing app link, observed a dependency folder');
if (!scene.endsWith('missing')) {
  if (!existsSync('node_modules/root-fixture/index.js')) throw Error('C1 expected root dependency, observed none');
  if (!existsSync('apps/two/node_modules/fixture-two/index.js')) throw Error('C1 expected second app dependency, observed none');
  await import('./../apps/two/screen.mjs');
}
await import('./../apps/' + (scene.endsWith('missing') ? 'missing' : 'one') + '/screen.mjs');
const n = readFileSync('src/product.ts', 'utf8').includes('= 1') ? 1 : 2;
const dir = join(process.env.ELANOUS_STATE_DIR, 'out'); mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'summary.json'), JSON.stringify({ scenarios: [] }));
const seeds = process.argv[process.argv.indexOf('--seeds') + 1].split(',').map(Number);
console.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict: n === 1 ? 'green' : 'red', runs: seeds.map(seed => ({ seed, runId: 'run-' + n, status: n === 1 ? 'pass' : 'fail', firstDiff: n === 1 ? null : 'expected n = 1, observed 2', summaryPath: join(dir, 'summary.json') })) }));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURE-SEES-APP-PACKAGES', title: 'The measuring checkout sees each app package',
  async run(ctx) {
    const root = join(ctx.universeRoot, `app-packages-${ctx.seed}`), origin = join(root, 'origin'), home = join(root, 'home'), repo = join(home, 'source/elanous-agent'), state = join(root, 'state');
    const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (dir: string, path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
    try {
      mkdirSync(origin, { recursive: true }); git(origin, 'init', '-q', '-b', 'main'); git(origin, 'config', 'user.name', 'Sim'); git(origin, 'config', 'user.email', 'sim@example.invalid');
      put(origin, '.gitignore', 'node_modules/\n'); put(origin, '.fixture-dependency-source', 'fixture\n'); put(origin, 'src/product.ts', 'export const n = 1;\n'); put(origin, fixtureBin, entry);
      for (const app of ['one', 'two', 'missing']) put(origin, `apps/${app}/screen.mjs`, `import 'fixture-${app}';\n`);
      for (const scene of ['fixture', 'missing']) {
        put(origin, `src/ux-sim/scenes/${scene}.ts`, 'export const scene = 1;\n');
        put(origin, `src/ux-sim/worlds/packs/demo/${scene}.yaml`, `scenarios:\n  - id: ${scene}\n    module: src/ux-sim/scenes/${scene}.ts\n`);
      }
      git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'fixture (#1001)');
      mkdirSync(dirname(repo), { recursive: true }); execFileSync('git', ['clone', '-q', origin, repo]);
      execFileSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--destination', root], { cwd: runtimeRoot(), stdio: 'ignore', timeout: 120_000 });
      const archive = readdirSync(root).find(name => name.endsWith('.tgz'));
      if (!archive) throw new Error('U1 install archive: expected an install archive, observed none');
      execFileSync('tar', ['-xzf', join(root, archive), '-C', root], { timeout: 120_000 });
      const installed = join(root, 'package'); symlinkSync(join(runtimeRoot(), 'node_modules'), join(installed, 'node_modules'), 'dir');
      for (const app of ['one', 'two']) {
        put(repo, `apps/${app}/node_modules/fixture-${app}/package.json`, JSON.stringify({ name: `fixture-${app}`, main: 'index.js' }));
        put(repo, `apps/${app}/node_modules/fixture-${app}/index.js`, 'module.exports = 1;\n');
      }
      put(repo, 'node_modules/root-fixture/index.js', 'module.exports = 1;\n');
      const snapshotDependencies = () => {
        const files: Record<string, string> = {};
        const walk = (path: string) => {
          const stat = lstatSync(join(repo, path));
          if (stat.isDirectory()) for (const name of readdirSync(join(repo, path)).sort()) walk(join(path, name));
          else if (stat.isFile()) files[path] = readFileSync(join(repo, path)).toString('base64');
        };
        walk('node_modules');
        for (const app of readdirSync(join(repo, 'apps'), { withFileTypes: true })) {
          const path = join('apps', app.name, 'node_modules');
          if (app.isDirectory() && existsSync(join(repo, path))) walk(path);
        }
        return files;
      };
      const originalDependencies = snapshotDependencies();
      const patch = '--- a/src/product.ts\n+++ b/src/product.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
      const rows = ['fixture', 'missing'].map(scene => ({ cell: 'CELL', row: 'C1', text: scene, scene: `demo/${scene}`, parts: [{ text: 'product', patch }] }));
      const file = join(root, 'proposals.json'); writeFileSync(file, JSON.stringify({ rows })); mkdirSync(state, { recursive: true });
      const measure = () => spawnElanousSync([`--test=${state}`, 'sim', 'undo-measure', '--file', file, '--json', '--worker-no-store'], {
        stateDir: state, cwd: home, encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, HOME: home, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`, ELANOUS_RUNTIME_ROOT: '', ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, bin: join(installed, fixtureBin),
      });
      const child = measure(); const line = String(child.stdout).split('\n').find(text => text.startsWith('[{'));
      if (!line) throw new Error(`U1 installed measurement: expected a measurement, observed status ${child.status}: ${String(child.stderr).slice(-300)}`);
      const results = JSON.parse(line), measured = results[0], missing = results[1];
      if (measured?.record.greenSeeds.join(',') !== '1,2,3,4,5') {
        const observed = String(measured?.reason ?? 'no result').replaceAll('\n', ' / ');
        const parts: string[] = [];
        if (observed.includes('C1 expected root dependency, observed none')) parts.push(`C1 root dependency path in the checkout: expected the root dependency folder, observed none`);
        const missingApp = observed.match(/observed no apps\/[^/ ]+\/node_modules/u);
        if (missingApp) parts.push(`C1.1 app dependency path in the checkout: expected the app dependency folder, ${missingApp[0]}`);
        if (observed.includes('E1.1 dependency path') || observed.includes('observed apps/missing/node_modules')) parts.push(`E1.1 dependency path for an app without one in the source: expected no dependency-folder link, observed ${observed}`);
        parts.push(`U1 green seed ids for the installed measurement: expected 1,2,3,4,5, observed ${measured?.record.greenSeeds.join(',') || 'none'}; ${observed}`);
        throw new Error(parts.join('\u2028'));
      }
      if (measured?.record.without !== 'red' || measured.record.firstRedLine !== 'expected n = 1, observed 2' || !measured.withRunId || !measured.withoutRunId) throw new Error(`U1 undo run of a scene that imports a package of one app: expected two runs and red 'expected n = 1, observed 2', observed ${measured?.record.without ?? 'no result'} and ${measured?.record.firstRedLine ?? 'no line'}`);
      if (missing?.record.without !== 'not measured' || !missing?.reason.includes('fixture-missing')) throw new Error(`E1 record of a scene whose app package is missing: expected not measured with fixture-missing, observed ${missing?.record.without ?? 'no result'} and ${String(missing?.reason ?? 'no reason').split('\n')[0]}`);
      const remainingDependencies = snapshotDependencies();
      const changedFiles = Object.keys(originalDependencies).filter(path => remainingDependencies[path] !== originalDependencies[path]);
      if (changedFiles.length) throw new Error(`E1.4 original dependency files after checkout removal: expected 0 missing or changed, observed ${changedFiles.length} (${changedFiles.join(', ')})`);
      const worktrees = git(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length;
      if (worktrees !== 1) throw new Error(`E1 remaining checkout: expected one, observed ${worktrees}`);
      for (const path of ['apps/one/node_modules/fixture-one/index.js', 'apps/two/node_modules/fixture-two/index.js', 'node_modules/root-fixture/index.js']) {
        const contents = existsSync(join(repo, path)) ? readFileSync(join(repo, path), 'utf8') : 'missing';
        if (contents !== 'module.exports = 1;\n') throw new Error(`E1 dependency file ${path}: expected intact content, observed ${JSON.stringify(contents)}`);
      }
      const checkout = join(root, 'existing'); put(checkout, fixtureBin, entry); put(checkout, 'src/product.ts', 'export const n = 1;\n');
      for (const app of ['one', 'two', 'missing']) put(checkout, `apps/${app}/screen.mjs`, `import 'fixture-${app}';\n`);
      put(checkout, 'apps/one/node_modules/fixture-one/index.js', 'module.exports = "existing";\n');
      const existing = sceneRunner(join(repo, 'node_modules'))(checkout, 'demo/fixture', [1]);
      const kept = readFileSync(join(checkout, 'apps/one/node_modules/fixture-one/index.js'), 'utf8');
      if (existing.status !== 'green' || kept !== 'module.exports = "existing";\n') throw new Error(`E1 dependency folder that the checkout already had: expected it unchanged and the scene green, observed ${existing.status} and ${JSON.stringify(kept)}`);
      if (lstatSync(join(checkout, 'apps/missing/node_modules'), { throwIfNoEntry: false })) throw new Error('E1 dependency path for the missing app in the existing checkout: expected no link, observed a dependency folder');
      // The real store door reads its landing evidence from the test universe's board.
      put(state, 'release/9.9.9/checklist.json', JSON.stringify({ version: '9.9.9', released: '', dev: 'test', items: [{ id: 'CELL', title: 'fixture', status: 'yellow', evidence: '#1001 landed', updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'OP' }], history: [] }));
      writeFileSync(file, JSON.stringify({ version: '9.9.9', rows: [rows[0]] }));
      const storeMeasure = () => {
        const run = spawnElanousSync([`--test=${state}`, 'sim', 'undo-measure', '--file', file, '--json'], {
          stateDir: state, cwd: repo, encoding: 'utf8', timeout: 120_000,
          env: { ...process.env, HOME: home, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`, ELANOUS_RUNTIME_ROOT: '', ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, bin: join(installed, fixtureBin),
        });
        const output = String(run.stdout).split('\n').find(text => text.startsWith('[{'));
        if (!output) throw new Error(`E2 shipped measurement: expected a measurement, observed status ${run.status}: ${String(run.stderr).slice(-300)}`);
        return JSON.parse(output)[0];
      };
      const first = storeMeasure();
      const records = join(state, 'undo-records/records.jsonl'), rowFile = join(state, 'undo-records/rows.jsonl');
      if (first?.record.without !== 'red' || !existsSync(records)) throw new Error(`whole result: expected a sealed red record, observed ${first?.record.without ?? 'none'}: ${first?.reason ?? ''}`);
      const sealed = sealedOnly(state, readUndoStore(state).records);
      if (sealed.records.length !== 1 || sealed.unsealed !== 0) throw new Error(`whole result: expected one sealed record, observed ${sealed.records.length} sealed and ${sealed.unsealed} unsealed`);
      const before = readFileSync(records), beforeRows = readFileSync(rowFile), beforeNames = readdirSync(join(state, 'undo-records')).sort().join(',');
      rmSync(join(repo, 'apps/one/node_modules'), { recursive: true, force: true });
      const failed = storeMeasure();
      if (failed?.record.without !== 'not measured' || !failed?.reason.includes('fixture-one')) throw new Error(`whole result: expected not measured with fixture-one, observed ${failed?.record.without ?? 'none'}: ${failed?.reason ?? ''}`);
      if (!before.equals(readFileSync(records)) || !beforeRows.equals(readFileSync(rowFile)) || beforeNames !== readdirSync(join(state, 'undo-records')).sort().join(',')) throw new Error(`whole result: expected no new store bytes, observed records ${readFileSync(records).length - before.length} and rows ${readFileSync(rowFile).length - beforeRows.length} extra bytes`);
      put(repo, 'apps/one/node_modules/fixture-one/package.json', JSON.stringify({ name: 'fixture-one', main: 'index.js' }));
      put(repo, 'apps/one/node_modules/fixture-one/index.js', 'module.exports = 1;\n');
      const restored = storeMeasure(), after = readFileSync(records);
      if (restored?.record.without !== 'red' || !after.subarray(0, before.length).equals(before) || after.length <= before.length) throw new Error(`whole result: expected a new red record after package restoration, observed ${restored?.record.without ?? 'none'} and ${after.length - before.length} new bytes`);
      ctx.recorder.event('undo-measure.app-packages', { without: measured.record.without }); return { ok: true };
    } catch (e) { const message = e instanceof Error ? e.message : String(e); return { ok: false, reason: message, diff: /^(?:[CEU]\d|whole result)/u.test(message) ? message : `whole result: expected scenario to complete, observed ${message}` }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
