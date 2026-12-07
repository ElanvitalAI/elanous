import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const event = 'synthetic-agent-debug-event';

const agentDebugLogPlacement: SimWorldScenario = {
  id: 'ELN-AGENT-DEBUG-LOG-IN-WORKDIR',
  title: 'Agent debug events reach the state root and leave the work folder clean',
  async run(ctx) {
    const work = join(ctx.universeRoot, 'work');
    const home = join(ctx.universeRoot, 'home');
    const state = join(ctx.universeRoot, 'agent-state');
    const stamped = join(ctx.universeRoot, 'parent-state');
    const preload = join(ctx.universeRoot, 'emit-debug-event.ts');
    mkdirSync(join(work, '.git'), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(preload, `
      import { debug } from ${JSON.stringify(join(repo, 'src/debug/log.ts'))};
      debug.log('sim.agent', ${JSON.stringify(event)});
      debug.flush();
    `);
    const proc = spawnElanous(['--config-dir', state, '--name', 'sim-agent', 'agent', '--help'], {
      cwd: work,
      stateDir: stamped,
      env: { HOME: home, PATH: process.env.PATH, NODE_ENV: 'production', BUN_OPTIONS: `--preload=${preload}` },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    proc.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((done, reject) => {
      proc.once('error', reject);
      proc.once('close', done);
    });
    if (exitCode !== 0) throw new Error(`Agent command exited ${exitCode}: ${stderr}`);

    if (existsSync(join(work, '.elanous'))) return { ok: false, diff: 'Agent created .elanous in the work folder' };
    const logDir = join(state, 'debug');
    const logs = existsSync(logDir) ? readdirSync(logDir).filter(name => name.endsWith('.log')) : [];
    if (!logs.some(name => readFileSync(join(logDir, name), 'utf8').includes(event))) {
      return { ok: false, diff: 'Agent debug event is missing from the selected state root' };
    }
    if (existsSync(join(stamped, 'debug'))) return { ok: false, diff: 'Agent ignored the explicit state root' };
    ctx.recorder.event('agent.debug.placement', { event, stateRootContainsEvent: true, workFolderContainsDebugDir: false });
    return { ok: true };
  },
};

export const simWorldScenarios = [agentDebugLogPlacement];
