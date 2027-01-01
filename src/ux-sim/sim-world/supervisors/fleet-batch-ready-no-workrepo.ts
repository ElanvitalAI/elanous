// FLEET-BATCH-READY-NO-WORKREPO — Fleet batch repairs a missing work repository before dispatch.
// Exercises the shipped liveBatchRemote / runFleetBatch / fleetCheckoutScript / catchupStep entries
// against synthetic hosts in ctx.universeRoot. Zero real network, login, keys, or payments; full finally cleanup.
import { execFileSync, spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fleetCheckoutScript, remoteHomePath } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { catchupArg, catchupStep, loadSpotPolicy, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

function writeElnStub(binDir: string): void {
  writeFileSync(join(binDir, 'e' + 'ln'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function spawnFakeRemoteCli(root: string, env: NodeJS.ProcessEnv, children: Set<ChildProcess>): ChildProcessWithoutNullStreams {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "let s='';process.stdin.on('data',c=>{s+=c;if(!s.includes('\\n'))return;const [g]=JSON.parse(s.split('\\n')[0]);console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'remote',workerId:'child-1',state:'done',summary:'CLI completed',left:[]}]}));process.exit(0);});",
    ],
    { cwd: root, env },
  );
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-BATCH-READY-NO-WORKREPO',
    title: 'Fleet batch repairs a missing work repository before dispatch',
    async run(ctx) {
      const workDir = join(ctx.universeRoot, `fleet-batch-ready-no-workrepo-s${ctx.seed}`);
      const children = new Set<ChildProcess>();
      const failures: string[] = [];

      try {
        mkdirSync(workDir, { recursive: true });
        const origin = join(workDir, 'origin');
        const binDir = join(workDir, 'bin');
        mkdirSync(binDir, { recursive: true });

        const env: NodeJS.ProcessEnv = {
          NODE_ENV: 'test',
          PATH: `${binDir}:${process.env.PATH ?? ''}`,
          HOME: workDir,
          GIT_ALLOW_PROTOCOL: 'file',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
        };

        // Fake CLI binary on PATH for `command -v`
        writeElnStub(binDir);

        const git = (...args: string[]) => execFileSync('git', args, { env, cwd: workDir, encoding: 'utf8' }).trim();
        git('init', '-q', '-b', 'main', origin);
        git('-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'seed', '--allow-empty');
        const originHead = git('-C', origin, 'rev-parse', 'main');

        // 1) Canonical fleetCheckoutScript uses canonical remote address without copying credentials and has no shadow mode.
        const canonicalPolicy = loadFleetConductorPolicy();
        const canonicalScript = fleetCheckoutScript(canonicalPolicy);
        if (canonicalPolicy.placement.remoteRepo !== '~/fleet-repo') {
          failures.push(`canonical remoteRepo expected ~/fleet-repo, got ${canonicalPolicy.placement.remoteRepo}`);
        }
        if (canonicalPolicy.placement.repoUrl !== 'https://github.com/joosung80/elanous-agent.git') {
          failures.push(`canonical repoUrl mismatch: ${canonicalPolicy.placement.repoUrl}`);
        }
        if (!canonicalScript.includes('https://github.com/joosung80/elanous-agent.git')) {
          failures.push('fleetCheckoutScript missing canonical repoUrl');
        }
        if (/x-access-token|ghp_|github_pat_|Authorization:/i.test(canonicalScript)) {
          failures.push('fleetCheckoutScript unexpectedly contains credential material');
        }
        if (/shadow/i.test(canonicalScript)) {
          failures.push('fleetCheckoutScript unexpectedly references shadow mode');
        }

        // Local policy pointing repoUrl at synthetic local origin inside ctx.universeRoot (no real network)
        const localPolicy = {
          ...canonicalPolicy,
          placement: {
            ...canonicalPolicy.placement,
            repoUrl: origin,
          },
        };

        // 2) Distinguish missing ~/fleet-repo (exit 83 -> repair) from unreachable host (exit 255 -> host/unreachable, no prepare)
        //    and wrong-origin checkout (exit 43 -> host/workrepo-mismatch, no prepare).
        mkdirSync(join(workDir, 'host-unreachable'), { recursive: true });
        mkdirSync(join(workDir, 'host-missing'), { recursive: true });
        mkdirSync(join(workDir, 'host-mismatch'), { recursive: true });
        const mismatchOrigin = join(workDir, 'mismatch-origin');
        git('init', '-q', '-b', 'main', mismatchOrigin);
        git('-C', mismatchOrigin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'other', '--allow-empty');
        git('clone', '-q', mismatchOrigin, join(workDir, 'host-mismatch', 'fleet-repo'));

        const prepareCalls: string[] = [];
        const probeCalls: string[] = [];
        const makeExec = (opts: {
          readonly failPrepareHost?: string;
          readonly dispatches?: string[];
          readonly noisySuccessHost?: string;
        }) => {
          return (argv: readonly string[]): ChildProcessWithoutNullStreams => {
            const host = argv.at(-2)!;
            const rawCmd = argv.at(-1)!;
            const cmd = rawCmd.replace(/^bash -lc /, 'sh -c ');
            const isProbe = rawCmd.includes('command -v');
            if (isProbe) probeCalls.push(host);
            else if (rawCmd.includes('fleet_lock=') || rawCmd.includes('git clone')) prepareCalls.push(host);

            if (host === 'host-unreachable') {
              const child = spawn('sh', ['-c', 'exit 255'], { cwd: workDir, env });
              children.add(child);
              child.once('exit', () => children.delete(child));
              return child;
            }
            if (!isProbe && opts.failPrepareHost === host && (rawCmd.includes('fleet_lock=') || rawCmd.includes('git clone'))) {
              const child = spawn('sh', ['-c', 'echo "fleet checkout: clone into ~/fleet-repo failed" >&2; exit 81'], { cwd: workDir, env });
              children.add(child);
              child.once('exit', () => children.delete(child));
              return child;
            }
            if (rawCmd.includes('fleet batch --goals-file')) {
              opts.dispatches?.push(host);
              return spawnFakeRemoteCli(workDir, env, children);
            }
            if (!isProbe && opts.noisySuccessHost === host && (rawCmd.includes('fleet_lock=') || rawCmd.includes('git clone'))) {
              const child = spawn('sh', ['-c', `echo "harmless prepare stderr notice" >&2; ${cmd}`], {
                cwd: workDir,
                env: { ...env, HOME: join(workDir, host) },
              });
              children.add(child);
              child.once('exit', () => children.delete(child));
              return child;
            }
            const child = spawn('sh', ['-c', cmd], { cwd: workDir, env: { ...env, HOME: join(workDir, host) } });
            children.add(child);
            child.once('exit', () => children.delete(child));
            return child;
          };
        };

        const batchPolicy = loadFleetBatchPolicy();
        const remoteA = liveBatchRemote(origin, batchPolicy.pollMs, {
          policy: localPolicy,
          exec: makeExec({}),
        });

        const unreachableReady = await remoteA.ready('host-unreachable');
        const unreachableReason = remoteA.notReadyReason?.('host-unreachable');
        if (unreachableReady !== false || unreachableReason !== 'host/unreachable') {
          failures.push(`unreachable host expected false + host/unreachable, got ready=${String(unreachableReady)} reason=${String(unreachableReason)}`);
        }
        if (prepareCalls.includes('host-unreachable')) {
          failures.push('unreachable host unexpectedly ran fleetCheckoutScript');
        }

        const mismatchReady = await remoteA.ready('host-mismatch');
        const mismatchReason = remoteA.notReadyReason?.('host-mismatch');
        if (mismatchReady !== false || mismatchReason !== 'host/workrepo-mismatch') {
          failures.push(`mismatch host expected false + host/workrepo-mismatch, got ready=${String(mismatchReady)} reason=${String(mismatchReason)}`);
        }
        if (prepareCalls.includes('host-mismatch')) {
          failures.push('mismatch host unexpectedly ran fleetCheckoutScript');
        }

        const missingReady = await remoteA.ready('host-missing');
        if (missingReady !== true) {
          failures.push(`missing workrepo host expected ready=true after repair, got ${String(missingReady)} (${remoteA.notReadyReason?.('host-missing') ?? 'no reason'})`);
        }
        if (!prepareCalls.includes('host-missing')) {
          failures.push('missing workrepo host did not invoke fleetCheckoutScript');
        }
        const missingProbes = probeCalls.filter(h => h === 'host-missing').length;
        if (missingProbes !== 2) {
          failures.push(`missing workrepo host expected 2 probes (initial + recheck), got ${missingProbes}`);
        }
        const preparedRepo = join(workDir, 'host-missing', 'fleet-repo');
        if (!existsSync(join(preparedRepo, '.git')) || git('-C', preparedRepo, 'rev-parse', 'HEAD') !== originHead) {
          failures.push('prepared ~/fleet-repo missing or at wrong HEAD');
        }

        // 3) Preparation success follows script exit code; failures record reason in envelope and skip to next host.
        prepareCalls.length = 0;
        probeCalls.length = 0;
        mkdirSync(join(workDir, 'spot-fail'), { recursive: true });
        mkdirSync(join(workDir, 'spot-ok'), { recursive: true });
        const dispatches: string[] = [];
        const remoteB = liveBatchRemote(origin, batchPolicy.pollMs, {
          policy: localPolicy,
          exec: makeExec({ failPrepareHost: 'spot-fail', dispatches, noisySuccessHost: 'spot-ok' }),
        });
        const localUnused = async (): Promise<never> => { throw new Error('unexpected local dispatch'); };
        const batchResult = await runFleetBatch({
          bodyKinds: { deliverables: { report: true }, deliverableCompletion: {}, completions: [], codeCompletions: [] },
          goals: [{ goal: 'Verify missing workrepo repair', deliverable: 'report' }],
          kind: 'child-harness',
          policy: batchPolicy,
          hqHost: 'hq',
          hqIdentity: 'other',
          host: { hostname: 'coordinator', cpus: 1, load1: 1, totalRamMb: 32768, freeRamMb: 32768 },
          fleet: { spawn: localUnused, stop: localUnused, collect: localUnused },
          remoteRoom: { slots: { 'spot-fail': 1, 'spot-ok': 1 }, skipped: [] },
          remote: remoteB,
        });

        const [envelope] = batchResult.envelopes;
        if (!envelope || envelope.state !== 'done' || envelope.workerId !== 'child-1') {
          failures.push(`batch envelope expected done/child-1, got ${JSON.stringify(envelope)}`);
        } else {
          if (!/spot-fail .*fleet checkout: clone into ~\/fleet-repo failed/.test(envelope.summary)) {
            failures.push(`envelope summary missing spot-fail preparation failure reason: ${envelope.summary}`);
          }
          if (!envelope.summary.includes('spot-ok: CLI completed')) {
            failures.push(`envelope summary missing spot-ok completion: ${envelope.summary}`);
          }
        }
        if (dispatches.join(',') !== 'spot-ok') {
          failures.push(`expected dispatch only to spot-ok, got ${dispatches.join(',')}`);
        }
        const spotOkRepo = join(workDir, 'spot-ok', 'fleet-repo');
        if (!existsSync(join(spotOkRepo, '.git')) || git('-C', spotOkRepo, 'rev-parse', 'HEAD') !== originHead) {
          failures.push('spot-ok ~/fleet-repo missing or at wrong HEAD');
        }

        // 4) Spot-admission catchup precreates ~/fleet-repo using fleetCheckoutScript.
        let capturedOffer = null as Record<string, unknown> | null;   // set in the port below
        const catchupRes = await catchupStep({
          root: workDir,
          now: new Date('2026-12-25T00:00:00.000Z'),
          policy: loadSpotPolicy(),
          spot(step: string, _target: string, offer: unknown) {
            if (step === 'version') capturedOffer = offer as Record<string, unknown>;
            return { status: 0, stdout: JSON.stringify({ pack: 'ok', built: false }), stderr: '' };
          },
        } as unknown as SpotDeps, 'spot-catchup');

        if (catchupRes.status !== 0 || !capturedOffer) {
          failures.push(`catchupStep failed or did not emit offer: status=${catchupRes.status}`);
        } else {
          const repoPaths = capturedOffer.repoPaths as unknown;
          const checkoutScript = capturedOffer.checkoutScript as unknown;
          if (!Array.isArray(repoPaths) || !repoPaths.includes('fleet-repo')) {
            failures.push(`catchupStep repoPaths missing fleet-repo: ${JSON.stringify(repoPaths)}`);
          }
          if (typeof checkoutScript !== 'string' || !checkoutScript.includes(`test -e ${remoteHomePath(canonicalPolicy.placement.remoteRepo)}/.git`) || !checkoutScript.includes(canonicalScript)) {
            failures.push('catchupStep checkoutScript does not wrap canonical fleetCheckoutScript');
          }
        }

        // Execute the local-origin equivalent of catchup's checkoutScript on spot-catchup and verify idempotency.
        const catchupHome = join(workDir, 'spot-catchup');
        mkdirSync(catchupHome, { recursive: true });
        const catchupLocalScript = `test -e ${remoteHomePath(localPolicy.placement.remoteRepo)}/.git || {\n${fleetCheckoutScript(localPolicy)}\n}`;
        execFileSync('sh', ['-c', catchupLocalScript], { env: { ...env, HOME: catchupHome }, cwd: workDir });
        const catchupRepo = join(catchupHome, 'fleet-repo');
        if (!existsSync(join(catchupRepo, '.git')) || git('-C', catchupRepo, 'rev-parse', 'HEAD') !== originHead) {
          failures.push('spot catchup checkoutScript did not precreate ~/fleet-repo at origin/main');
        }
        writeFileSync(join(catchupRepo, '.catchup-marker'), 'keep', 'utf8');
        execFileSync('sh', ['-c', catchupLocalScript], { env: { ...env, HOME: catchupHome }, cwd: workDir });
        if (readFileSync(join(catchupRepo, '.catchup-marker'), 'utf8') !== 'keep') {
          failures.push('repeated catchup unexpectedly replaced existing ~/fleet-repo');
        }

        ctx.recorder.event('fleet-batch-ready-no-workrepo', {
          unreachableReason,
          mismatchReason,
          missingProbes,
          dispatches,
          envelopeState: envelope?.state,
          catchupHasFleetRepo: existsSync(join(catchupRepo, '.git')),
          failures,
        });

        return failures.length
          ? simWorldFailure('FLEET-BATCH-READY-NO-WORKREPO failed', failures.join(' · '))
          : { ok: true };
      } finally {
        for (const child of children) {
          try { child.kill('SIGKILL'); } catch { /* already exited */ }
        }
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];
import { checkEmptyHost } from './GOAL-REPAIR-48441-PROOF.js';
import { simWorldScenarios as placement } from './GOAL-FLEET-BATCH-READY-NO-WORKREPO-PROOF.js';

const injectedFailure = 'injected-middle-failure';

async function pass(ctx: SimWorldScenarioContext, root: string, injectFailure = false) {
  const placed = await placement[0]!.run({ ...ctx, universeRoot: root });
  if (!placed.ok) return placed;
  if (injectFailure) throw new Error(injectedFailure);
  const home = join(root, 'parallel');
  mkdirSync(home);
  const { verified, lanes, calls, head, env, host } = await checkEmptyHost(home);
  ctx.recorder.event('batch.parallel', { verified, lanes, calls });
  if (!verified) return { ok: false as const, reason: 'Concurrent failure must be retryable and rechecked', diff: JSON.stringify({ lanes, calls }) };

  const spot = join(root, 'catchup');
  mkdirSync(spot);
  symlinkSync(process.execPath, join(spot, 'bun'));
  const offer = { ...catchupArg(loadSpotPolicy(), null), gitIdentity: undefined };
  const policy = loadFleetConductorPolicy();
  const shared = fleetCheckoutScript(policy);
  if (offer.checkoutScript !== `test -e ${remoteHomePath(policy.placement.remoteRepo)}/.git || {\n${shared}\n}`) return { ok: false as const, reason: 'Catchup must use only the shared checkout script', diff: `Unexpected checkout script: ${offer.checkoutScript}` };
  writeFileSync(join(spot, 'checkout-script'), offer.checkoutScript);
  // This fake SSH is closed by default: only the exact checkout script runs locally.
  // It never executes arbitrary commands, package managers, sudo, or network clients.
  writeFileSync(join(spot, 'ssh'), `#!/bin/bash
cmd="\${@: -1}"
if [[ "$cmd" == "$(cat "$HOME/checkout-script")" ]]; then exec bash -c "$cmd"; fi
case "$cmd" in
  *packages-missing*) echo 'pack: none' ;;
  *'eln --version'*) echo '${head}' ;;
  'bash -s'|*'check_packages()'*|'unshare -rn '*|*'bun add '*|'mkdir -p '*) exit 0 ;;
  *) echo 'unexpected synthetic SSH command' >&2; exit 1 ;;
esac
`, { mode: 0o700 });
  const actuator = join(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
  const result = spawnSync('bash', [actuator, 'version', host, JSON.stringify(offer)], {
    cwd: spot, env: { ...env, PATH: spot + ':' + dirname(process.execPath) + ':' + env.PATH, HOME: spot, TMPDIR: spot, ELANOUS_CLOUD_CLI_DIR: spot }, timeout: 10000, encoding: 'utf8',
  });
  const repo = join(spot, 'fleet-repo');
  const actual = existsSync(join(repo, '.git')) && execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { env: { ...env, HOME: spot }, encoding: 'utf8', timeout: 10000 }).trim();
  ctx.recorder.event('spot.catchup', { status: result.status, actual });
  return result.status === 0 && actual === head ? { ok: true as const }
    : { ok: false as const, reason: 'Catchup must create fleet-repo at main', diff: `${result.stderr}\n${result.stdout}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-READY-NO-WORKREPO',
  title: 'Missing checkout is prepared and rechecked before batch; catchup creates it',
  async run(ctx) {
    const original = await originalScenarios[0]!.run(ctx);
    if (!original.ok) return original;
    const remoteSource = ctx.readProduct('src/worker/fleet-batch-remote.ts');
    const batchSource = ctx.readProduct('src/worker/fleet-batch.ts');
    for (const path of ['src/kit/fleet-conductor/index.ts', 'src/res-graphs/spot-workers.ts', 'scripts/res/spot-actuator.sh']) ctx.readProduct(path);
    const checkout = fleetCheckoutScript(loadFleetConductorPolicy());
    if (!checkout.includes('https://github.com/joosung80/elanous-agent.git')) return { ok: false, reason: 'Checkout must use the canonical remote', diff: `Unexpected checkout script: ${checkout}` };
    if (/\b(?:scp|rsync)\b|(?:cp|install)\s+[^\n]*(?:\.ssh|credentials|id_rsa|id_ed25519)/i.test(checkout)) return { ok: false, reason: 'Checkout must not copy credentials', diff: 'Checkout script contains a credential-copy command' };
    if (/\bshadow\b/i.test(remoteSource + batchSource)) return { ok: false, reason: 'Batch placement must not have shadow mode', diff: 'Batch source contains shadow mode' };
    for (const attempt of [1, 2]) {
      const root = mkdtempSync(join(ctx.universeRoot, 'fleet-batch-'));
      let failureObserved = false;
      try {
        const outcome = await pass(ctx, root, attempt === 1);
        if (!outcome.ok) return outcome;
      } catch (error) {
        if (attempt !== 1 || !(error instanceof Error) || error.message !== injectedFailure) throw error;
        failureObserved = true;
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
      if (attempt === 1 && !failureObserved) return { ok: false, reason: 'Middle failure was not observed', diff: 'Expected injected middle failure; none was observed' };
      if (existsSync(root)) return { ok: false, reason: 'Scene did not clean up its universe', diff: `Temporary universe still exists: ${root}` };
      ctx.recorder.event('batch.cleanup', { attempt, failureObserved });
    }
    return { ok: true };
  },
}];
