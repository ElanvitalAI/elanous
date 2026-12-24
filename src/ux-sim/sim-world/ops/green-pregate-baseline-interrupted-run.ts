import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

type Receipt = { failure: string | null; steps: { name: string; exit: number }[]; focusedBaseline?: { error?: string; preexisting?: string[]; newRed?: string[] }; outputs?: Record<string, string> };
const name = 'src/calc.test.ts > already red on main';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-PREGATE-BASELINE-INTERRUPTED-RUN',
  title: 'Interrupted focused runs never become green',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-focused-interrupted-'));
    const errors: string[] = [];
    try {
      const repo = join(root, 'repo'); const bin = join(root, 'bin'); mkdirSync(repo); mkdirSync(bin);
      const put = (path: string, text: string) => { const p = join(repo, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      put('package.json', '{"name":"fixture","private":true}');
      put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
      put('src/calc.ts', 'export const value = 1;\n');
      put('src/calc.test.ts', "import {test, expect} from 'bun:test';\nimport {value} from './calc';\ntest('already red on main',()=>expect(value).toBe(999));\ntest('keep running',async()=>{if(process.env.INTERRUPT !== 'none') await new Promise(r=>setTimeout(r,3000));});\n");
      git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      put('src/calc.ts', 'export const value = 2;\n'); git('add', '-A'); git('commit', '-qm', 'head');
      // The wrapper only controls the child process; the tests and pregate script are real.
      // A killed child is reported as exit 1, as with a runner which catches a child signal.
      const wrapper = join(bin, 'bun');
      writeFileSync(wrapper, `#!/usr/bin/env python3\nimport os, sys, subprocess\na=sys.argv[1:]\ntarget=os.environ.get('INTERRUPT','none')\nwhere='head' if os.path.samefile(os.getcwd(), os.environ['FIXTURE_HEAD']) else 'main'\nif not (a and a[0]=='test' and any(x.startswith('--reporter-outfile=') for x in a) and target==where):\n os.execv(os.environ['REAL_BUN'], [os.environ['REAL_BUN']]+a)\np=subprocess.Popen([os.environ['REAL_BUN']]+a, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)\nfor line in p.stdout:\n sys.stdout.write(line); sys.stdout.flush()\n if '(fail) already red on main' in line:\n  p.kill(); p.wait()\n  report=next(x.split('=',1)[1] for x in a if x.startswith('--reporter-outfile='))\n  open(os.environ['INTERRUPT_MARKER'],'w').write(where+'|'+str(p.returncode)+'|'+str(os.path.exists(report))+'|'+line.strip())\n  sys.exit(1)\nsys.exit(p.wait())\n`);
      chmodSync(wrapper, 0o755);
      for (const mode of ['none', 'main', 'head'] as const) {
        try {
        const marker = join(root, `marker-${mode}`);
        const child = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REAL_BUN: process.execPath, FIXTURE_HEAD: repo, INTERRUPT: mode, INTERRUPT_MARKER: marker } });
        const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(child.stdout || '');
        if (!match?.[1]) { errors.push(`${mode === 'none' ? 'E1/U1' : 'C1'} ${mode}: expected a shipped pregate receipt, observed ${JSON.stringify({ status: child.status, signal: child.signal, stderr: child.stderr?.slice(-300) })}`); continue; }
        const r = JSON.parse(match[1]) as Receipt;
        const step = r.steps.find(s => s.name === 'focused');
        const observed = { failure: r.failure, exit: step?.exit, baseline: r.focusedBaseline, marker: existsSync(marker) ? readFileSync(marker, 'utf8') : null };
        if (mode === 'none') {
          if (r.failure !== null || step?.exit !== 0 || JSON.stringify(r.focusedBaseline?.preexisting) !== JSON.stringify([name]) || JSON.stringify(r.focusedBaseline?.newRed) !== '[]') errors.push(`E1/U1 finished main: expected focused exit 0 and preexisting ${name}, observed ${JSON.stringify(observed)}`);
        } else {
          const expected = `${mode} focused run did not reach its end`;
          if (r.failure !== 'focused' || !step || step.exit === 0 || r.focusedBaseline?.error !== expected || !observed.marker?.startsWith(`${mode}|-9|False|(fail) already red on main`)) errors.push(`C1 ${mode}: expected killed child after named failure, no report, focused red and error ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        }
        ctx.recorder.event('focused.interrupted', { mode, ...observed });
        } catch (error) {
          errors.push(`${mode === 'none' ? 'E1/U1' : 'C1'} ${mode}: expected the shipped script to produce a receipt, observed ${String(error)}`);
        }
      }
    } catch (error) { errors.push(`U1: expected the real repository and shipped script to run, observed ${String(error)}`); }
    finally { rmSync(root, { recursive: true, force: true }); }
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
