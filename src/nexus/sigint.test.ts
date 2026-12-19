import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from './paths.js';
import { clearRestartState } from './supervisor/graceful-exit.js';

import { afterEach, expect, test } from 'bun:test';
import { signalProbe } from '../ux-sim/sim-world/supervisors/nexus-sigint.js';
import { nexusSigint } from './sigint.js';

// Source: #48297 — leave time for later cleanup after one step times out.
const stepTimeoutFirst = { budgetMs: 200, stepMs: 20 };
// Source: #48297 — make the global deadline interrupt a pending store or lease.
const globalDeadlineFirst = { budgetMs: 40, stepMs: 100 };

test('early SIGINT overlaps drains and bounds a hung share after a clean flush', async () => {
  const result = await signalProbe(false);
  expect(result.exits).toEqual([0]);
  expect(result.closed && result.withinBudget).toBe(true);
  expect(result.lines).toHaveLength(1);
  expect(result.lines[0]).toMatch(/warning.*supervisor=\d+ms\(ok\).*share=\d+ms\(timeout\)/);
});

test('failed store close exits 1 even with a slow optional step', async () => {
  const result = await signalProbe(true);
  expect(result.exits).toEqual([1]);
  expect(result.lines.join()).toContain('db close failed');
});

for (const failure of ['state', 'stores', 'lease']) {
  test('bounded shutdown with hung ' + failure, async () => {
    const exits: number[] = [];
    const handler = nexusSigint(code => exits.push(code), () => {}, stepTimeoutFirst);
    const hang = (name: string) => () => name === failure ? new Promise<void>(() => {}) : undefined;
    handler.onSignal();
    await handler.cleanup({
      clearState: hang('state'), drains: {}, closeStores: hang('stores'), releaseLease: hang('lease'),
    });
    expect(exits).toEqual([failure === 'lease' ? 0 : 1]);
  });
}

test('global deadline after flush warns and exits once even when the lease never resolves', async () => {
  const exits: number[] = [];
  const lines: string[] = [];
  const handler = nexusSigint(code => exits.push(code), line => lines.push(line), globalDeadlineFirst);
  handler.onSignal();
  await handler.cleanup({
    clearState: () => {}, drains: {}, closeStores: () => {},
    releaseLease: () => new Promise<void>(() => {}),
  });
  expect(exits).toEqual([0]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('warning');
});

const sourceLogDir = join(import.meta.dir, 'log');
function sourceLogs() {
  return existsSync(sourceLogDir) ? readdirSync(sourceLogDir) : [];
}

let childRoot: string | undefined;
afterEach(() => {
  if (childRoot) rmSync(childRoot, { recursive: true, force: true });
  childRoot = undefined;
});

for (const phase of ['restore', 'share import']) {
  test('HTTP-ready nexus exits cleanly on SIGINT while ' + phase + ' never settles', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-sigint-test-'));
    childRoot = root;
    const before = new Set(sourceLogs());
    // The logger selects its directory from cwd at import time.
    const modulePath = (file: string) => JSON.stringify(join(import.meta.dir, file));
    const child = Bun.spawn([process.execPath, '-e', `
      import { spyOn } from 'bun:test';
      import * as restore from ${modulePath('supervisor/restore-state.ts')};
      import { nexusSigint } from ${modulePath('sigint.ts')};
      import { nexusRestartStatePath, setTestStateRoot } from ${modulePath('paths.ts')};
      import { writeFileSync } from 'node:fs';
      setTestStateRoot(process.env.HOME);
      let port;
      const stall = async () => {
        writeFileSync(nexusRestartStatePath(), '{}');
        const response = await fetch('http://127.0.0.1:' + port + '/v1/health').catch(e => { console.error(e); process.exit(3); });
        if (!response.ok) process.exit(2);
        console.error('HTTP ready during ${phase}');
        process.kill(process.pid, 'SIGINT');
        return new Promise(() => {});
      };
      if ('${phase}' === 'restore') {
        spyOn(restore, 'restoreFromPending').mockImplementation(stall);
      } else {
        Bun.plugin({
          name: 'stall-share-import',
          setup(build) {
            build.onLoad({ filter: /share-auto-mount[.]ts$/ }, stall);
          },
        });
      }
      const { runNexus } = await import(${modulePath('index.ts')});
      const isolatedSigint = nexusSigint(code => process.exit(code));
      process.once('SIGINT', isolatedSigint.onSignal);
      await runNexus({ headless: true, isolatedSigint, httpHost: '127.0.0.1', httpStartPort: 40000 + process.pid % 15000,
        toolCwd: process.cwd(), skipRuntimeApi: true, skipHeadlessSetupCheckForTesting: true, autoMountShare: ${phase === 'share import'},
        autoStartDaemonTab: false, autoStartChannelBots: false, autoStartPwaHostTab: false,
        onRuntimeSidecarWrite: runtime => { port = runtime.httpPort; } });
    `], {
      cwd: root, stdout: 'ignore', stderr: 'pipe',
      env: { HOME: root, PATH: process.env.PATH, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root },
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 25000);
    try {
      const [code, log] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect(log).toContain('HTTP ready during ' + phase);
      expect(code, log).toBe(0);
      expect(log).toMatch(/state=\d+ms\(ok\)/);
      expect(log).toMatch(/stores=\d+ms\(ok\)/);
      expect(log).not.toContain('budget exceeded');
      expect(log).not.toMatch(/share\s+ERR/);
      expect(existsSync(join(root, 'nexus/restart-state.json'))).toBe(false);
    } finally {
      clearTimeout(timer);
      expect(sourceLogs().filter(file => !before.has(file))).toEqual([]);
    }
  }, 30000);
}

test('strict restart cleanup distinguishes ENOTDIR from ENOENT', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-state-'));
  const previous = getTestStateRoot();
  try {
    setTestStateRoot(root);
    expect(() => clearRestartState(true)).not.toThrow();
    writeFileSync(join(root, 'nexus'), 'not a directory');
    const exits: number[] = [];
    const handler = nexusSigint(code => exits.push(code), () => {});
    handler.onSignal();
    await handler.cleanup({ clearState: () => clearRestartState(true), drains: {},
      closeStores: () => {}, releaseLease: () => {} });
    expect(exits).toEqual([1]);

    rmSync(join(root, 'nexus'));
    mkdirSync(join(root, 'nexus/restart-state.json'), { recursive: true });
    const removal = nexusSigint(code => exits.push(code), () => {});
    removal.onSignal();
    await removal.cleanup({ clearState: () => clearRestartState(true), drains: {},
      closeStores: () => {}, releaseLease: () => {} });
    expect(exits).toEqual([1, 1]);
  } finally {
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});

for (const phase of ['boot', 'stores']) {
  test('guard reports every cleanup stage during ' + phase, async () => {
    const lines: string[] = [];
    const handler = nexusSigint(() => {}, line => lines.push(line), globalDeadlineFirst);
    handler.onSignal();
    if (phase === 'boot') await Bun.sleep(80);
    else await handler.cleanup({
      clearState: () => {}, drains: { watcher() {}, supervisor() {}, guardian() {}, share() {} },
      closeStores: () => new Promise(() => {}), releaseLease: () => {},
    });
    const log = lines.join();
    expect(log).toContain('budget exceeded');
    for (const name of ['state', 'watcher', 'supervisor', 'guardian', 'share', 'stores', 'lease']) {
      const status = phase === 'boot' || name === 'lease' ? 'not-started' : name === 'stores' ? 'pending' : 'ok';
      expect(log).toMatch(new RegExp(name + '=\\d+ms\\(' + status + '\\)'));
    }
  });
}
