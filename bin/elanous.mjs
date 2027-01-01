#!/usr/bin/env bun
// ⛔ 이 파일이 **배포 엔트리**다. `src/index.ts` 는 여기서 import 되므로 그쪽의
//   `import.meta.main` 은 항상 false — 실행은 여기서 명시적으로 건다(#6701 회귀).
// ⛔ 워커 스레드 안에서 이 파일이 «다시 적재» 되면 CLI 를 걸지 않는다 — `harness progress` 하위 조회는
//   전용 엔트리(`../src/harness/progress-worker-entry.ts`)를 직접 적재하므로 이 파일은 조회를 담당하지 않는다(HARNESS-PROGRESS-HANG).
// Refuse a test's command that would use the installed settings, before watchdogs, installed entry handling, or dispatch.
if (Bun.isMainThread && (await import('../src/instance/test-process-signal.ts')).testProcessSignal()) (await import('../src/instance/test-cli-boot.ts')).guardTestCliBoot();
// A copy started on the person's Bun (a start-up definition of an earlier release) moves to its own Bun first, before anything listens.
const ownBun = await import('../src/nexus/install/own-bun.ts');
ownBun.moveToOwnBun(import.meta.dir);
if (process.argv[process.argv.indexOf('nexus') + 1] === 'run' && process.argv.includes('nexus')) ownBun.retryOwnBun(import.meta.dir);
const { enterCompiledCli, pinInstalledEntry, putCompiledAside } = await import('../src/version/directory-lease.ts');
// ELN-COMPILED-AT-INSTALL: a version compiled after its install goes on in that file.
enterCompiledCli(import.meta.dir);
// Pin the resolved tree for every installed CLI, including watchdog children.
pinInstalledEntry(import.meta.dir);
// Hide Windows consoles before any CLI or daemon child starts.
(await import('../src/platform/windows-child-hide.ts')).installWindowsChildHide();
const { shouldRunCliEntry } = await import('../src/harness/progress-worker-runtime.ts');
// SERVICE-IN-ONE-FILE: the Windows app's service starts in one file instead of thousands.
const { runServiceFile, serviceFile, serviceMayFallback, recordServiceFallback } = await import('../src/version/service-file.ts');
const markServiceStarted = () => { if (globalThis.__elnService) globalThis.__elnServiceStarted = true; };
const inOneFile = Bun.isMainThread ? serviceFile(import.meta.dir) : null;
if (!inOneFile && Bun.isMainThread) await recordServiceFallback(import.meta.dir);
const ranInOneFile = inOneFile ? await runServiceFile(import.meta.dir, inOneFile) : false;
if (ranInOneFile) {
  // The bundled entry completed the command.
} else if (process.argv[2] === 'node-script' && Bun.isMainThread) {
  // A graph node's own script: no command line of ours, no watchdog, as when it was `bun <file>`.
  const { runNodeScript } = await import('../src/version/node-script.ts');
  try { await runNodeScript(); }
  catch (error) { putCompiledAside(import.meta.dir, error); throw error; }
} else if (!shouldRunCliEntry()) {
  // 워커 문맥: 이 스레드는 하위 조회만 한다 — 대시보드·provider 선택·명령 디스패치를 다시 걸면 관측이 멈춘다.
} else {
  // Other bundled commands retain their existing boundary; these three may retry registry loading.
  if (!serviceMayFallback()) markServiceStarted();
  const { installCliShutdown, needsCliWatchdog, runCliWatchdog } = await import('../src/cli/cli-shutdown.ts');
  const { installTestParentWatch } = await import('../src/instance/test-parent-watch.ts');
  const args = process.argv.slice(2);
  if (needsCliWatchdog(args)) {
    markServiceStarted();
    await runCliWatchdog();
  } else {
    installTestParentWatch({ argv: process.argv, env: process.env });
    const { installCliSpawnLedger } = await import('../src/cli/cli-spawn-ledger.ts');
    const setSpawnRoute = installCliSpawnLedger(args);
    installCliShutdown(args);
    // STDOUT-PIPE-CUT: a listing over 64 KiB reaches a slower reader whole.
    (await import('../src/cli/stdout-flush.ts')).installPipeSafeConsole();
    try { await dispatch(setSpawnRoute); }
    catch (error) { putCompiledAside(import.meta.dir, error); throw error; }
  }
}

async function dispatch(setSpawnRoute) {
  // Forwarders bypass the regular parser, so restricted roots must return to it.
  const forwardedRootRestricted = async (args) => {
    const { FEATURE_ACCESS_RESTRICTED } = await import('../src/members/feature-access-index.ts');
    if (FEATURE_ACCESS_RESTRICTED.length === 0) return false; // 출처: empty list means there are no restricted roots.
    const { lightCliRoot } = await import('../src/cli/light-entry-route.ts');
    const root = lightCliRoot(args);
    return root === 'help' || (root !== undefined && FEATURE_ACCESS_RESTRICTED.includes(root));
  };
  if (process.env.ELANOUS_TRACK?.trim().toUpperCase() === 'CLAUDE-OP' && !(await forwardedRootRestricted(process.argv.slice(2)))) {
    const { forwardClaudeOp } = await import('../src/proxy/ssh-forward.ts');
    markServiceStarted();
    const status = forwardClaudeOp(process.argv.slice(2));
    if (status !== undefined) {
      process.exitCode = status;
      return;
    }
  }
  const { prependElanousBinToPath } = await import('../src/instance/cli-bin.ts');
  prependElanousBinToPath(process.env);
  if (process.env.CODEX_HOME) (await import('../src/oauth/bare-codex-home.ts')).forgetBareCodexHome(process.env);
  // REMOTE-CHILD-TEST-UNIVERSE: a test/sim parent's child on a worker host refuses to boot in the host's operational root.
  if (process.env.ELANOUS_REMOTE_UNIVERSE) await (await import('../src/worker/remote-universe.ts')).assertRemoteUniverseBoot();
  // REMOTE-HAND-HQ-LEDGER-VIEW: a remote hand's seat folder wrapper (.hq-bin/eln) is its HQ mark even when the tab was reopened
  // with a plain command (loop-stall restart · host move · reboot) — adopt it before anything reads a ledger.
  const versionOnly = process.argv.length === 3 && (process.argv[2] === '--version' || process.argv[2] === '-V'); // 출처: the entry and one version option occupy three argv slots.
  if (!versionOnly && !process.env.ELANOUS_HQ_ELN && process.cwd().includes('/seats/')) (await import('../src/kit/remote-hand/cli-forward.ts')).adoptRemoteHandMark(process.env);
  if (versionOnly) {
    // `<version> <YYMMDD_HHMM in KST> <sha>`. The stamp is omitted for legacy packages without build time.
    const { cliVersionLine } = await import('../src/version/build-stamp.ts');
    console.log(cliVersionLine());
  } else if (process.argv[2] === 'gh' && (process.env.ELN_GH_SHIM_ACTIVE === '1' || process.argv[3] === '--eln-door-probe') && !(await forwardedRootRestricted(process.argv.slice(2)))) {
    // GH-PROXY-LAYER: the PATH gh shim (bin/gh-shim/gh) lands here — the transparent governed door, before any registry loads.
    const { runGhShimDoorCli } = await import('../src/cli/gh-door-cli.ts');
    process.exitCode = await runGhShimDoorCli(process.argv.slice(3));
  } else if (process.argv[2] === 'offload') {
    // HEAVY-OFFLOAD: the PATH shims (bin/offload-shim) land here — no command registry load for a shimmed `bun test`.
    const { runOffloadCli } = await import('../src/kit/heavy-offload/cli.ts');
    process.exitCode = await runOffloadCli(process.argv.slice(3));
  } else if (process.env.ELANOUS_HQ_ELN && (await import('../src/kit/remote-hand/cli-forward.ts')).remoteHandCliForward(process.argv.slice(2), process.env) && !(await forwardedRootRestricted(process.argv.slice(2)))) {
    // REMOTE-HAND-HQ-STATE: a remote hand's msg|work|release|checklist go to HQ through its wrapper (a nested zsh hid it on PATH).
    const forward = await import('../src/kit/remote-hand/cli-forward.ts');
    markServiceStarted();
    process.exitCode = forward.runRemoteHandCliForward(forward.remoteHandCliForward(process.argv.slice(2), process.env));
  } else {
    // `els` is the argv0 alias of `elanous side` (same package, same entry).
    const invokedAsEls = process.argv[1]?.split(/[\\/]/).pop()?.replace(/\.(mjs|cjs|js)$/, '') === 'els';
    if (invokedAsEls) process.argv.splice(2, 0, 'side');
    const { FEATURE_ACCESS_RESTRICTED } = await import('../src/members/feature-access-index.ts');
    // CLI-LAZY-IMPORT — root help is the only answer that needs the whole command tree; it is cached per code version
    // under the universe's state root (src/cli/help-cache.ts · key = sources + HEAD + output shape · stale = miss).
    const unrestricted = FEATURE_ACCESS_RESTRICTED.length === 0; // 출처: generated index contains all non-open or invalid rows.
    const fastRouter = process.env.ELANOUS_FAST_ROUTER !== '0' && process.env.ELANOUS_FAST_ROOT !== '0';
    const rootHelp = unrestricted && fastRouter && process.argv.length === 3
      && ['--help', '-h', '--help-all'].includes(process.argv[2]);
    let helpServed = false;
    if (rootHelp) {
      const helpCache = await import('../src/cli/help-cache.ts');
      const { effectiveInstanceRoot } = await import('../src/instance/resolve.ts');
      const stateRoot = effectiveInstanceRoot();
      const key = helpCache.helpCacheKey({ packageRoot: `${import.meta.dir}/..`, args: process.argv.slice(2), env: process.env, stdout: process.stdout });
      const cached = helpCache.readHelpCache(stateRoot, key);
      if (cached !== undefined) { process.stdout.write(cached); helpServed = true; }
      else helpCache.captureHelpOutput(stateRoot, key);
    }
    let route;
    if (!helpServed && fastRouter) {
      const light = await import('../src/cli/light-entry-route.ts');
      const args = process.argv.slice(2);
      route = light.selectLightCliRoute(args);
      const root = !unrestricted ? light.lightCliRoot(args) : undefined;
      if (root && FEATURE_ACCESS_RESTRICTED.includes(root)) route = undefined;
    }
    if (route === 'loop-dump') (await import('../src/cli/loop-rss-runtime.ts')).applyLoopRssRuntime();
    if (helpServed) {
      // served from the help cache — no registrar loaded
    } else if (route) {
      const { runLightCli } = await import('../src/light-cli.ts');
      markServiceStarted();
      await runLightCli(route);
    } else {
      const { selectedIndexFastRoot, selectedIndexNextTuiRoot } = await import('../src/cli/index-root-selection.ts');
      const argv = process.argv.slice(2);
      const indexFast = selectedIndexFastRoot(argv, process.env.ELANOUS_TEST_FLAG_AUDIT === '1') || selectedIndexNextTuiRoot(argv);
      setSpawnRoute(indexFast ? 'index-fast' : 'full');
      const { runCli } = await import('../src/index.ts');
      markServiceStarted();
      await runCli();
    }
  }
}
