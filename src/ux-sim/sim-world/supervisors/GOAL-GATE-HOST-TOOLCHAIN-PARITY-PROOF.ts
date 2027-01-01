import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, isInfraOutcome, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveRoom, loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HEAD = 'a'.repeat(40);

function baseProbeLines(home: string, policy: ReadinessPolicy, overrides: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {
    os: 'Linux',
    arch: 'aarch64',
    bun: '1.4.2',
    node: `v${policy.nodeMinMajor}.0.0`,
    git: 'git version 2.43.0',
    tailnet: 'ok',
    repo: home,
    head_epoch: '1700000000',
    modules: home,
    work_tree: 'true',
    origin_url: 'https://github.com/joosung80/elanous-agent.git',
    git_name: 'Sim',
    git_email: 'sim@example.invalid',
    git_identity: 'ok',
    git_shared_stray: '',
    eln_version: '0.4.22',
    gate_runtime: 'ok',
    gate_role: 'ok',
    gate_mirror: 'ok',
    gate_mirror_main: HEAD,
    gate_mirror_main_epoch: '1700000000',
    gate_mirror_now: '1700000000',
    pty_spawn: 'ok',
    native: 'ok',
    disk_free_kb: String(policy.minFreeGb * 1048576),
    mem_total_kb: String(policy.minTotalGb * 1048576),
    epoch: '1700000000',
    tool_ffmpeg: 'ok',
    ...overrides,
  };
  return parseProbe(Object.entries(base).map(([k, v]) => `${k}=${v}`).join('\n'));
}

function seedHost(ledger: string, host: string, nowIso: string) {
  recordWorldEvents([{
    event: 'world-actor',
    at: nowIso,
    by: 'sim:toolchain',
    actor: {
      id: `host:${host}`,
      host,
      kind: 'host',
      mode: 'owner',
      registered: true,
      owner: 'RES',
      meta: {
        roles: ['gate'],
        tags: ['role:gate', 'billing:fixed'],
        health: 'healthy',
        registryHealth: 'ready',
        paid: false,
        paidApproved: true,
        ncpu: 16,
        load1: 1,
        memAvailGb: 64,
        diskFreeMb: 200 * 1024,
        factsAt: nowIso,
      },
    },
  }], ledger);
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, diff: `${reason}: ${JSON.stringify(data)}` });
  const root = mkdtempSync('/tmp/toolchain-parity-');
  const ledger = join(root, 'world.jsonl');
  const now = 1_700_000_000_000;
  const nowIso = new Date(now).toISOString();

  const savedEnv = {
    RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
    RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
  };
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy');
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

  try {
    const policy = loadReadinessPolicy();
    const script = probeScript(policy);
    if (!script.includes('ffmpeg')) return fail('probeScript-missing-ffmpeg', { script });

    // C2 + E1: execute probeScript in a real shell with an isolated PATH (with stand-in ffmpeg, without ffmpeg, and with unexecutable ffmpeg)
    // and feed its real stdout through parseProbe and judgeReadiness.
    const probeHome = join(root, 'probe-home');
    const binWith = join(root, 'bin-with');
    const binWithout = join(root, 'bin-without');
    const binUnexec = join(root, 'bin-unexec');
    const utilities = join(root, 'utilities');
    mkdirSync(probeHome, { recursive: true });
    mkdirSync(binWith, { recursive: true });
    mkdirSync(binWithout, { recursive: true });
    mkdirSync(binUnexec, { recursive: true });
    mkdirSync(utilities, { recursive: true });
    // Keep the probe's ordinary utilities available without exposing host tools such as ffmpeg.
    for (const utility of ['uname', 'head', 'df', 'awk', 'date', 'find', 'stat', 'du', 'ps', 'id', 'whoami', 'sysctl']) {
      const executable = [`/usr/bin/${utility}`, `/bin/${utility}`, `/usr/sbin/${utility}`, `/sbin/${utility}`].find(existsSync);
      if (executable) symlinkSync(executable, join(utilities, utility));
    }
    // The real probe also checks gh auth; these isolated shells must not contact GitHub.
    for (const binDir of [binWith, binWithout, binUnexec]) {
      writeFileSync(join(binDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    writeFileSync(join(binWith, 'ffmpeg'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(binWith, 'ffmpeg'), 0o755);
    writeFileSync(join(binUnexec, 'ffmpeg'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(binUnexec, 'ffmpeg'), 0o644);
    for (const [label, binDir, expectedFfmpeg] of [
      ['with-ffmpeg', binWith, true],
      ['without-ffmpeg', binWithout, false],
      ['unexecutable-ffmpeg', binUnexec, false],
    ] as const) {
      const isolatedPolicy: ReadinessPolicy = { ...policy, sweep: { ...policy.sweep, pathPrefix: binDir } };
      const shellRes = Bun.spawnSync(['/bin/sh', '-c', probeScript(isolatedPolicy)], {
        env: { HOME: probeHome, PATH: `${binDir}:${utilities}` },
      });
      if (shellRes.exitCode !== 0) {
        return fail(`C2 ${label} shell exit: expected 0, observed ${shellRes.exitCode}`, { stderr: shellRes.stderr.toString() });
      }
      const parsed = parseProbe(shellRes.stdout.toString());
      if (!parsed.os || !parsed.arch || !parsed.epoch) return fail(`C2 ${label} utility probe: expected os, arch, and epoch, observed`, parsed);
      const judged = judgeReadiness(parsed, isolatedPolicy, 0, 1700000000);
      const observedFfmpeg = judged.toolchain?.tools?.ffmpeg;
      if (observedFfmpeg !== expectedFfmpeg) {
        return fail(`C2 ${label} ffmpeg readiness mismatch: expected ${expectedFfmpeg}, observed ${String(observedFfmpeg)}`, {
          tool_ffmpeg: parsed.tool_ffmpeg,
          toolchain: judged.toolchain,
        });
      }
    }

    // 1. World ledger toolchain facts for host-a (has ffmpeg), host-b (missing ffmpeg), host-c (missing node), host-d (read error).
    for (const h of ['host-a', 'host-b', 'host-c', 'host-d']) seedHost(ledger, h, nowIso);

    const contract = loadReadinessContract();
    const role = { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS };
    const rA = judgeReadiness(baseProbeLines(root, policy, { tool_ffmpeg: 'ok' }), policy, 0, 1700000000, role);
    const rB = judgeReadiness(baseProbeLines(root, policy, { tool_ffmpeg: 'missing' }), policy, 0, 1700000000, role);
    const rC = judgeReadiness(baseProbeLines(root, policy, { node: '', tool_ffmpeg: 'ok' }), policy, 0, 1700000000, role);
    const rD = judgeReadiness(baseProbeLines(root, policy, { tool_ffmpeg: 'error:permission-denied' }), policy, 0, 1700000000, role);

    if (rA.verdict !== 'ready' || rA.toolchain?.tools?.ffmpeg !== true || rA.toolchain?.tools?.node !== true) {
      return fail('host-a-readiness', rA);
    }
    if (rB.verdict !== 'ready' || rB.toolchain?.tools?.ffmpeg !== false || rB.toolchain?.tools?.node !== true) {
      return fail('host-b-not-quarantined-and-records-missing-ffmpeg', rB);
    }
    if (rC.verdict !== 'not-ready' || !rC.failed.includes('node') || rC.toolchain?.tools?.node !== false) {
      return fail('host-c-missing-node', rC);
    }
    if (rD.toolchain?.tools?.ffmpeg !== false || !rD.toolchain?.errors?.ffmpeg) {
      return fail('host-d-tool-read-failure', rD);
    }

    liveWriteRows([
      { host: 'host-a', row: { verdict: rA.verdict, at: nowIso, failed: rA.failed, passed: rA.passed, toolchain: rA.toolchain } },
      { host: 'host-b', row: { verdict: rB.verdict, at: nowIso, failed: rB.failed, passed: rB.passed, toolchain: rB.toolchain } },
      { host: 'host-c', row: { verdict: rC.verdict, at: nowIso, failed: rC.failed, passed: rC.passed, toolchain: rC.toolchain } },
      { host: 'host-d', row: { verdict: rD.verdict, at: nowIso, failed: rD.failed, passed: rD.passed, toolchain: rD.toolchain } },
    ], ledger, new Date(now));
    resetResourceFactsCache();

    const rf = resourceFacts({ now: new Date(now), fresh: true });
    const facts = rf.hosts;
    // C1: every fixture host must retain every configured binary fact through the real ledger.
    const expectedTools: Record<string, Record<string, boolean>> = {
      'host-a': { node: true, bun: true, git: true, ffmpeg: true },
      'host-b': { node: true, bun: true, git: true, ffmpeg: false },
      'host-c': { node: false, bun: true, git: true, ffmpeg: true },
      'host-d': { node: true, bun: true, git: true, ffmpeg: false },
    };
    for (const [host, expected] of Object.entries(expectedTools)) {
      const observed = facts.find(f => f.host === host)?.readiness?.toolchain?.tools;
      for (const [tool, value] of Object.entries(expected)) {
        if (observed?.[tool] !== value) {
          return fail(`C1 ${host} ${tool} ledger fact is wrong; expected ${value}, observed ${String(observed?.[tool])}`, { host, tool, expected: value, observed: observed?.[tool] });
        }
      }
    }
    const factB = facts.find(f => f.host === 'host-b');
    const factC = facts.find(f => f.host === 'host-c');
    const factD = facts.find(f => f.host === 'host-d');
    if (factB?.readiness?.toolchain?.tools?.ffmpeg !== false) return fail('ledger-missing-ffmpeg', { factB, hosts: facts.map(f => f.host), warnings: rf.warnings, ledger });
    if (factC?.readiness?.toolchain?.tools?.node !== false) return fail('ledger-missing-node', factC);
    if (factD?.readiness?.toolchain?.tools?.ffmpeg !== false || !factD?.readiness?.toolchain?.errors?.ffmpeg) return fail('ledger-read-error', factD);

    // 2. Placement: ffmpeg job placed on host-a, never host-b; non-ffmpeg job still runs on host-b.
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(root, 'gate-desk'), () => now);
    const settings = resolveGateRemoteSettings(undefined);
    const room = liveRoom('pregate', now, root, store, undefined, {
      facts,
      settings,
      laneHosts: [
        { host: 'host-b', ok: true, why: 'ok', ncpu: 16, load1: 0, capacity: null, active: 0 },
        { host: 'host-a', ok: true, why: 'ok', ncpu: 16, load1: 1, capacity: null, active: 0 },
      ],
    });

    submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '46280', head: HEAD, changed_files: 'src/field/field-reel.ts' } }, now);
    const launchedFfmpeg: Array<{ host: string; key: string }> = [];
    const reportA = dispatchOnce(store, kinds, {
      nowMs: now,
      runnerHost: 'hq',
      room: (lane) => lane === 'pregate' ? room : [],
      place: gatePlacement(now, store, root, { facts, slots: null }),
      launch: (job) => { launchedFfmpeg.push({ host: job.host!, key: job.key }); return 1; },
      alive: () => true,
      kill: () => {},
    });
    if (launchedFfmpeg.length !== 1 || launchedFfmpeg[0]!.host !== 'host-a') {
      const evPath = join(root, 'gate-desk/events.jsonl');
      const events = existsSync(evPath) ? readFileSync(evPath, 'utf8') : '';
      return fail('placement-ffmpeg-must-pick-host-a', { launchedFfmpeg, reportA, events });
    }

    // Non-ffmpeg job placed on host-b when only host-b is offered (host-b is not quarantined).
    const storeB = fileDeskStore(join(root, 'gate-desk-b'), () => now);
    const roomOnlyB = room.filter(h => h.host === 'host-b');
    submit(storeB, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '46281', head: 'b'.repeat(40), changed_files: 'src/kit/gate-desk/index.ts' } }, now);
    const launchedNoFfmpeg: Array<{ host: string; key: string }> = [];
    dispatchOnce(storeB, kinds, {
      nowMs: now,
      runnerHost: 'hq',
      room: (lane) => lane === 'pregate' ? roomOnlyB : [],
      place: gatePlacement(now, storeB, root, { facts, slots: null }),
      launch: (job) => { launchedNoFfmpeg.push({ host: job.host!, key: job.key }); return 1; },
      alive: () => true,
      kill: () => {},
    });
    if (launchedNoFfmpeg.length !== 1 || launchedNoFfmpeg[0]!.host !== 'host-b') {
      return fail('host-b-must-accept-non-ffmpeg-job', { launchedNoFfmpeg, roomOnlyB });
    }

    // 3. Forced onto host-b (missing ffmpeg), host-c (missing node), or tool read error -> infra verdict naming the tool, no PREGATE-RED dir.
    const runForced = (host: string, pr: string, focusedRaw: string, failureTail: string) => {
      const job: Job = {
        schema: 1, key: `forced-${host}-${pr}`, kind: 'pregate-light', by: 'sim',
        params: { pr, head: HEAD }, status: 'running', attempt: 1, submittedAt: nowIso, queuedAt: nowIso, updatedAt: nowIso, host,
      };
      const payload = {
        head: HEAD, grade: 'L2', focused: ['src/field/field-reel.test.ts'],
        steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }],
        focusedRaw, failure: 'focused', failureTail,
      };
      return runPregateLightJob(job, {
        stateRoot: root, seatState: root, timeoutMs: 1_000, ratchet: null,
        ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
      });
    };

    const resFfmpeg = runForced('host-b', '46280', '(fail) field-reel > encodes mp4\nENOENT: no such file or directory, posix_spawn \'ffmpeg\'', 'posix_spawn \'ffmpeg\' ENOENT');
    if (!('failed' in resFfmpeg && resFfmpeg.failed && resFfmpeg.why?.includes('ffmpeg'))
      || !isInfraOutcome({ status: 'failed', result: { rc: null, why: resFfmpeg.why } })
      || existsSync(join(root, 'RES', 'evidence', 'PREGATE-RED', `46280-${HEAD.slice(0, 12)}-host-b`))) {
      return fail('forced-missing-ffmpeg-must-be-infra', resFfmpeg);
    }

    const resNode = runForced('host-c', '46386', '/usr/bin/env: \'node\': No such file or directory', '/usr/bin/env: \'node\': No such file or directory');
    if (!('failed' in resNode && resNode.failed && resNode.why?.includes('node'))
      || !isInfraOutcome({ status: 'failed', result: { rc: null, why: resNode.why } })
      || existsSync(join(root, 'RES', 'evidence', 'PREGATE-RED', `46386-${HEAD.slice(0, 12)}-host-c`))) {
      return fail('forced-missing-node-must-be-infra', resNode);
    }

    const resReadErr = runForced('host-d', '46282', '(fail) field-reel > encodes mp4\nEACCES: permission denied, posix_spawn \'ffmpeg\'', 'EACCES: permission denied, posix_spawn \'ffmpeg\'');
    if (!('failed' in resReadErr && resReadErr.failed && resReadErr.why?.includes('ffmpeg'))
      || !isInfraOutcome({ status: 'failed', result: { rc: null, why: resReadErr.why } })
      || existsSync(join(root, 'RES', 'evidence', 'PREGATE-RED', `46282-${HEAD.slice(0, 12)}-host-d`))) {
      return fail('forced-tool-read-error-must-be-infra', resReadErr);
    }

    ctx.recorder.event('toolchain.parity', {
      placedFfmpeg: launchedFfmpeg[0]!.host,
      placedNonFfmpeg: launchedNoFfmpeg[0]!.host,
      infraFfmpeg: resFfmpeg.why,
      infraNode: resNode.why,
      infraReadErr: resReadErr.why,
    });
    return { ok: true };
  } finally {
    resetResourceFactsCache();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-HOST-TOOLCHAIN-PARITY-PROOF',
  title: 'World ledger toolchain facts, tool-aware pregate placement, and infra verdict on missing/unreadable tool',
  run,
}];
