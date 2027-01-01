// LIGHT-CHECK-RUNS-FROM-THE-INSTALL: the check program is written by an app folder that carries only what package.json ships, then run.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const LANE = 'seat-state/RES/tools/pregate.py';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-CHECK-RUNS-FROM-THE-INSTALL',
  title: 'An installed app writes the light check, and a check without its extra tests still runs the others',
  async run(ctx) {
    const wrong: string[] = [];
    const want = (what: string, ok: boolean, seen: unknown) => { if (!ok) wrong.push(`${what}: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`.slice(0, 700)); };
    // 1. the shape of the install: the folders package.json ships and nothing else
    const shipped = new Set((JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { files: string[] }).files.filter(f => !f.startsWith('!')).map(f => f.split('/')[0]!));
    const app = join(ctx.universeRoot, 'installed'); mkdirSync(app, { recursive: true });
    for (const top of [...shipped, 'package.json', 'node_modules']) if (existsSync(join(ROOT, top)) && !existsSync(join(app, top))) symlinkSync(join(ROOT, top), join(app, top));
    want('the install carries no seat-state', !existsSync(join(app, LANE)) && !shipped.has('seat-state'), [...shipped]);
    const write = (args: string): string => {
      const made = spawnSync(process.execPath, ['--preserve-symlinks', '-e', `const m = await import(${JSON.stringify(join(app, 'src/kit/gate-desk/live.ts'))}); process.stdout.write(m.buildPregateLightScript(${args}));`], { cwd: app, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      want(`the install writes the program (${args.slice(0, 40)})`, made.status === 0 && made.stdout.includes('__GATE_DESK_PREGATE_BEGIN__'), made.stderr.slice(-500));
      return made.stdout;
    };
    const program = write('null');
    write(JSON.stringify({ tests: ['scripts/ratchets/*.test.ts'], timeoutSec: 60 }));
    write(`null, ${JSON.stringify({ parentHead: 'a'.repeat(40), measuredMain: 'b'.repeat(40), parentLane: 'x', parentDigest: 'x', files: ['src/a.ts'], focused: [] })}`);
    // 2. nothing else on the way of a check reads a file beside the app that the app does not carry
    const missing: string[] = [];
    for (const dir of ['src/kit/gate-desk', 'src/land-graph', 'src/land-graph/train']) for (const name of readdirSync(join(ROOT, dir))) {
      if (!/\.ts$/u.test(name) || /\.test\.ts$/u.test(name)) continue;
      for (const m of readFileSync(join(ROOT, dir, name), 'utf8').matchAll(/import\.meta\.dir,\s*'((?:\.\.\/)+[\w.-][^']*)'/gu)) {
        const at = join(dir, m[1]!), top = at.split('/')[0]!;
        if (!at.startsWith('.') && !shipped.has(top) && !['package.json', 'node_modules'].includes(top)) missing.push(`${dir}/${name}: ${at}`);
      }
    }
    want('a file the install does not carry is read', missing.length === 0, missing);
    // 3. the program in a checkout, with the manual lane's file, without it, and with one that cannot choose
    const lane = readFileSync(join(ROOT, LANE), 'utf8');
    const run = (name: string, laneText: string | null) => {
      const repo = join(ctx.universeRoot, name);
      const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
      mkdirSync(repo, { recursive: true }); git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
      if (laneText !== null) put(LANE, laneText);
      put('graphs/policies/pregate-light.yaml', 'max_affected_tests: 5\n');
      put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
      put('src/product/value.ts', 'export const value = 0;\n');
      // A test beside a change is chosen when it imports the change (#57753), not for sharing its folder.
      put('src/product/beside.test.ts', "import { test, expect } from 'bun:test';\nimport { value } from './value';\ntest('beside', () => expect(typeof value).toBe('number'));\n");
      put('src/ux-sim/sim-world/demo/scene.ts', "export { value } from '../../../product/value';\n");
      put('test/scene.test.ts', "import { test, expect } from 'bun:test';\nimport { value } from '../src/ux-sim/sim-world/demo/scene';\ntest('scene sees the value', () => expect(value).toBe(0));\n");
      git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      put('src/product/value.ts', 'export const value = 1;\n'); git('add', '-A'); git('commit', '-qm', 'pr');
      const out = spawnSync(process.execPath, ['-e', program], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } as unknown as NodeJS.ProcessEnv });
      const text = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out.stdout ?? '')?.[1];
      return text ? JSON.parse(text) as { failure: string | null; focused: string[]; steps: { name: string; exit: number }[]; neighborsNotChosen?: string } : { failure: `no answer: ${out.stderr}`, focused: [], steps: [] };
    };
    const whole = run('whole', lane);
    want('the test behind a scene is chosen, and it is red', whole.failure === 'focused' && whole.focused.includes('test/scene.test.ts') && whole.neighborsNotChosen === undefined, whole);
    for (const [name, text] of [['old-head', null], ['no-function', '# an older lane\n'], ['throws', lane.replace(/^def import_neighbor_tests\(/mu, "def import_neighbor_tests(*a, **k):\n    raise RuntimeError('git grep failed')\n\ndef gone(")]] as const) {
      const r = run(name, text);
      want(`${name}: the other tests ran and the receipt says why`, r.failure === null && r.focused.join() === 'src/product/beside.test.ts'
        && r.steps.some(s => s.name === 'focused' && s.exit === 0) && r.steps.some(s => s.name === 'changed-tsc') && /이웃 시험: 못 고름/u.test(r.neighborsNotChosen ?? ''), r);
    }
    ctx.recorder.event('light.from-install', { wrong: wrong.length, focused: whole.focused });
    return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
  },
}];
