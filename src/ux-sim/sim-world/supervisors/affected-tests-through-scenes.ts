// AFFECTED-TESTS-THROUGH-SCENES: exercise the manual lane's actual selector in a git fixture.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AFFECTED-TESTS-THROUGH-SCENES',
  title: 'The manual lane finds a test through a scene',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    mkdirSync(join(repo, 'seat-state/RES/tools'), { recursive: true });
    copyFileSync(resolve('seat-state/RES/tools/pregate.py'), join(repo, 'seat-state/RES/tools/pregate.py'));
    put('graphs/policies/pregate-light.yaml', 'max_affected_tests: 2\n');
    put('scripts/ci-typecheck-changed.ts', 'console.log("typecheck fixture");\n');
    put('src/product/value.ts', 'export const value = 0;\n');
    put('src/ux-sim/sim-world/demo/scene.ts', "export { value } from '../../../product/value';\n");
    put('test/scene.test.ts', "import { test, expect } from 'bun:test'; import { value } from '../src/ux-sim/sim-world/demo/scene'; test('scene detects regression', () => expect(value).toBe(0));\n");
    git('add', '-A'); git('commit', '-qm', 'main');
    const main = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    git('update-ref', 'refs/remotes/origin/main', main);
    put('src/product/value.ts', 'export const value = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'head');
    // Match the remote launcher: the module is outside the checkout under test.
    const script = join(ctx.universeRoot, 'res-a161-runner-fixture.py');
    copyFileSync(resolve('seat-state/RES/tools/pregate.py'), script);
    const python = "import importlib.util,json,pathlib,sys\ns=importlib.util.spec_from_file_location('pregate',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\nprint(json.dumps(m.grade_derived_focused(pathlib.Path(sys.argv[2]), {'grade':'L2','changedTestPaths':[],'changedProductionPaths':['src/product/value.ts']})))";
    const gradePython = "import importlib.util,json,pathlib,sys\ns=importlib.util.spec_from_file_location('pregate',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\nwork=pathlib.Path(sys.argv[2]); info={'grade':sys.argv[3], 'changedTestPaths':['test/scene.test.ts'], 'deletedPaths':['test/deleted.ts'], 'changedProductionPaths':['src/product/value.ts']}\nprint(json.dumps(m.grade_derived_focused(work,info)))";
    for (const grade of ['L1', 'L1d', 'L2']) {
      const result = spawnSync('python3', ['-c', gradePython, script, repo, grade], { encoding: 'utf8' });
      if (result.status !== 0 || result.stdout.trim() !== '["test/scene.test.ts"]') {
        const line = `copied worker ${grade} expected scene test, observed ${result.status}: ${result.stdout} ${result.stderr}`;
        return { ok: false, reason: line, diff: line };
      }
    }
    const select = () => spawnSync('python3', ['-c', python, script, repo], { encoding: 'utf8' });
    const policyFile = join(repo, 'graphs/policies/pregate-light.yaml');
    for (const invalid of ['', 'max_affected_tests: 0\n', 'max_affected_tests: unknown\n']) {
      writeFileSync(policyFile, invalid);
      const bad = select();
      if (bad.status === 0) return { ok: false, reason: 'Invalid policy was accepted', diff: invalid };
    }
    unlinkSync(policyFile);
    if (select().status === 0) return { ok: false, reason: 'Missing policy was accepted', diff: 'missing policy' };
    writeFileSync(policyFile, 'max_affected_tests: 2\n');
    const selection = select();
    if (selection.status !== 0 || selection.stdout.trim() !== '["test/scene.test.ts"]') {
      const line = `manual selection expected ["test/scene.test.ts"], observed ${selection.stdout.trim()} ${selection.stderr.trim()}`;
      return { ok: false, reason: line, diff: line };
    }
    const second = select();
    const parallel = await Promise.all([0, 1].map(() => new Promise<{ code: number | null; output: string }>((done) => {
      const child = Bun.spawn(['python3', '-c', python, script, repo], { stdout: 'pipe', stderr: 'pipe' });
      Promise.all([child.exited, new Response(child.stdout).text()]).then(([code, output]) => done({ code, output }));
    })));
    const cut = Bun.spawn(['python3', '-c', python, script, repo], { stdout: 'ignore', stderr: 'ignore' });
    cut.kill(); await cut.exited;
    const resumed = select();
    if (second.status !== 0 || second.stdout !== selection.stdout || parallel.some(r => r.code !== 0 || r.output !== selection.stdout) || resumed.status !== 0 || resumed.stdout !== selection.stdout) {
      const line = 'repeat, concurrent, or interrupted selection changed the answer';
      return { ok: false, reason: line, diff: line };
    }
    const run = spawnSync(process.execPath, ['test', 'test/scene.test.ts'], { cwd: repo, encoding: 'utf8' });
    if (run.status !== 1 || !run.stderr.includes('scene detects regression')) {
      const line = `selected regression expected exit 1 and named failure, observed ${run.status}: ${run.stderr}`;
      return { ok: false, reason: line, diff: line };
    }
    const light = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8' });
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(light.stdout);
    let receipt: { focused?: string[]; failure?: string; steps?: { name: string; exit: number }[] } | undefined;
    try { receipt = match?.[1] ? JSON.parse(match[1]) : undefined; } catch { /* a malformed receipt is not a pass */ }
    if (light.status !== 1 || receipt?.failure !== 'focused' || !receipt.focused?.includes('test/scene.test.ts') || !receipt.steps?.some(step => step.name === 'focused' && step.exit === 1)) {
      const line = `light gate expected focused regression, observed ${light.status}: ${light.stdout} ${light.stderr}`;
      return { ok: false, reason: line, diff: line };
    }
    const measurement = readFileSync(resolve('evidence/affected-tests-through-scenes-20-prs.md'), 'utf8');
    const rows = measurement.split('\n').filter(line => /^\| #\d+ \| `[^`]+` \| \d+ \| \d+\.\d+ \|/u.test(line));
    if (rows.length !== 20 || !rows.includes('| #56038 | `0e542b76b87f` | 11 | 146.312 | 0 |')) {
      const line = `20 landed PR measurements expected 20 rows including the completed #56038 measurement, observed ${rows.length}`;
      return { ok: false, reason: line, diff: line };
    }
    ctx.recorder.event('manual.scene-test', { selected: ['test/scene.test.ts'], exit: run.status, lightFailure: receipt.failure, landedPrRows: rows.length });
    return { ok: true };
  },
}];
