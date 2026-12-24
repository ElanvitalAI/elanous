import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

interface TickStartup {
  modules: number;
  productModules: number;
  runnerLoaded: boolean;
  registryLoadsRunner: boolean;
}

test('TRIGGER-TICK-RUNNER-CHAIN-CUT: a real idle CLI tick leaves the graph runner unloaded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-tick-startup-'));
  try {
    const entrypoint = join(root, 'entry.mjs');
    const report = join(root, 'startup.json');
    const repo = resolve(import.meta.dir, '../..');
    const entry = join(repo, 'bin/elanous.mjs');
    writeFileSync(entrypoint, `
      const runnerLoaded = () => Object.keys(require.cache)
        .some(path => /[/]graph-runner[/]runner\.[jt]s$/.test(path));
      await import(${JSON.stringify(entry)});
      const paths = Object.keys(require.cache);
      const startup = {
        modules: paths.length,
        productModules: paths.filter(path => path.startsWith(${JSON.stringify(repo + '/src/')})).length,
        runnerLoaded: runnerLoaded(),
      };
      await import(${JSON.stringify(join(repo, 'src/loops/registry.ts'))});
      require('node:fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({
        ...startup, registryLoadsRunner: runnerLoaded(),
      }));
    `);
    const result = await simCli(['--config-dir', root, 'loop', 'trigger', 'tick', '--state-root', root, '--json'], {
      mode: 'spawn',
      injectTestFlag: false,
      entrypoint,
      stateRoot: root,
      allowPaths: [['loop', 'trigger', 'tick']],
      env: { HOME: root, NODE_ENV: 'production', ELANOUS_FAST_ROUTER: '1' },
    });
    expect({ code: result.exitCode, stderr: result.stderr }).toMatchObject({ code: 0 });
    // TRIGGER-LAUNCH-CAP (#45212): even an idle tick emits its one capacity observation, not a launch.
    const idleEvents = [{ graphId: 'launch-cap', event: 'launch-cap', detail: expect.stringContaining('started 0') }];
    expect(JSON.parse(result.stdout)).toMatchObject({ events: idleEvents });
    const startup: TickStartup = JSON.parse(readFileSync(report, 'utf8'));
    expect(startup).toMatchObject({ runnerLoaded: false, registryLoadsRunner: false });
    // Source: the board targets roughly 120 project modules, with headroom for CLI bootstrap changes.
    expect(startup.productModules).toBeLessThanOrEqual(150);
    const log = readFileSync(join(root, 'loop-logs', 'elanous-loop-graph-trigger-tick.log'), 'utf8');
    const records = log.trim().split('\n').map(line => JSON.parse(line));
    expect(records.filter(record => Array.isArray(record.events))).toEqual([
      expect.objectContaining({ events: idleEvents }),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
