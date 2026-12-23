import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { nexusSigint } from '../../../nexus/sigint.js';
import { clearRestartState } from '../../../nexus/supervisor/graceful-exit.js';
import type { SimWorldScenario } from '../types.js';

export async function signalProbe(failClose: boolean) {
  const events = new EventEmitter();
  const exits: number[] = [];
  const lines: string[] = [];
  const limits = { budgetMs: 500, stepMs: 30 };
  const handler = nexusSigint(code => exits.push(code), line => lines.push(line), limits);
  events.once('SIGINT', handler.onSignal);
  const start = performance.now();
  events.emit('SIGINT');
  let unblock!: () => void;
  const barrier = new Promise<void>(resolve => { unblock = resolve; });
  let closed = false;
  if (handler.signal.aborted) await handler.cleanup({
    clearState: () => {},
    drains: {
      supervisor: () => barrier,
      guardian: () => unblock(),
      share: () => new Promise<void>(() => {}),
    },
    closeStores: () => {
      if (failClose) throw new Error('db close failed');
      closed = true;
    },
    releaseLease: () => {},
  });
  handler.dispose();
  return { exits, closed, lines, withinBudget: performance.now() - start < limits.budgetMs };
}

async function runHttpReadySigintProbe(phase: 'restore' | 'share import', root: string) {
  const nexusDir = new URL('../../../nexus/', import.meta.url).pathname;
  const modulePath = (file: string) => JSON.stringify(join(nexusDir, file));
  const child = Bun.spawn([process.execPath, '-e', `
    import { spyOn } from 'bun:test';
    import * as restore from ${modulePath('supervisor/restore-state.ts')};
    import { nexusSigint } from ${modulePath('sigint.ts')};
    import { nexusRestartStatePath, setTestStateRoot } from ${modulePath('paths.ts')};
    import { writeFileSync } from 'node:fs';
    setTestStateRoot(process.env.HOME);
    let httpReady = false;
    let port;
    const stall = async () => {
      writeFileSync(nexusRestartStatePath(), '{}');
      if (!httpReady || port !== 41234) process.exit(2);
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
    await runNexus({ headless: true, isolatedSigint, httpHost: '127.0.0.1', httpStartPort: 41234,
      startNexusHttpServerFn: () => { httpReady = true; return { port: 41234, hostname: '127.0.0.1', url: 'http://127.0.0.1:41234', stop() {} }; },
      toolCwd: process.cwd(), skipRuntimeApi: true, skipHeadlessSetupCheckForTesting: true, autoMountShare: ${phase === 'share import'},
      autoStartDaemonTab: false, autoStartChannelBots: false, autoStartPwaHostTab: false,
      onRuntimeSidecarWrite: runtime => { port = runtime.httpPort; } });
  `], {
    cwd: root, stdout: 'ignore', stderr: 'pipe',
    env: { HOME: root, PATH: process.env.PATH, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root },
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
  try {
    const [code, log] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    const ok = log.includes('HTTP ready during ' + phase)
      && code === 0
      && /state=\d+ms\(ok\)/.test(log)
      && /stores=\d+ms\(ok\)/.test(log)
      && !log.includes('budget exceeded')
      && !/share\s+ERR/.test(log)
      && !existsSync(join(root, 'nexus/restart-state.json'));
    return { phase, ok, code, log };
  } finally {
    clearTimeout(timer);
  }
}

async function strictClearStateProbe(root: string) {
  const previous = getTestStateRoot();
  setTestStateRoot(root);
  try {
    const enoentExits: number[] = [];
    const missing = nexusSigint(code => enoentExits.push(code), () => {});
    missing.onSignal();
    await missing.cleanup({ clearState: () => clearRestartState(true), drains: {}, closeStores: () => {}, releaseLease: () => {} });

    writeFileSync(join(root, 'nexus'), 'not a directory');
    const enotdirExits: number[] = [];
    const notDir = nexusSigint(code => enotdirExits.push(code), () => {});
    notDir.onSignal();
    await notDir.cleanup({ clearState: () => clearRestartState(true), drains: {}, closeStores: () => {}, releaseLease: () => {} });

    rmSync(join(root, 'nexus'));
    mkdirSync(join(root, 'nexus/restart-state.json'), { recursive: true });
    const eisdirExits: number[] = [];
    const isDir = nexusSigint(code => eisdirExits.push(code), () => {});
    isDir.onSignal();
    await isDir.cleanup({ clearState: () => clearRestartState(true), drains: {}, closeStores: () => {}, releaseLease: () => {} });

    const ok = enoentExits.join() === '0' && enotdirExits.join() === '1' && eisdirExits.join() === '1';
    return { ok, enoentExits, enotdirExits, eisdirExits };
  } finally {
    setTestStateRoot(previous ?? null);
  }
}

async function guardStagesProbe() {
  const stages = ['state', 'watcher', 'supervisor', 'guardian', 'share', 'stores', 'lease'] as const;
  const limits = { budgetMs: 40, stepMs: 100 };
  const results = await Promise.all((['boot', 'stores'] as const).map(async phase => {
    const lines: string[] = [];
    const handler = nexusSigint(() => {}, line => lines.push(line), limits);
    handler.onSignal();
    if (phase === 'boot') await Bun.sleep(80);
    else await handler.cleanup({
      clearState: () => {}, drains: { watcher() {}, supervisor() {}, guardian() {}, share() {} },
      closeStores: () => new Promise(() => {}), releaseLease: () => {},
    });
    const log = lines.join();
    const ok = log.includes('budget exceeded') && stages.every(name => {
      const status = phase === 'boot' || name === 'lease' ? 'not-started' : name === 'stores' ? 'pending' : 'ok';
      return new RegExp(`${name}=\\d+ms\\(${status}\\)`).test(log);
    });
    return { phase, ok, log };
  }));
  return { ok: results.every(r => r.ok), results };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-NEXUS-SIGINT-CLEANUP-8S-FLAKE-PROOF',
  title: 'SIGINT drains overlap and optional timeouts preserve a clean exit',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'sigint-proof-'));
    const restoreRoot = join(root, 'restore');
    const shareRoot = join(root, 'share');
    const strictRoot = join(root, 'strict');
    mkdirSync(restoreRoot, { recursive: true });
    mkdirSync(shareRoot, { recursive: true });
    mkdirSync(strictRoot, { recursive: true });
    try {
      const [clean, failed, bootRestore, bootShare, strictClear, guardStages] = await Promise.all([
        signalProbe(false),
        signalProbe(true),
        runHttpReadySigintProbe('restore', restoreRoot),
        runHttpReadySigintProbe('share import', shareRoot),
        strictClearStateProbe(strictRoot),
        guardStagesProbe(),
      ]);
      ctx.recorder.event('sigint', { clean, failed, bootRestore, bootShare, strictClear, guardStages });
      const ok = clean.exits.join() === '0' && clean.closed && clean.withinBudget
        && clean.lines.length === 1 && /warning.*supervisor=\d+ms\(ok\).*share=\d+ms\(timeout\)/.test(clean.lines[0]!)
        && failed.exits.join() === '1' && !failed.closed && failed.lines.join().includes('db close failed')
        && bootRestore.ok && bootShare.ok && strictClear.ok && guardStages.ok;
      return { ok, diff: ok ? '' : JSON.stringify({ clean, failed, bootRestore, bootShare, strictClear, guardStages }), reason: 'SIGINT exit codes, overlap and timings' };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
