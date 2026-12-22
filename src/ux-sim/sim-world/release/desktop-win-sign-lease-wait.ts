import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderSecretEnvExports } from '../../../nexus/config/secrets/env-import.js';
import { createRun, desktopReleaseWarning, loadRun, resumeFrom, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { isVmLive, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases, type VmCloud } from '../../../res-graphs/vm-lease.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { leasePolicy } from '../../../../scripts/release-loop/desktop-sign-lease.js';
import { decodePowerShellCommand, resumeRemoteBuild, runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { fakeScp } from '../../../../scripts/release-loop/desktop-win-sign-scp.fixture.js';
import type { SimWorldScenario } from '../types.js';

const SIGN = 'desktop-win-sign';
const WINDOWS_FEED = ['desktop-win-feed-stage', 'desktop-feed-publish'];
/** Release steps that must finish whatever happens to the Windows signature. */
const REST = ['docs', 'rail', 'els-restart', 'update-all'];
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

/** What the 12-22 rehearsal host printed: a harmless notice on stderr, the cause on stdout. */
const NO_SDK_ERR = 'Error: Cannot find native binding.\n    at extractFile (node_modules\\electron\\install.js:82:11)\nerror: script "dist:win:signed" exited with code 1';
const NO_SDK_OUT = `  signing with Azure Trusted Signing  path=release\\win-unpacked\\Elanous.exe\n      No .NET SDKs were found.\n${'https://aka.ms/dotnet/sdk-not-found\n'.repeat(2)}Exception: Failed to install package: sign 0.9.1-beta.24469.1\n`;

/** The real release executor, sign node and lease ledger. Only the cloud, the VM transport, the secret store and the clock are fake. */
/** The host's side of the question, as the script asks for it: the last characters only, of stdout and of stderr. More than maxBytes ends ssh without an answer. */
function tailOf(text: string, script: string, maxBytes: number): string {
  const tail = text.slice(-Number(/\$text\.Length - (\d+)\)/.exec(script)?.[1] ?? text.length));
  assert.ok(text.length > maxBytes && 2 * Buffer.byteLength(tail) < maxBytes, `the answer (${tail.length}) fits in ${maxBytes}`);
  return tail;
}

function world(root: string) {
  const desktop = desktopReleasePolicy(), win = windowsSignPolicy(), vmPolicy = loadVmPolicy();
  const version = loadFeedPolicy().windows_first_stable;
  const commit = createHash('sha1').update(version).digest('hex');
  const prepared = join(root, 'prepared'), distDir = join(prepared, desktop.cli_dir), cut = join(root, 'cut.sha');
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, desktop.cli_package), 'candidate');
  writeFileSync(join(prepared, desktop.release_manifest), JSON.stringify({ version, tag: 'v' + version, sourceCommit: commit, distDir, publicRepo: 'fixture/release' }));
  writeFileSync(cut, commit);

  let clock = Date.parse('2026-12-21T22:46:00Z');
  const now = () => new Date(clock);
  const cloudState = emptyFakeVmState();
  const base = fakeVmCloud(cloudState);
  const knobs = { quota: (_size: string): boolean => false, doorHeld: false, badSignature: false, runtimeOnly: false, feedFails: '', dpapi: false, drop: '' as '' | 'finishes' | 'dies' };
  const asked: string[] = [];
  const cloud: VmCloud = { ...base, ensureVm(target, password) {
    if (knobs.quota(target.lease.size)) throw Object.assign(new Error('az vm create: QuotaExceeded LowPriorityCores'), { spotQuota: true });
    return base.ensureVm(target, password);
  } };
  const vault = new Map<string, string>();
  const secrets = { set: (id: string, value: string) => { vault.set(id, value); }, get: (id: string) => vault.get(id), delete: (id: string) => { vault.delete(id); } };
  const tick = () => { if (!knobs.doorHeld) tickVmLeases(root, { cloud, policy: vmPolicy, secrets, now }); };

  const publisher = 'Scene Publisher', bytes = 'fixture signed installer';
  const env = { ...Object.fromEntries(win.secret_names.map(key => [key, 'scene-' + key])), ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher };
  let builds = 0, sdk = false, kept = '';
  const run: WinSignCommandRunner = (program, args, _cwd, _timeout, _stdin, maxBytes = 0) => {
    if (program === 'eln' && args[1] === 'lease') {
      if (args[2] === 'request') {
        const out = requestVm(root, vmPolicy, { provider: leasePolicy.provider, os: 'windows11', ttlMin: parseInt(leasePolicy.ttl, 10), reason: SIGN,
          requester: 'REL', subscription: cloud.subscription(), egressIp: cloud.egressIp() }, now());
        return { ...ok(JSON.stringify(out)), status: out.ok ? 0 : 2 };
      }
      if (args[2] === 'vm-tick') tick();
      if (args[2] === 'stop') { requestVmStop(root, args[3]!, now()); tick(); }
      if (args[2] === 'list') return ok(JSON.stringify({ vms: loadVmLeases(root).filter(row => args.includes('--all') || isVmLive(row)) }));
      return ok();
    }
    if (program === 'eln') return ok(renderSecretEnvExports(env, args.at(-1)!.split(',')));
    if (program === 'ssh-keygen') writeFileSync(args.at(-1)! + '.pub', 'ssh-ed25519 ZmFrZQ==');
    if (program === 'az' && args.includes('run-command')) sdk = !knobs.runtimeOnly && args.some(arg => /dotnet-sdk-[\d.]+-win-x64\.exe/.test(arg) && arg.includes('--list-sdks'));
    if (program === 'az' && args.includes('run-command')) return ok('SIGN_READY ssh-ed25519 ZmFrZQ==');
    if (program === 'git') writeFileSync(args[args.indexOf('-o') + 1]!, 'archive');
    if (program === 'scp') fakeScp(args.at(-1)!, bytes);
    if (program === 'ssh' && args.includes('-EncodedCommand')) {
      const script = decodePowerShellCommand(args.at(-1)!);
      if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) return ok(JSON.stringify(knobs.dpapi ? { dpapi: true, next: 'direct' } : { dpapi: false, next: 'logon-child' }));
      if (script.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
        builds++;
        if (!sdk) return { status: 1, stdout: NO_SDK_OUT, stderr: NO_SDK_ERR };
        const answer = ok(JSON.stringify({ event: 'windows.installer.verified', installer: leasePolicy.installer.replace('{version}', version),
          signature: knobs.badSignature ? 'NotSigned' : 'valid', timestamped: true, sha256: createHash('sha256').update(bytes).digest('hex'), publisherCn: publisher }));
        if (!knobs.drop) return answer;
        // 12-22 replay: the connection is gone while the build runs on. The host must have been told to keep its answer in a file.
        assert.ok(args.some(arg => arg.startsWith('ServerAliveInterval=')) && script.includes('build.exit'), 'a dead connection ends and the host keeps the result');
        kept = '서명 빌드 출력 한 줄\n'.repeat(100_000) + answer.stdout; // 2.9 MB in Korean: over what one ssh answer may carry
        return { status: 255, stdout: '', stderr: 'Timeout, server not responding.' };
      }
      if (script.includes('ELANOUS_WIN_SIGN_PHASE=resume')) {
        const state = asked.length === 0 ? 'unreachable' : asked.length < 3 ? 'running' : knobs.drop === 'dies' ? 'gone' : 'done';
        asked.push(state);
        if (state === 'unreachable') return { status: 255, stdout: '', stderr: 'Connection refused' };
        return ok(JSON.stringify({ event: 'windows.sign.resume', state, ...(state === 'done' ? { exit: 0 } : {}) }) + (state === 'done' ? '\n' + tailOf(kept, script, maxBytes) : ''));
      }
    }
    return ok();
  };

  const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
  const state = createRun(root, { version, quick: true, clock: { rehearsalAt: '2026-12-21T18:30Z', cutAt: '2026-12-21T19:00Z', publishAt: '2026-12-21T21:00Z' }, prepDir: prepared }, now(), planOptions);
  for (const [id, step] of Object.entries(state.steps)) if (![SIGN, ...WINDOWS_FEED, ...REST].includes(id)) step.status = 'done';
  saveRun(root, state);
  const logs = join(runDir(root, version), 'logs');
  const cards: string[] = [];
  const started: string[] = [];
  const jobs: Array<() => Promise<void>> = [];
  const deps: ExecDeps = {
    now, stateRoot: root, mode: () => 'live', planOptions, probes: {} as ExecDeps['probes'], detect: async () => null, alive: () => false,
    post: (to, _kind, body) => { cards.push(`${to} ${body}`); return 'msg-' + cards.length; },
    start(step, _cmd, logPath, rcPath) {
      started.push(step.id);
      if (step.id !== SIGN) {
        if (step.id === knobs.feedFails) {
          writeFileSync(join(dirname(rcPath), step.id + '.receipt.json'), JSON.stringify({ version, commit, outcome: 'fail', causeKind: 'feed-signing', cause: 'Scene feed failure' }));
          writeFileSync(logPath, 'scene feed failure\n');
          writeFileSync(rcPath, '1');
          return process.pid;
        }
        const receipt = { version, commit, feedStatus: 'done', feedRunId: 'scene-feed' };
        if (WINDOWS_FEED.includes(step.id)) writeFileSync(join(dirname(rcPath), step.id + '.receipt.json'), JSON.stringify(receipt));
        writeFileSync(logPath, 'scene ' + step.id + '\n');
        writeFileSync(rcPath, '0');
        return process.pid;
      }
      jobs.push(async () => {
        writeFileSync(join(dirname(rcPath), 'verify.rc'), '0');
        const lines: string[] = [];
        const rc = await runDailyDesktopCli([SIGN, version, prepared, cut], join(dirname(rcPath), SIGN + '.receipt.json'), {
          sign: context => runDesktopWinSign(context, { run, facts: { hosts: [] } as never, resumeSleep: async ms => { clock += ms; },
            leaseWait: { now: () => clock, sleep: async ms => { clock += ms; }, log: line => lines.push(line) } }),
          logError: line => lines.push(line), env: { NODE_ENV: 'test' },
        });
        writeFileSync(logPath, lines.join('\n') + '\n');
        writeFileSync(rcPath, String(rc));
      });
      return process.pid;
    },
  };
  return {
    knobs, asked, cards, started, leases: () => loadVmLeases(root), groups: () => Object.keys(cloudState.groups), builds: () => builds, tick,
    elapsedMs: (since: number) => clock - since, clock: () => clock,
    resume: (step = SIGN) => { resumeFrom(root, version, step, 'REL', now(), planOptions, { alive: () => false }); },
    async settle() {
      let run = loadRun(root, version)!;
      for (let i = 0; i < 10 && !run.done; i++) { await tickRelease(version, deps); run = loadRun(root, version)!; }
      return run;
    },
    async visit() {
      for (let i = 0; i < 10 && !jobs.length; i++) await tickRelease(version, deps); // steps on one host run in turn
      const job = jobs.shift();
      assert.ok(job, 'the release graph starts the sign step');
      await job();
      const run = await this.settle();
      return { step: run.steps[SIGN]!, steps: run.steps, done: run.done, warning: desktopReleaseWarning(run), hardStop: run.hardStop, log: readFileSync(join(logs, SIGN + '.log'), 'utf8'),
        receipt: JSON.parse(readFileSync(join(logs, SIGN + '.receipt.json'), 'utf8')) as Record<string, unknown>,
        output: existsSync(join(logs, SIGN + '.output.json')) };
    },
  };
}

function assertWindowsHeld(seen: Awaited<ReturnType<ReturnType<typeof world>['visit']>>, causeKind: string, w: ReturnType<typeof world>) {
  assert.equal(seen.step.status, 'failed');
  assert.equal(seen.hardStop, null);
  assert.equal(seen.done, true, 'the release finishes');
  assert.ok(seen.warning?.includes(SIGN));
  assert.deepEqual(REST.map(id => seen.steps[id]?.status), REST.map(() => 'done'), 'the other steps ran');
  assert.deepEqual(w.started.filter(id => WINDOWS_FEED.includes(id)), [], 'no Windows upload was called');
  assert.equal(seen.receipt.causeKind, causeKind);
  assert.equal(seen.output, false);
  assert.ok(w.cards.some(card => card.includes(causeKind) && card.includes('--resume ' + SIGN)), 'the card names the cause and the resume command');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-WIN-SIGN-LEASE-WAIT',
  title: 'A pending signing lease is waited for; a failed signature holds only the Windows steps, by name, until a resume',
  async run(ctx) {
    // 0.4.23: the default spot size had no quota, so the first tick only chose the fallback size.
    const waits = world(join(ctx.universeRoot, 'pending'));
    waits.knobs.quota = size => size === loadedDefaultSize();
    const active = await waits.visit();
    assert.equal(active.step.status, 'done', active.log);
    assert.equal(active.receipt.windowsSigned, 'signed');
    assert.match(active.log, /lease V\w+ pending: state=failed step=vm attempts=1\/\d+ size=\S+->\S+, waited 0s of 900s/);
    assert.match(active.log, /lease V\w+ active after 10s of 900s/);
    assert.equal(waits.leases()[0]?.state, 'stopped');
    assert.deepEqual(waits.groups(), []);
    ctx.recorder.step('pending-then-active');

    const refused = world(join(ctx.universeRoot, 'refused'));
    refused.knobs.quota = () => true;
    assertWindowsHeld(await refused.visit(), 'win-sign-lease-refused', refused);
    assert.equal(refused.builds(), 0);
    assert.equal(refused.leases()[0]?.state, 'stopped');
    ctx.recorder.step('refused');

    // Another tick holds the reconcile door for the whole wait, so the stop cannot finish either.
    const slow = world(join(ctx.universeRoot, 'timeout'));
    slow.knobs.doorHeld = true;
    const since = slow.clock();
    const timedOut = await slow.visit();
    assertWindowsHeld(timedOut, 'win-sign-lease-timeout', slow);
    assert.equal(slow.builds(), 0);
    assert.ok(slow.elapsedMs(since) <= leasePolicy.setup_timeout_ms, 'the wait stays inside the policy bound');
    assert.match(String(timedOut.receipt.cause), /stop failed: V\w+ \(guardian TTL cleanup pending\)/);
    ctx.recorder.step('timeout');

    slow.knobs.doorHeld = false;
    slow.tick(); // the guardian finishes the stop that the timed-out step asked for
    slow.resume();
    slow.started.length = 0;
    const resumed = await slow.visit();
    assert.equal(resumed.step.status, 'done', resumed.log);
    assert.equal(resumed.receipt.windowsSigned, 'signed');
    assert.equal(slow.builds(), 1);
    assert.deepEqual(slow.leases().map(row => row.state), ['stopped', 'stopped']);
    assert.deepEqual(slow.groups(), []);
    assert.equal(resumed.done, true);
    assert.equal(resumed.warning, undefined);
    assert.deepEqual(slow.started, [SIGN, ...WINDOWS_FEED], 'the resume runs the Windows steps only');
    ctx.recorder.step('resume-after-timeout');

    // A host prepared with the .NET runtime only: nothing is signed, and the receipt names the package that could not be installed.
    const bare = world(join(ctx.universeRoot, 'runtime-only'));
    bare.knobs.runtimeOnly = true;
    const unsigned = await bare.visit();
    assert.equal(unsigned.receipt.windowsSigned === 'signed', false);
    assert.match(JSON.stringify(unsigned.receipt) + unsigned.log, /Failed to install package: sign/);
    assert.deepEqual(bare.groups(), []);
    ctx.recorder.step('host-without-sdk');

    // The connection is lost while the build runs: the finished build is taken over; a build that died with it is named.
    // Both ways to sign: under the temporary account, and directly where the host's own logon can use DPAPI.
    for (const dpapi of [false, true]) {
      const cut = world(join(ctx.universeRoot, `connection-lost-${dpapi ? 'direct' : 'child'}`));
      cut.knobs.drop = 'finishes';
      cut.knobs.dpapi = dpapi;
      const taken = await cut.visit();
      assert.equal(taken.step.status, 'done', taken.log);
      assert.equal(taken.receipt.windowsSigned, 'signed');
      assert.deepEqual([cut.builds(), cut.asked], [1, ['unreachable', 'running', 'running', 'done']]);
      assert.deepEqual(cut.groups(), []);
    }
    const died = world(join(ctx.universeRoot, 'connection-lost-build-died'));
    died.knobs.drop = 'dies';
    const diedSeen = await died.visit();
    assert.match(JSON.stringify(diedSeen.receipt) + diedSeen.log, /ConnectionLost: the build stopped on the host/);
    assert.deepEqual(died.groups(), []);
    // The build limit counts from its start: no question starts after it or may run past it, and a later end is not taken.
    let at = 0;
    const limits: number[] = [];
    const late = await resumeRemoteBuild({ status: 255, stdout: '', stderr: '' }, ms => { limits.push(ms); at += 60_000; return ok(JSON.stringify({ event: 'windows.sign.resume', state: at > 100_000 ? 'done' : 'running', exit: 0 })); },
      { deadline: 100_000, pollMs: 20_000, askMs: 60_000, now: () => at, sleep: async ms => { at += ms; } });
    assert.deepEqual([late.status, limits], [124, [60_000, 20_000]]);
    // An end seen exactly at the limit is late too; one millisecond before it is taken.
    for (const [left, status] of [[0, 124], [1, 0]] as const) {
      at = 0;
      const edge = await resumeRemoteBuild({ status: 255, stdout: '', stderr: '' }, () => { at = 100_000 - left; return ok(JSON.stringify({ event: 'windows.sign.resume', state: 'done', exit: 0 })); },
        { deadline: 100_000, pollMs: 20_000, askMs: 60_000, now: () => at });
      assert.equal(edge.status, status);
    }
    ctx.recorder.step('connection-lost');

    // The VM is up, but the installer it returns has no valid signature.
    const bad = world(join(ctx.universeRoot, 'bad-signature'));
    bad.knobs.badSignature = true;
    assertWindowsHeld(await bad.visit(), 'win-signing-unsigned', bad);
    assert.equal(bad.builds(), 1);
    assert.deepEqual(bad.groups(), []);
    ctx.recorder.step('sign-failed-on-host');
    bad.knobs.badSignature = false;
    bad.resume();
    bad.started.length = 0;
    assert.equal((await bad.visit()).step.status, 'done');
    assert.deepEqual(bad.started, [SIGN, ...WINDOWS_FEED]);
    ctx.recorder.step('resume-after-sign-failure');

    // The signature is good, then a feed step fails: Windows only is held, and the resume keeps the signed installer.
    for (const [index, failing] of WINDOWS_FEED.entries()) {
      const feed = world(join(ctx.universeRoot, 'feed-' + index));
      feed.knobs.feedFails = failing;
      const seen = await feed.visit();
      assert.equal(seen.step.status, 'done');
      assert.equal(seen.steps[failing]?.status, 'failed');
      assert.equal(seen.hardStop, null);
      assert.equal(seen.done, true, 'the release finishes');
      assert.ok(seen.warning?.includes('Windows') && seen.warning.includes(failing));
      assert.deepEqual(REST.map(id => seen.steps[id]?.status), REST.map(() => 'done'), 'the other steps ran');
      assert.deepEqual(feed.started.filter(id => WINDOWS_FEED.includes(id)), WINDOWS_FEED.slice(0, index + 1), 'no Windows step after the failed one');
      assert.ok(feed.cards.some(card => card.startsWith('OP ') && card.includes('Scene feed failure') && card.includes('--resume ' + failing)));
      feed.knobs.feedFails = '';
      feed.started.length = 0;
      feed.resume(failing);
      const after = await feed.settle();
      assert.equal(desktopReleaseWarning(after), undefined);
      assert.deepEqual(feed.started, WINDOWS_FEED.slice(index), 'the resume starts at the failed step');
      assert.equal(feed.builds(), 1, 'the signed installer is reused');
      ctx.recorder.step('feed-failed-then-resumed-' + index);
    }
    return { ok: true };
  },
}];

function loadedDefaultSize(): string {
  const provider = loadVmPolicy().providers[leasePolicy.provider];
  assert.ok(provider?.adapter === 'azure-cli');
  return provider.defaultSize;
}
