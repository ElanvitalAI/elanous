import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { START_BUILD_SCRIPT, webBuildVerdict } from './main-web-build.js';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { startScenes } from '../../ux-sim/sim-world/supervisors/INSTALL-STARTS-THE-REAL-COMMANDS-FIRST.js';

// wait-reason: these tests start real programs; one clean install is allowed this long in production too.
const allowed = opsNumber('main-red.yaml#start_install_sec') * 1000;

test('the start job detects a missing web package in a clean root install', () => {
  const parent = mkdtempSync(join(tmpdir(), 'start-script-'));
  try {
    const run = (kind: 'good' | 'broken' | 'slow', stepSec = opsNumber('main-red.yaml#start_step_sec', parent)) => {
      const dir = join(parent, kind);
      mkdirSync(join(dir, 'bin'), { recursive: true });
      mkdirSync(join(dir, 'apps/pwa'), { recursive: true });
      mkdirSync(join(dir, 'fixture'), { recursive: true });
      mkdirSync(join(dir, 'src/loops'), { recursive: true });
      writeFileSync(join(dir, 'src/loops/rail-landing-node.ts'), 'export const rail = true;\n');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'start-fixture', dependencies: { fixture: 'file:./fixture' } }));
      writeFileSync(join(dir, 'fixture/package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
      writeFileSync(join(dir, 'apps/pwa/part.cjs'), "require('missing-web-package');\n");
      writeFileSync(join(dir, 'bin/entry.mjs'), `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);\n${kind === 'broken' ? "if (process.argv.includes('sim')) require('../apps/pwa/part.cjs');" : ''}\nif (process.argv.includes('side')) { const { mkdirSync } = await import('node:fs'); const { createServer } = await import('node:net'); mkdirSync(process.env.ELANOUS_STATE_DIR + '/els', { recursive: true }); createServer().listen(process.env.ELANOUS_STATE_DIR + '/els/els.sock'); }\nif (process.argv.includes('nexus')) ${kind === 'slow' ? 'setInterval(() => {}, 1000)' : 'serve()'}; function serve() { Bun.serve({ port: Number(process.argv[process.argv.indexOf('--port') + 1]), fetch: () => new Response('ok') }); }\n`);
      const env = { ...process.env, HOME: parent, TMPDIR: parent, XDG_CONFIG_HOME: join(parent, 'config'), XDG_CACHE_HOME: join(parent, 'cache'), BUN_INSTALL_CACHE_DIR: join(parent, 'cache') };
      execFileSync('bun', ['install'], { cwd: dir, env, stdio: 'pipe' });
      const archive = join(parent, `${kind}.tar`);
      execFileSync('tar', ['-cf', archive, '--exclude=node_modules', '.'], { cwd: dir, env });
      const job = spawnSync('bash', ['-c', START_BUILD_SCRIPT], { env: { ...env, START_ENTRY: 'bin/entry.mjs', START_STEP_SEC: String(stepSec), START_INSTALL_SEC: String(opsNumber('main-red.yaml#start_install_sec', parent)) }, input: readFileSync(archive), encoding: 'utf8' });
      return webBuildVerdict(job.stdout);
    };
    expect(run('good')?.rc).toBe(0);
    expect(run('broken')).toMatchObject({ rc: 1, out: expect.stringContaining('missing-web-package') });
    // start-health-timeout: the server still runs and has not answered in time, which is no verdict
    expect(run('slow', 5)).toBeUndefined();
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, allowed);

test('real command loads, server retry, and the start row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'start-scenes-'));
  try { await startScenes(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, allowed);

test('the supervisors device runs the start scenes', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'start-device-'));
  try {
    const id = 'INSTALL-STARTS-THE-REAL-COMMANDS-FIRST';
    const result = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.scenes).toEqual([id]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, allowed);
