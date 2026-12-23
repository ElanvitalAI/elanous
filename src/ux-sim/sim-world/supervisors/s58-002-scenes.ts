import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeSourceFileRaw } from '../../../graph-runner/app-build/source-file-json.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function runBunScript(script: string, envExtra: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, ['-e', script], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, ...envExtra },
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

export async function runMemberSessionSwap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = join(ctx.universeRoot, `s58-session-swap-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, 'member-session.json');
  const smallReplacement = join(dir, 'replacement-small.json');
  const smallReplacementInspect = join(dir, 'replacement-small-inspect.json');
  const cleanSource = join(dir, 'clean-source.json');
  const bigReplacement = join(dir, 'replacement-big.json');
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  writeFileSync(target, JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_originalToken123', expiresAt }), { mode: 0o600 });
  writeFileSync(smallReplacement, JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_swappedSmall789', expiresAt }), { mode: 0o600 });
  writeFileSync(smallReplacementInspect, JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_swappedSmallInspect', expiresAt }), { mode: 0o600 });
  writeFileSync(cleanSource, JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_cleanToken456', expiresAt }), { mode: 0o600 });
  writeFileSync(
    bigReplacement,
    JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_swappedBig999', expiresAt }) + ' '.repeat(5000),
    { mode: 0o600 },
  );

  const script = `
    import { mock } from 'bun:test';
    import * as fs from 'node:fs';
    const target = ${JSON.stringify(target)};
    const smallReplacement = ${JSON.stringify(smallReplacement)};
    const smallReplacementInspect = ${JSON.stringify(smallReplacementInspect)};
    const cleanSource = ${JSON.stringify(cleanSource)};
    const bigReplacement = ${JSON.stringify(bigReplacement)};
    let swapSource = smallReplacement;
    let swapped = false;
    let readBytesOnSwap = 0;
    let readFileSyncCalled = false;
    const targetFds = new Set();
    const origOpen = fs.openSync;
    const origRead = fs.readSync;
    const origReadFile = fs.readFileSync;
    const origClose = fs.closeSync;
    mock.module('node:fs', () => ({
      ...fs,
      openSync(p, flags, mode) {
        if (p === target && !swapped) {
          swapped = true;
          fs.renameSync(swapSource, target);
        }
        const fd = origOpen(p, flags, mode);
        if (p === target) targetFds.add(fd);
        return fd;
      },
      readSync(fd, buf, offset, length, position) {
        const n = origRead(fd, buf, offset, length, position);
        if (targetFds.has(fd)) readBytesOnSwap += n;
        return n;
      },
      readFileSync(p, opts) {
        if (p === target || targetFds.has(p)) readFileSyncCalled = true;
        return origReadFile(p, opts);
      },
      closeSync(fd) {
        targetFds.delete(fd);
        return origClose(fd);
      },
    }));
    const { readTuiMemberSession, inspectTuiMemberSessionFile } = await import('./src/tui/member-session-contract.js');
    const now = Date.now();

    // 1) Swap a valid small (<4 KiB) file between lstatSync and openSync: only FD identity check rejects this.
    swapSource = smallReplacement;
    swapped = false;
    const smallSwappedRead = readTuiMemberSession(target, now);

    // 2) Same small-file swap on inspectTuiMemberSessionFile must report unsafe.
    swapSource = smallReplacementInspect;
    swapped = false;
    const smallSwappedInspect = inspectTuiMemberSessionFile(target, now);

    // 3) Swap a >4 KiB file between lstatSync and openSync: bounded read must not exceed 4 KiB + 1 probe byte.
    swapSource = bigReplacement;
    swapped = false;
    readBytesOnSwap = 0;
    const bigSwappedRead = readTuiMemberSession(target, now);
    const bytesAfterBigSwap = readBytesOnSwap;

    // 4) Unswapped clean read of a valid session succeeds.
    fs.copyFileSync(cleanSource, target);
    swapped = true;
    const cleanRead = readTuiMemberSession(target, now);

    // 5) Big-file swap on inspectTuiMemberSessionFile must report unsafe and stay bounded.
    fs.writeFileSync(bigReplacement, JSON.stringify({ nexusUrl: 'https://nexus.example.test', sessionToken: 'aps_swappedBigAgain', expiresAt: new Date(now + 3600000).toISOString() }) + ' '.repeat(5000), { mode: 0o600 });
    swapSource = bigReplacement;
    swapped = false;
    readBytesOnSwap = 0;
    const inspected = inspectTuiMemberSessionFile(target, now);
    const bytesAfterInspectSwap = readBytesOnSwap;
    console.log(JSON.stringify({
      smallSwappedRead: smallSwappedRead ?? null,
      smallSwappedInspectState: smallSwappedInspect.state,
      bigSwappedRead: bigSwappedRead ?? null,
      bytesAfterBigSwap,
      cleanToken: cleanRead?.sessionToken ?? null,
      inspectedState: inspected.state,
      bytesAfterInspectSwap,
      readFileSyncCalled,
    }));
  `;
  const res = runBunScript(script);
  if (res.status !== 0) {
    return fail('member-session-swap-script-failed', { status: res.status, stderr: res.stderr });
  }
  const parsed = JSON.parse(res.stdout.trim()) as {
    smallSwappedRead: unknown;
    smallSwappedInspectState: string;
    bigSwappedRead: unknown;
    bytesAfterBigSwap: number;
    cleanToken: string | null;
    inspectedState: string;
    bytesAfterInspectSwap: number;
    readFileSyncCalled: boolean;
  };
  ctx.recorder.event('s58-002.member-session-swap', parsed);
  if (
    parsed.smallSwappedRead !== null
    || parsed.smallSwappedInspectState !== 'unsafe'
    || parsed.bigSwappedRead !== null
    || parsed.bytesAfterBigSwap > 4097
    || parsed.cleanToken !== 'aps_cleanToken456'
    || parsed.inspectedState !== 'unsafe'
    || parsed.bytesAfterInspectSwap > 4097
    || parsed.readFileSyncCalled
  ) {
    return fail('member-session-swap-accepted-swapped-file', parsed);
  }
  return { ok: true };
}

export async function runCredentialGrowDuringRead(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = join(ctx.universeRoot, `s58-cred-grow-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyPath = join(dir, 'relay.key');
  const winRoot = join(dir, 'win-nexus');
  mkdirSync(winRoot, { recursive: true, mode: 0o700 });
  const authKeyPath = join(winRoot, 'app-build-authority.key');

  writeFileSync(keyPath, 'emk_validKey1234567890\n', { mode: 0o600 });

  const script = `
    import { mock } from 'bun:test';
    import * as fs from 'node:fs';
    import { createHash } from 'node:crypto';
    const keyPath = ${JSON.stringify(keyPath)};
    const authKeyPath = ${JSON.stringify(authKeyPath)};
    const winRoot = ${JSON.stringify(winRoot)};
    const growOnce = new Set();
    const origFstat = fs.fstatSync;
    const origOpen = fs.openSync;
    const origRead = fs.readSync;
    const origReadFile = fs.readFileSync;
    const origClose = fs.closeSync;
    const fdToPath = new Map();
    const stats = {
      [keyPath]: { requestedBytes: 0, returnedBytes: 0, readFileSyncCalled: false },
      [authKeyPath]: { requestedBytes: 0, returnedBytes: 0, readFileSyncCalled: false },
    };
    mock.module('node:fs', () => ({
      ...fs,
      openSync(p, flags, mode) {
        const fd = origOpen(p, flags, mode);
        if (p === keyPath || p === authKeyPath) fdToPath.set(fd, p);
        return fd;
      },
      fstatSync(fd, opts) {
        const st = origFstat(fd, opts);
        const p = fdToPath.get(fd);
        if (p === keyPath && !growOnce.has(p)) {
          growOnce.add(p);
          fs.appendFileSync(p, ' '.repeat(5000));
        } else if (p === authKeyPath && !growOnce.has(p)) {
          growOnce.add(p);
          fs.appendFileSync(p, Buffer.alloc(17000, 0x41));
        }
        return st;
      },
      readSync(fd, buf, offset, length, position) {
        const p = fdToPath.get(fd);
        if (p && stats[p]) stats[p].requestedBytes += length;
        const n = origRead(fd, buf, offset, length, position);
        if (p && stats[p]) stats[p].returnedBytes += n;
        return n;
      },
      readFileSync(p, opts) {
        const mapped = typeof p === 'number' ? fdToPath.get(p) : p;
        if (mapped && stats[mapped]) stats[mapped].readFileSyncCalled = true;
        return origReadFile(p, opts);
      },
      closeSync(fd) {
        fdToPath.delete(fd);
        return origClose(fd);
      },
    }));
    const { readRelayMemberKeyFile } = await import('./src/relay/member-token-provider.js');
    const { loadAppBuildRunAuthorityKey } = await import('./src/nexus/apps/app-build-run-authority.js');

    let relayThrew = false;
    let relayResult = null;
    try {
      relayResult = readRelayMemberKeyFile(keyPath, { platform: 'linux' });
    } catch {
      relayThrew = true;
    }

    const dpapi = {
      protect: (b) => Buffer.from(b),
      unprotect: (b) => Buffer.from(b).subarray(0, 64),
    };
    const binding = Buffer.from(createHash('sha256').update('app-build-authority\\0' + authKeyPath).digest('hex'), 'hex');
    const rawKey = Buffer.alloc(32, 7);
    fs.writeFileSync(authKeyPath, Buffer.concat([Buffer.from('NEXUS-DPAPI-v1\\0'), binding, rawKey]), { mode: 0o600 });
    const winResult = loadAppBuildRunAuthorityKey(authKeyPath, { root: winRoot, platform: 'win32', dpapi, warn: () => {} });
    console.log(JSON.stringify({
      relayThrew,
      relayResult,
      relayReads: stats[keyPath],
      winResult: winResult ?? null,
      winReads: stats[authKeyPath],
    }));
  `;
  const res = runBunScript(script);
  if (res.status !== 0) {
    return fail('credential-grow-script-failed', { status: res.status, stderr: res.stderr });
  }
  const parsed = JSON.parse(res.stdout.trim()) as {
    relayThrew: boolean;
    relayResult: string | null;
    relayReads: { requestedBytes: number; returnedBytes: number; readFileSyncCalled: boolean };
    winResult: string | null;
    winReads: { requestedBytes: number; returnedBytes: number; readFileSyncCalled: boolean };
  };
  ctx.recorder.event('s58-002.credential-grow-during-read', parsed);
  if (
    !parsed.relayThrew
    || parsed.relayResult !== null
    || parsed.relayReads.readFileSyncCalled
    || parsed.relayReads.requestedBytes > 4097
    || parsed.relayReads.returnedBytes !== 4097
    || parsed.winResult !== null
    || parsed.winReads.readFileSyncCalled
    || parsed.winReads.requestedBytes > 16385
    || parsed.winReads.returnedBytes !== 16385
  ) {
    return fail('credential-grow-during-read-not-rejected', parsed);
  }
  return { ok: true };
}

export async function runPosixRawRootSymlink(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = join(ctx.universeRoot, `s58-posix-symlink-s${ctx.seed}-${ctx.engine}`);
  const realDir = join(dir, 'real-raw-root');
  const linkRoot = join(dir, 'linked-raw-root');
  mkdirSync(realDir, { recursive: true, mode: 0o700 });
  symlinkSync(realDir, linkRoot);

  const payload = JSON.stringify({ path: 'src/index.ts', content: 'export const ok = true;' });
  let posixReceipt: { path: string; sha256: string } | null = null;
  let posixErr: string | null = null;
  try {
    posixReceipt = writeSourceFileRaw(linkRoot, `run-s58-${ctx.seed}`, payload, 'linux');
  } catch (err) {
    posixErr = String(err);
  }

  let win32Threw = false;
  try {
    writeSourceFileRaw(linkRoot, `run-s58-win-${ctx.seed}`, payload, 'win32');
  } catch {
    win32Threw = true;
  }

  const canonicalReal = realpathSync(realDir);
  const pathInsideCanonical = posixReceipt !== null && posixReceipt.path.startsWith(canonicalReal) && existsSync(posixReceipt.path);
  const summary = { pathInsideCanonical, posixErr, win32Threw };
  ctx.recorder.event('s58-002.posix-raw-root-symlink', summary);
  if (!pathInsideCanonical || posixErr !== null || !win32Threw) {
    return fail('posix-raw-root-symlink-contract-failed', summary);
  }
  return { ok: true };
}

export async function runMacAxUnknownFirstEnable(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const script = `
    const { desktopPermissions } = await import('./apps/desktop/src/health-doctor.js');

    let screen = 'not-determined';
    let microphone = 'not-determined';
    let saved;
    const axPromptCalls = [];
    const mediaCalls = [];
    const openedUrls = [];
    const firstViews = [];

    const firstApp = desktopPermissions({
      version: '1.0.0',
      adHoc: () => true,
      load: () => saved,
      save(state) { saved = state; },
      log() {},
      open(url) { openedUrls.push(url); },
      os: {
        getMediaAccessStatus(key) { return key === 'screen' ? screen : microphone; },
        isTrustedAccessibilityClient(prompt) {
          if (prompt) axPromptCalls.push(prompt);
          return false;
        },
        async askForMediaAccess(kind) {
          mediaCalls.push('mic:' + kind);
          microphone = 'granted';
          return true;
        },
      },
      desktopCapturer: {
        async getSources() {
          mediaCalls.push('capture');
          screen = 'granted';
          return [];
        },
      },
    });
    await firstApp.navigate('enable', view => firstViews.push(view));

    let knownSaved = {
      version: '1.0.0',
      seen: false,
      enabled: false,
      axKnown: true,
      reset: [],
      pending: [],
      snapshot: { screen: 'granted', accessibility: 'denied', microphone: 'granted' },
    };
    const knownAxPromptCalls = [];
    const knownOpenedUrls = [];
    const knownViews = [];
    const knownApp = desktopPermissions({
      version: '1.0.0',
      adHoc: () => true,
      load: () => knownSaved,
      save(state) { knownSaved = state; },
      log() {},
      open(url) { knownOpenedUrls.push(url); },
      os: {
        getMediaAccessStatus() { return 'granted'; },
        isTrustedAccessibilityClient(prompt) {
          if (prompt) knownAxPromptCalls.push(prompt);
          return false;
        },
        async askForMediaAccess() { return true; },
      },
      desktopCapturer: {
        async getSources() { return []; },
      },
    });
    await knownApp.navigate('enable', view => knownViews.push(view));

    console.log(JSON.stringify({
      firstInitialAx: firstViews[0]?.rows?.accessibility ?? null,
      firstInitialMic: firstViews[0]?.rows?.microphone ?? null,
      firstFinalAx: firstViews.at(-1)?.rows?.accessibility ?? null,
      firstFinalInput: firstViews.at(-1)?.rows?.input ?? null,
      firstFinalScreen: firstViews.at(-1)?.rows?.screen ?? null,
      firstFinalMic: firstViews.at(-1)?.rows?.microphone ?? null,
      firstAxKnown: saved?.axKnown ?? null,
      firstAxRequestedAt: saved?.axRequestedAt ?? null,
      axPromptCount: axPromptCalls.length,
      openedUrls,
      mediaCalls,
      knownDeniedAx: knownViews.at(-1)?.rows?.accessibility ?? null,
      knownAxPromptCount: knownAxPromptCalls.length,
      knownOpenedUrls,
    }));
  `;
  const res = runBunScript(script);
  if (res.status !== 0) {
    return fail('mac-ax-unknown-script-failed', { status: res.status, stderr: res.stderr });
  }
  const parsed = JSON.parse(res.stdout.trim()) as {
    firstInitialAx: string | null;
    firstInitialMic: string | null;
    firstFinalAx: string | null;
    firstFinalInput: string | null;
    firstFinalScreen: string | null;
    firstFinalMic: string | null;
    firstAxKnown: boolean | null;
    firstAxRequestedAt: number | null;
    axPromptCount: number;
    openedUrls: string[];
    mediaCalls: string[];
    knownDeniedAx: string | null;
    knownAxPromptCount: number;
    knownOpenedUrls: string[];
  };
  ctx.recorder.event('s58-002.mac-ax-unknown-first-enable', parsed);
  if (
    parsed.firstInitialAx !== 'unknown'
    || parsed.firstInitialMic !== 'not-determined'
    || parsed.firstFinalAx !== 'unknown'
    || parsed.firstFinalInput !== 'unknown'
    || parsed.firstFinalScreen !== 'granted'
    || parsed.firstFinalMic !== 'granted'
    || parsed.firstAxKnown !== false
    || parsed.firstAxRequestedAt !== null
    || parsed.axPromptCount !== 0
    || parsed.openedUrls.length !== 0
    || parsed.mediaCalls.join(',') !== 'capture,mic:microphone'
    || parsed.knownDeniedAx !== 'denied'
    || parsed.knownAxPromptCount !== 0
    || parsed.knownOpenedUrls.length !== 1
    || parsed.knownOpenedUrls[0] !== 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
  ) {
    return fail('mac-ax-unknown-first-enable-mismatch', parsed);
  }
  return { ok: true };
}

export async function runGcpKeylessStopGuardWiredOrRemoved(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = join(ctx.universeRoot, `s58-gcp-guard-s${ctx.seed}-${ctx.engine}`);
  const bin = join(dir, 'bin');
  const credFile = join(dir, 'actor.json');
  const delLog = join(dir, 'delete.log');
  const guardLog = join(dir, 'guard.log');
  mkdirSync(bin, { recursive: true });
  writeFileSync(credFile, JSON.stringify({ type: 'external_account' }), { mode: 0o600 });

  const fakeGcloud = `#!/bin/bash
case "$*" in
  *"instances describe"*--format=json*)
    if [[ \${ELANOUS_SIM_NO_KEEP_ON:-0} == 1 ]]; then
      echo '{"labels":{"owner":"guardian-spot","elanous-host":"spot-sim1"}}'
    else
      echo '{"labels":{"owner":"guardian-spot","elanous-host":"spot-sim1","elanous-keep-on":"true"}}'
    fi
    ;;
  *"instances describe"*)
    printf 'guardian-spot\\tspot-sim1\\n'
    ;;
  *"instances delete"*)
    echo deleted >> "${delLog}"
    ;;
  *)
    echo "[]"
    ;;
esac
`;
  writeFileSync(join(bin, 'gcloud'), fakeGcloud);
  chmodSync(join(bin, 'gcloud'), 0o755);

  const helper = join(dir, 'keyless-helper.sh');
  const envScript = join(REPO, 'scripts/lib/gcp-keyless-env.ts');
  writeFileSync(helper, `#!/bin/bash
if [[ $1 == --stop-guard ]]; then
  echo "guard-called" >> "${guardLog}"
  if [[ \${ELANOUS_SIM_FAIL_GUARD:-0} == 1 ]]; then
    echo "refused: simulated guard failure" >&2
    exit 3
  fi
  exec ${JSON.stringify(process.execPath)} ${JSON.stringify(envScript)} --stop-guard
fi
echo "export GCP_AUTH_MODE=wif"
echo "export GCP_KEEP_ON_LABELS=elanous-keep-on,keep-on"
echo "export CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE=${credFile}"
echo "export GOOGLE_APPLICATION_CREDENTIALS=${credFile}"
`);
  chmodSync(helper, 0o755);

  const spotActuator = join(REPO, 'scripts/res/spot-actuator.sh');
  const offer = JSON.stringify({ provider: 'gcp', zone: 'us-central1-a', project: 'sim-proj', impersonate: 'sim-actor@sim.iam.gserviceaccount.com' });
  const baseEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    ELANOUS_CLOUD_CLI_DIR: bin,
    ELANOUS_GCP_KEYLESS_ENV: helper,
    ELANOUS_GCP_PROJECT: 'sim-proj',
  };
  const act = spawnSync('bash', [spotActuator, 'terminate', 'spot-sim1', offer], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 20_000,
    env: baseEnv,
  });
  const guardCallsAfterKeepOn = existsSync(guardLog);

  const actFailGuard = spawnSync('bash', [spotActuator, 'terminate', 'spot-sim1', offer], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...baseEnv, ELANOUS_SIM_NO_KEEP_ON: '1', ELANOUS_SIM_FAIL_GUARD: '1' },
  });

  const summary = {
    rc: act.status,
    deleted: existsSync(delLog),
    stderr: act.stderr.trim(),
    guardCallsAfterKeepOn,
    failGuardRc: actFailGuard.status,
    failGuardStderr: actFailGuard.stderr.trim(),
  };
  ctx.recorder.event('s58-002.gcp-keyless-stop-guard', summary);
  if (
    act.status !== 3
    || existsSync(delLog)
    || !act.stderr.includes('keep-on')
    || !guardCallsAfterKeepOn
    || actFailGuard.status !== 3
    || !actFailGuard.stderr.includes('simulated guard failure')
  ) {
    return fail('gcp-keyless-stop-guard-not-wired', summary);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'member-session-swap',
    title: 'Reject TUI member session file swapped between lstat and open',
    run: runMemberSessionSwap,
  },
  {
    id: 'credential-grow-during-read',
    title: 'Reject relay key and DPAPI authority key that grow past byte limit after fstat',
    run: runCredentialGrowDuringRead,
  },
  {
    id: 'posix-raw-root-symlink',
    title: 'Allow POSIX symlinked raw root while rejecting win32 symlinked raw root',
    run: runPosixRawRootSymlink,
  },
  {
    id: 'mac-ax-unknown-first-enable',
    title: 'Preserve accessibility=unknown on first enable when AX trust is false without prior evidence',
    run: runMacAxUnknownFirstEnable,
  },
  {
    id: 'gcp-keyless-stop-guard-wired-or-removed',
    title: 'Verify spot-actuator terminate invokes gcpStopGuard via gcp-keyless-env --stop-guard',
    run: runGcpKeylessStopGuardWiredOrRemoved,
  },
  {
    id: 'S58-002-SCENES',
    title: 'Run all five S58-002 scenes for repaired review findings',
    async run(ctx) {
      const checks: Array<[string, (c: SimWorldScenarioContext) => Promise<SimWorldScenarioOutcome>]> = [
        ['member-session-swap', runMemberSessionSwap],
        ['credential-grow-during-read', runCredentialGrowDuringRead],
        ['posix-raw-root-symlink', runPosixRawRootSymlink],
        ['mac-ax-unknown-first-enable', runMacAxUnknownFirstEnable],
        ['gcp-keyless-stop-guard-wired-or-removed', runGcpKeylessStopGuardWiredOrRemoved],
      ];
      for (const [id, fn] of checks) {
        const outcome = await fn(ctx);
        if (!outcome.ok) {
          return fail(`subscene-${id}-failed`, { id, outcome });
        }
      }
      return { ok: true };
    },
  },
];
