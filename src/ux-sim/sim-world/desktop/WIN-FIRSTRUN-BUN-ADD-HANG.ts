// WIN-FIRSTRUN-BUN-ADD-HANG — the Windows first run installs its CLI with no npm registry, and a stalled install ends whole.
// Found 12-18 (Azure D2s · fresh Windows 11 · 0.4.18-preview and the signed 0.4.18): install.ps1's `bun add --offline` failed on
// the empty bun cache, the registry road (~700 packages · 1.4 GB) ran 25 min+, the app's 15 min timeout ended PowerShell only,
// bun.exe kept fetching, no daemon → no app feature and no update check.
// Real parts: the real native host (apps/desktop/src/first-run-win-native.ts) with the real policy, the real install.ps1 text,
// the real bundle-cli-deps pipeline; the PowerShell child, taskkill and bun are fakes that act as they did on the VM.
// C1 the app hands install.ps1 its own package (-Source …\resources\cli\elanous.tgz) and install.ps1 reads the bundled cache
//    next to it before any registry road · C2 the build packs a cache that proved an offline install (no package copy) ·
// C3 an installer that never ends → taskkill /T on its pid + the line that names the registry and the proxy — mutation: the old
//    `child.kill()` alone leaves the tree (RED). 🔗 내부 문서 `DESKTOP-APP`
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SimWorldScenario } from '../types.js';
import { bundleCliDeps, DEPS_CACHE_NAME } from '../../../../apps/desktop/scripts/bundle-cli-deps.js';
import { firstRunPolicy, type KitRun } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, installTimeoutDetail, nativeFallbackPolicy, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BUNDLED = 'C:\\Users\\staff01\\AppData\\Local\\Programs\\Elanous\\resources\\cli\\elanous.tgz';

type Spawned = { cmd: string; args: string[] };

/** One native install whose installer never finishes; `killTree=false` replays the old `child.kill()` (the mutation). */
async function stalledInstall(root: string, killTree: boolean): Promise<{ detail: string; spawned: Spawned[]; orphan: boolean }> {
  const spawned: Spawned[] = [];
  let installer: (EventEmitter & Record<string, unknown>) | undefined;
  let orphan = true;
  const spawnImpl = ((cmd: string, args: string[]) => {
    spawned.push({ cmd, args: [...args] });
    if (cmd === 'taskkill.exe') {
      // taskkill /T ends bun.exe with PowerShell: nothing keeps fetching
      orphan = !args.includes('/T');
      setTimeout(() => installer?.emit('close', 1), 0);
      const k = new EventEmitter(); setTimeout(() => k.emit('exit', 0), 0); return k;
    }
    const c = new EventEmitter() as EventEmitter & Record<string, unknown>;
    Object.assign(c, { stdout: new PassThrough(), stderr: new PassThrough(), pid: 6120 });
    // the old timeout: PowerShell closes, its bun.exe child keeps running (orphan stays true)
    c.kill = () => { setTimeout(() => c.emit('close', null), 0); return true; };
    installer = c;
    setTimeout(() => (c.stderr as PassThrough).write('dependencies not in the local bun cache - fetching them from the npm registry\n'), 0);
    return c;
  }) as unknown as Spawn;
  const host = createNativeHost({
    policy: firstRunPolicy(), native: { ...nativeFallbackPolicy(), installTimeoutMs: 20 },
    localAppData: join(root, 'Local'), home: join(root, 'home'), spawnImpl,
    env: { ...process.env, SystemRoot: 'C:\\Windows', ProgramFiles: '', LOCALAPPDATA: '' }, which: () => null, shellExists: () => false,
    installerText: () => "$bunVersion = '1.4.2'\n", installClock: { now: () => 0, every: () => () => undefined },
    fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch,
  });
  const run = { mode: 'elevate', onLine: () => undefined, onProgress: () => undefined,
    cliPackage: { version: '0.4.19', installer: 'install.sh', tarball: BUNDLED } } as unknown as KitRun;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: killTree ? 'win32' : 'linux' });
  try {
    const r = await host.install(run, ['virtualization']);
    return { detail: r.detail ?? '', spawned, orphan };
  } finally { Object.defineProperty(process, 'platform', platform); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-FIRSTRUN-BUN-ADD-HANG',
  title: 'Windows first run: CLI dependencies from the bundled cache; a stalled install ends whole with a line that names the registry',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'win-firstrun-hang-'));
    try {
      // C1 — the app's own package goes to -Source; install.ps1 looks for the cache beside it, offline first, registry last
      const probe = await stalledInstall(join(work, 'c1'), true);
      const installerArgs = probe.spawned.find((s) => s.cmd !== 'taskkill.exe')?.args ?? [];
      const ps1 = readFileSync(join(REPO, 'scripts/install.ps1'), 'utf8');
      const beside = ps1.includes(`Join-Path (Split-Path -Parent $Source) '${DEPS_CACHE_NAME}'`);
      const cacheSet = ps1.indexOf('$env:BUN_INSTALL_CACHE_DIR = $bundledDepsCache');
      const offline = ps1.indexOf('bun add --no-save --offline $installTarball');
      const order = cacheSet >= 0 && cacheSet < offline && offline < ps1.search(/& bun add --no-save \$installTarball/);
      ctx.recorder.event('desktop.win-firstrun.bundled-cache-road', { source: installerArgs.includes(BUNDLED), beside, order });
      if (!installerArgs.includes('-Source') || !installerArgs.includes(BUNDLED) || !beside || !order) {
        return { ok: false, diff: `bundled road: args=${installerArgs.join(' ')} beside=${beside} order=${order}` };
      }

      // C2 — the build packs only a cache that installed the package offline, without the package's own copy
      const root = join(work, 'tree');
      mkdirSync(join(root, 'dist'), { recursive: true });
      writeFileSync(join(root, 'dist', 'elanous.tgz'), 'pkg');
      const calls: string[][] = [];
      const options = { os: 'win32', cpu: 'x64', root, bun: 'bun' };
      const run: NonNullable<Parameters<typeof bundleCliDeps>[1]> = (cmd, args, o) => {
        calls.push([cmd, ...args]);
        if (cmd === 'tar') { writeFileSync(args[1]!, 'archive'); return { status: 0, stderr: '' }; }
        for (const e of ['@T@pkg@@@1', 'yaml@2.8.3@@@1']) mkdirSync(join(o.env.BUN_INSTALL_CACHE_DIR!, e), { recursive: true });
        mkdirSync(join(o.cwd, 'node_modules/elanous/bin'), { recursive: true });
        writeFileSync(join(o.cwd, 'node_modules/elanous/bin/elanous.mjs'), '');
        return { status: 0, stderr: '' };
      };
      const out = bundleCliDeps(options, run);
      const offlineProof = calls.some((c) => c[0] === 'bun' && c.includes('--offline') && c.includes('win32'));
      const packed = calls.find((c) => c[0] === 'tar')?.slice(5) ?? [];
      ctx.recorder.event('desktop.win-firstrun.cache-packed', { offlineProof, packed });
      if (out !== join(root, 'dist', DEPS_CACHE_NAME) || !offlineProof || packed.join() !== './yaml@2.8.3@@@1') {
        return { ok: false, diff: `cache pack: out=${out} offline=${offlineProof} packed=${packed.join()}` };
      }

      // An interrupted repack must not leave a file that suppresses first-run cache repair.
      let interrupted = false;
      try {
        bundleCliDeps(options, (cmd, args, opts) => {
          const result = run(cmd, args, opts);
          return cmd === 'tar' ? { status: null, stderr: 'interrupted' } : result;
        });
      } catch (error) {
        if (!(error instanceof Error && error.message.includes('packing'))) throw error;
        interrupted = true;
      }
      if (!interrupted || existsSync(out)) return { ok: false, diff: 'interrupted cache pack accepted or partial archive left behind' };

      // C3 — the stalled installer ends whole and the person reads what to check
      const tree = probe;
      const kill = tree.spawned.find((s) => s.cmd === 'taskkill.exe')?.args.join(' ');
      ctx.recorder.event('desktop.win-firstrun.timeout-tree', { kill, orphan: tree.orphan });
      if (kill !== '/PID 6120 /T /F' || tree.orphan || tree.detail !== installTimeoutDetail(20) || !tree.detail.includes('registry.npmjs.org')) {
        return { ok: false, diff: `timeout: kill=${kill} orphan=${tree.orphan} detail=${tree.detail}` };
      }
      // C3 mutation — the old child.kill() alone: bun.exe stays (orphan) → RED
      const old = await stalledInstall(join(work, 'mutation'), false);
      ctx.recorder.event('desktop.win-firstrun.timeout-mutation', { orphan: old.orphan });
      if (!old.orphan) return { ok: false, diff: 'mutation (child.kill only) did not leave the orphan — the scene cannot tell the fix apart' };
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
