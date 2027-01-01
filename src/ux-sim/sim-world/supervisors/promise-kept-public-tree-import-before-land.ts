import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { simWorldScenarios as original } from './public-tree-import-before-land.js';
import { simWorldScenarios as edge } from './fu-edge-public-tree-import-before-land-c1.js';
import { brokenFileRed } from '../land/cheap-check-public-imports.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';

const repo = resolve(import.meta.dir, '../../../..');
const ratchet = 'scripts/ratchets/public-tree-import.test.ts';
const worker = join(repo, 'seat-state/OP/tools/enqueue-ratchet-remote.sh');
const pregate = join(repo, 'seat-state/RES/tools/pregate.py');

const python = `import importlib.util, os, subprocess, sys
spec = importlib.util.spec_from_file_location('pregate', sys.argv[1])
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
root, bun, main = sys.argv[2:]
def run(name, command, cwd, env, heavy=False):
    result = subprocess.run(command, cwd=cwd, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(result.stdout, flush=True)
    if result.returncode: raise RuntimeError(name + '_RED')
try:
    p.run_always_ratchets_stage(run, {'guardPrefix': [], 'guard': bun}, root, dict(os.environ, ELANOUS_GATE_BASE_SHA=main), {})
except Exception as e:
    print(str(e), flush=True)
    sys.exit(1)
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PUBLIC-TREE-IMPORT-BEFORE-LAND',
  title: 'Both landing checks reject only new public imports',
  async run(ctx) {
    const policy = resolveAlwaysRatchetTests(repo);
    if (!policy.includes(ratchet)) return simWorldFailure('expected the shipped ratchet policy to include the public import check', `resolved ${policy.length} tests without ${ratchet}`);
    for (const scene of [original[0]!, edge[0]!]) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const broken = brokenFileRed(ctx.universeRoot);
    if (broken) return simWorldFailure('expected a broken main file not to stop other checks', broken);
    const home = mkdtempSync(join(ctx.universeRoot, 'public-land-'));
    const tree = join(home, 'source/elanous-agent');
    const env = { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', NODE_ENV: 'test' as const };
    const put = (file: string, body: string) => { const dest = join(tree, file); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, body); };
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    symlinkSync(process.execPath, join(home, '.bun/bin/bun'));
    symlinkSync(join(repo, 'node_modules'), join(home, 'node_modules'));
    mkdirSync(tree, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, env, encoding: 'utf8' }).trim();
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    git('remote', 'add', 'origin', '.');
    const copy = (file: string) => put(file, readFileSync(join(repo, file), 'utf8'));
    for (const file of [ratchet, 'scripts/ci-public-export-import-gate.ts', 'scripts/ratchets/always-ratchets.ts', 'scripts/ratchets/path-required-scenes.ts', 'graphs/policies/pregate-light.yaml']) copy(file);
    mkdirSync(join(tree, 'src'), { recursive: true });
    symlinkSync(join(repo, 'src/git-fs'), join(tree, 'src/git-fs'));
    symlinkSync(join(repo, 'scripts/public-export.ts'), join(tree, 'scripts/public-export.ts'));
    put('graphs/policies/always-ratchets.yaml', `schema: 1\ntests:\n  - ${ratchet}\n`);
    put('graphs/policies/land-train-suites.yaml', '- inputs: [scripts/ratchets/**]\n  tests: [scripts/ratchets/public-tree-import.test.ts]\n');
    put('graphs/policies/path-required-scenes.yaml', 'schema: 1\nrules:\n  - id: dummy\n    paths: [never/]\n    scenes: [scripts/ratchets/public-tree-import.test.ts]\n');
    put('package.json', '{"name":"public-import-scene","version":"1.0.0","scripts":{"test:deterministic":"bun test"}}\n');
    put('release/public-export.yaml', 'include: [apps/pwa/**, src/**]\nexclude: [src/desktop/**]\n');
    put('src/desktop/relay.ts', 'export const relay = 1;\n');
    put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay;\n");
    put('apps/pwa/src/page.ts', 'export const page = 1;\n');
    const install = spawnSync(process.execPath, ['install'], { cwd: tree, env, encoding: 'utf8' });
    if (install.status !== 0) return simWorldFailure('fixture install failed', install.stderr);
    const commit = (message: string) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
    const main = commit('main');
    git('checkout', '-qb', 'pr');
    put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay + 1;\n");
    const unchanged = commit('touch old import');
    put('apps/pwa/src/page.ts', "import { relay } from '../../../src/desktop/relay';\nexport const page = relay;\n");
    const added = commit('new import');
    git('checkout', '-q', '--detach', unchanged);
    put('src/decisions/another.ts', "import type { relay } from '../desktop/relay';\nexport type Another = typeof relay;\n");
    const changed = commit('new changed-file import');
    const check = (head: string) => {
      git('checkout', '-q', '--detach', head);
      const rules = spawnSync('python3', ['-B', '-c', python, pregate, tree, process.execPath, main], { env, encoding: 'utf8', timeout: 120_000 });
      const bundle = join(home, 'train.bundle');
      git('update-ref', 'refs/op-ratchet-preflight/train', head);
      git('bundle', 'create', bundle, 'refs/op-ratchet-preflight/train');
      const land = spawnSync('bash', [worker, '7', head, main, bundle, '90', '1', '60', '180'], { env, encoding: 'utf8', timeout: 120_000 });
      return { rules: rules.status, rulesText: rules.stdout + rules.stderr, land: land.status, landText: land.stdout + land.stderr };
    };
    const old = check(unchanged), fresh = check(added), changedFile = check(changed);
    ctx.recorder.event('public-import-landing', { old, fresh, changedFile });
    if (old.rules !== 0 || old.land !== 0) return simWorldFailure('expected both lanes to accept the existing import', JSON.stringify(old));
    for (const [name, result] of [['apps/pwa/src/page.ts', fresh], ['src/decisions/another.ts', changedFile]] as const) {
      if (result.rules !== 1 || result.land !== 1 || !result.rulesText.includes(name) || !result.landText.includes(name))
        return simWorldFailure(`expected both lanes to reject the new import in ${name}`, JSON.stringify(result));
    }
    return { ok: true };
  },
}];
