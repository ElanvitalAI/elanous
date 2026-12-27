import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as dailyScenarios } from './elan-canary-mission.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CANARY-RUNS-FROM-A-CHECKOUT',
  title: 'Daily canary runs from the headquarters checkout',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'hq');
    const install = join(root, 'installation');
    const state = join(root, 'state');
    mkdirSync(repo, { recursive: true });
    mkdirSync(install, { recursive: true });
    mkdirSync(state, { recursive: true });
    const git = (...args: string[]) => {
      const out = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
      if (out.exitCode !== 0) throw new Error(`git fixture failed: ${new TextDecoder().decode(out.stderr)}`);
    };
    git('init', '-q');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
    writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
    writeFileSync(join(state, 'elan-test-sim.json'), JSON.stringify({
      organs: ['subagent', 'hand'], locations: { shell: 'sim-shell', window: 'sim-window' },
      host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
      summary: 'evidence: README summary',
    }));
    const checkout = resolve(import.meta.dir, '../../../..');
    const runner = join(root, 'runner.ts');
    writeFileSync(runner, `
      import { setElanousConfigDir } from ${JSON.stringify(join(checkout, 'src/elanous-config-dir.ts'))};
      import { setTestStateRoot } from ${JSON.stringify(join(checkout, 'src/nexus/paths.ts'))};
      import { runDailyCanary, readDailyCanary } from ${JSON.stringify(join(checkout, 'src/kit/elan-canary/daily.ts'))};
      setTestStateRoot(${JSON.stringify(state)});
      setElanousConfigDir(${JSON.stringify(state)});
      const open = (await import(${JSON.stringify(join(checkout, 'src/loop-agent/v5/elan-template-run.ts'))})).openTemplateElan;
      let actualCwd = '';
      let gitEntry = '';
      const row = await runDailyCanary({stateRoot: ${JSON.stringify(state)}, open: async (template, req, opts) => {
        actualCwd = opts?.cwd ?? '';
        gitEntry = (await import('node:fs')).readFileSync(actualCwd + '/.git', 'utf8');
        return open(template, req, opts);
      }});
      const removed = !(await import('node:fs')).existsSync(actualCwd);
      console.log('CANARY_RESULT ' + JSON.stringify({row, saved: readDailyCanary(${JSON.stringify(state)}), actualCwd, gitEntry, removed}));
    `);
    const child = Bun.spawn([process.execPath, runner], { cwd: install, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test' } });
    const [output, errors, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = output.split('\n').find(s => s.startsWith('CANARY_RESULT '));
    const observed = line ? JSON.parse(line.slice('CANARY_RESULT '.length)) : null;
    ctx.recorder.event('canary.real-door', { exit, observed, errors });
    if (exit !== 0 || !observed?.gitEntry?.startsWith(`gitdir: ${repo}/.git/worktrees/`) || !observed?.removed || !observed?.actualCwd?.startsWith(join(state, 'elan-canary', 'worktrees') + '/') || observed?.row?.status !== 'done' || typeof observed?.row?.runId !== 'string' || !observed.row.runId || observed?.saved?.length !== 1 || observed.saved[0].runId !== observed.row.runId) {
      return { ok: false, reason: 'Real canary door did not record a completed run', diff: JSON.stringify({ exit, observed, errors }) };
    }
    return dailyScenarios[0].run(ctx);
  },
}];
