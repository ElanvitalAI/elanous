import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateHostKeySigner, installSignedStandbyHostKeyToKnownHosts, signStandbyHostKey, verifySignedStandbyHostKey } from '../../../hq/hostkey-trust.js';
import { hqFenceRun, hqLease } from '../../../hq/hq.js';
import { decideAcquire, defaultSshRunner, fileLeaseStore, parseLease, serializeLease, type SshRunner } from '../../../hq/lease.js';
import { TIER1_PATHS, transferHq, type TransferDeps } from '../../../hq/transfer.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const STANDBY_HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStandbyHqPreparedHostKey0000000000000000';
const UNKNOWN_HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIUnknownRogueHostKey00000000000000000000';

export async function verifyStandbySwitchHostKeyTrust(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(ctx.universeRoot, 'hq-hostkey-switch-'));
  const oldPath = process.env.PATH;
  const oldHome = process.env.HOME;
  try {
    const binDir = join(dir, 'bin');
    const hostsDir = join(dir, 'hosts');
    const arbiterDir = join(dir, 'arbiter');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(arbiterDir, { recursive: true });

    const servers = ['server-1', 'server-2', 'server-3'] as const;
    const allHosts = ['primary-hq', 'standby-hq', ...servers] as const;
    for (const h of allHosts) {
      mkdirSync(join(hostsDir, h, '.ssh'), { recursive: true, mode: 0o700 });
      writeFileSync(join(hostsDir, h, '.ssh', 'known_hosts'), '', { mode: 0o600 });
    }
    writeFileSync(join(hostsDir, 'standby-hq', '.ssh', 'ssh_host_ed25519_key.pub'), `${STANDBY_HOST_KEY} root@standby-hq\n`, { mode: 0o644 });

    // Real strict-SSH shim: requires StrictHostKeyChecking=yes and verifies target's presented key against $HOME/.ssh/known_hosts.
    const keyMapPath = join(dir, 'presented-keys.json');
    writeFileSync(keyMapPath, JSON.stringify({
      'standby-hq': STANDBY_HOST_KEY,
      'unknown-hq': UNKNOWN_HOST_KEY,
    }));
    writeFileSync(join(binDir, 'ssh'), `#!/bin/sh
strict=0
target=""
for arg in "$@"; do
  if [ "$arg" = "StrictHostKeyChecking=yes" ]; then strict=1; fi
  case "$arg" in
    -*) ;;
    StrictHostKeyChecking=*|BatchMode=*|ConnectTimeout=*) ;;
    *) if [ -z "$target" ]; then target="$arg"; fi ;;
  esac
done
if [ "$strict" != "1" ]; then exit 255; fi
kh="$HOME/.ssh/known_hosts"
[ -f "$kh" ] || exit 255
exec "${process.execPath}" -e '
const fs = require("node:fs");
const target = process.argv[1];
const kh = fs.readFileSync(process.argv[2], "utf8");
const keys = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const presented = keys[target];
if (!presented) process.exit(255);
const expected = target + " " + presented;
const trusted = kh.split(/\\r?\\n/).some((line) => line.trim() === expected);
process.exit(trusted ? 0 : 255);
' "$target" "$kh" ${JSON.stringify(keyMapPath)}
`);
    chmodSync(join(binDir, 'ssh'), 0o755);
    process.env.PATH = `${binDir}:${oldPath ?? ''}`;

    // Verify servers do NOT trust standby-hq before the switch.
    for (const server of servers) {
      process.env.HOME = join(hostsDir, server);
      const pre = defaultSshRunner('standby-hq', 'true').status;
      if (pre !== 255) {
        return { ok: false, reason: 'standby key trusted before distribution', diff: `${server} pre-switch status=${pre}` };
      }
    }

    const now = 1_700_000_000;
    const store = fileLeaseStore(join(arbiterDir, 'lease.json'), () => now);
    store.cas(null, serializeLease({ holder: 'primary-hq', generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
    writeFileSync(join(hostsDir, 'primary-hq', 'host'), 'primary-hq\n');
    writeFileSync(join(hostsDir, 'standby-hq', 'host'), 'standby-hq\n');

    const signer = generateHostKeySigner();
    const installations: { host: string; script: string; input: string }[] = [];
    let forgedOnTheWayTo = '';
    const releaseSnapshots: { host: string; contents: string; signed: boolean }[][] = [];
    const run: SshRunner = (host, script, input) => {
      if (script.includes('known_hosts') && input) installations.push({ host, script, input });
      const hostHome = join(hostsDir, host);
      if (script.includes('ssh_host_ed25519_key.pub') || script.includes('known_hosts')) {
        let sent = input ?? '';
        if (script.includes('known_hosts') && host === forgedOnTheWayTo) {
          const read = JSON.parse(sent);
          sent = JSON.stringify({ ...read, bundle: signStandbyHostKey(read.bundle.payload, generateHostKeySigner()) });
        }
        const res = spawnSync('bash', ['-c', script], {
          input: sent,
          encoding: 'utf8',
          env: { ...process.env, HOME: hostHome },
        });
        return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
      }
      const current = store.read();
      const record = parseLease(current.raw);
      if (script.includes('python3 -')) return { status: 0, stdout: `${host}\n`, stderr: '' };
      if (script.includes('fence-audit --json')) {
        return { status: 0, stdout: `*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n`, stderr: '' };
      }
      if (script.startsWith('elanous hq fence --role cron --')) {
        const cmdMatch = script.match(/-- sh -c '([^']+)'/);
        const allowed = record && record.renewedAt !== 0 && record.holder === host;
        if (!allowed) return { status: 0, stdout: '', stderr: 'hq fence: skip\n' };
        const res = spawnSync('sh', ['-c', cmdMatch?.[1] ?? 'true'], {
          encoding: 'utf8',
          env: { ...process.env, ELANOUS_HQ_GENERATION: String(record.generation) },
        });
        return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
      }
      if (script.includes('lease release')) {
        releaseSnapshots.push(servers.map((server) => {
          const call = installations.find((entry) => entry.host === server);
          const sent = call ? JSON.parse(call.input) : null;
          const path = join(hostsDir, server, '.ssh', 'known_hosts');
          return { host: server, contents: existsSync(path) ? readFileSync(path, 'utf8') : '', signed: sent !== null && verifySignedStandbyHostKey(sent.bundle, [signer.publicKeyPem]).ok };
        }));
        const match = script.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
        if (!match) return { status: 2, stdout: '', stderr: 'missing release expectation' };
        const released = hqLease('release', {
          config: { hostName: host },
          store,
          hostPath: join(hostHome, 'host'),
          localPath: join(hostHome, 'local.json'),
          seenPath: join(hostHome, 'seen'),
          log: () => {},
        }, { expectedHolder: match[1], expectedGeneration: Number(match[2]) });
        return released.ok
          ? { status: 0, stdout: JSON.stringify(released), stderr: '' }
          : { status: 2, stdout: '', stderr: released.reason };
      }
      if (script.includes('lease acquire')) {
        const decision = decideAcquire(record, host, now);
        if (!decision.ok || !store.cas(current.raw, serializeLease(decision.next))) return { status: 2, stdout: '', stderr: 'refused' };
        return { status: 0, stdout: JSON.stringify({ ok: true, record: decision.next }), stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `unexpected script: ${script.slice(0, 80)}` };
    };

    const deps: TransferDeps = {
      store,
      run,
      home: 'primary-hq',
      standby: 'standby-hq',
      servers: [...servers],
      hostKeySigner: signer,
      journalDir: join(dir, 'journal'),
      confirm: () => true,
      mirrorCheck: () => ({ ok: true, measurement: 'mirror age=10s dbs=5/5 lint=0' }),
      reallocatePools: () => 0,
      promote: (host) => ({
        ok: true,
        host,
        apply: true,
        lines: [{ step: '⑤ nexus health', status: 'done', measurement: 'health=200', command: 'nexus' }],
      }),
    };

    // A server that refuses the signature stops the move before the old headquarters lets go, and the answer names that server.
    forgedOnTheWayTo = 'server-2';
    const refused = transferHq('promote', true, deps);
    const refusedStep = refused.steps.find((s) => s.step === '⑤a distribute standby host key');
    const holder = parseLease(store.read().raw)?.holder;
    if (refused.ok || refusedStep?.status !== 'failed' || !refusedStep.measurement.includes('signature refused by server-2') || holder !== 'primary-hq') {
      return { ok: false, reason: 'a refused signature must stop the switch', diff: `expected a stop that names server-2 and primary-hq still in charge, observed ${JSON.stringify({ ok: refused.ok, step: refusedStep, holder })}` };
    }
    forgedOnTheWayTo = '';
    installations.length = 0;

    const transfer = transferHq('promote', true, deps);
    if (!transfer.ok) {
      return { ok: false, reason: 'standby HQ switch failed', diff: JSON.stringify(transfer.steps) };
    }

    const expectedSnapshot = servers.map((host) => ({ host, contents: `standby-hq ${STANDBY_HOST_KEY}\n`, signed: true }));
    if (JSON.stringify(releaseSnapshots) !== JSON.stringify([expectedSnapshot])) {
      return { ok: false, reason: 'signed installation must precede release on every server', diff: `expected ${JSON.stringify([expectedSnapshot])}, observed ${JSON.stringify(releaseSnapshots)}` };
    }
    if (installations.length !== 3) return { ok: false, reason: 'remote distribution calls', diff: `expected 3 server scripts, observed ${installations.length}` };
    for (const call of installations) {
      const home = join(hostsDir, call.host);
      const kh = join(home, '.ssh', 'known_hosts');
      const expected = `standby-hq ${STANDBY_HOST_KEY}\n`;
      const execute = (input: string) => spawnSync('bash', ['-c', call.script], {
        input, encoding: 'utf8', env: { ...process.env, HOME: home },
      });
      const first = readFileSync(kh, 'utf8');
      const twice = execute(call.input);
      const repeated = readFileSync(kh, 'utf8');
      if (first !== expected || twice.status !== 0 || repeated !== expected) {
        return { ok: false, reason: 'signed remote install must be idempotent', diff: `expected status 0 and ${JSON.stringify(expected)} twice, observed status ${twice.status}, first ${JSON.stringify(first)}, second ${JSON.stringify(repeated)}` };
      }
      const sent = JSON.parse(call.input);
      const foreign = generateHostKeySigner();
      const foreignBundle = signStandbyHostKey(sent.bundle.payload, foreign);
      for (const [label, bundle] of [['unsigned', { ...sent.bundle, signature: '' }], ['foreign', foreignBundle]] as const) {
        const result = execute(JSON.stringify({ ...sent, bundle }));
        const after = readFileSync(kh, 'utf8');
        if (result.status === 0 || result.status === null || after !== expected) {
          return { ok: false, reason: `${label} remote bundle must be rejected`, diff: `expected nonzero status and ${JSON.stringify(expected)}, observed status ${result.status} and ${JSON.stringify(after)}` };
        }
      }
      // A directory at the destination makes rename fail even when running as root.
      const blockedHome = join(dir, `blocked-${call.host}`);
      const blockedKh = join(blockedHome, '.ssh', 'known_hosts');
      mkdirSync(blockedKh, { recursive: true });
      const failedWrite = spawnSync('bash', ['-c', call.script], {
        input: call.input, encoding: 'utf8', env: { ...process.env, HOME: blockedHome },
      });
      if (failedWrite.status === 0 || failedWrite.status === null || !existsSync(blockedKh)) {
        return { ok: false, reason: 'unwritable remote destination must fail', diff: `expected nonzero status and existing destination, observed status ${failedWrite.status}, exists ${existsSync(blockedKh)}` };
      }
    }

    const distIdx = transfer.steps.findIndex((s) => s.step === '⑤a distribute standby host key' && s.status === 'done');
    const releaseIdx = transfer.steps.findIndex((s) => s.step === '⑥ release old lease');
    const promoteIdx = transfer.steps.findIndex((s) => s.step.startsWith('⑧ promotion'));
    if (distIdx < 0 || releaseIdx < 0 || promoteIdx < 0 || !(distIdx < releaseIdx && distIdx < promoteIdx)) {
      return { ok: false, reason: 'host key distribution did not precede promotion', diff: JSON.stringify({ distIdx, releaseIdx, promoteIdx }) };
    }

    // Every server must now trust standby-hq AND still reject unknown-hq.
    for (const server of servers) {
      process.env.HOME = join(hostsDir, server);
      const khPath = join(hostsDir, server, '.ssh', 'known_hosts');
      if (!existsSync(khPath) || !readFileSync(khPath, 'utf8').includes(`standby-hq ${STANDBY_HOST_KEY}`)) {
        return { ok: false, reason: 'server missing standby host key after switch', diff: `${server} known_hosts missing standby-hq` };
      }
      const trustStandby = defaultSshRunner('standby-hq', 'true').status;
      if (trustStandby !== 0) {
        return { ok: false, reason: 'server failed to trust promoted standby HQ', diff: `${server} standby-hq status=${trustStandby}` };
      }
      const rejectUnknown = defaultSshRunner('unknown-hq', 'true').status;
      if (rejectUnknown !== 255) {
        return { ok: false, reason: 'server accepted unknown host key', diff: `${server} unknown-hq status=${rejectUnknown}` };
      }

      // Signed path rejects untrusted/tampered bundles.
      const rogueSigner = generateHostKeySigner();
      const rogueBundle = signStandbyHostKey({
        version: 1,
        host: 'unknown-hq',
        hostAliases: [],
        publicKey: UNKNOWN_HOST_KEY,
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        generation: 8,
      }, rogueSigner);
      const rejected = installSignedStandbyHostKeyToKnownHosts(khPath, rogueBundle, [signer.publicKeyPem]);
      if (rejected.ok) {
        return { ok: false, reason: 'untrusted signed bundle accepted', diff: `${server} accepted rogue signer` };
      }
    }

    // Sanity check TIER1_PATHS import stays referenced cleanly.
    if (TIER1_PATHS.length === 0) return { ok: false, reason: 'empty TIER1_PATHS', diff: 'expected non-empty TIER1_PATHS, observed 0' };
    return { ok: true };
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-DR-HQ-HOSTKEY-TRUST',
  title: 'Standby HQ switch distributes signed host key to all servers before promotion and rejects unknown keys',
  run: verifyStandbySwitchHostKeyTrust,
}];
