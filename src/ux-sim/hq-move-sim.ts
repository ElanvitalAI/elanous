import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hqFenceDecision, hqLease } from '../hq/hq.js';
import { hqMovePlan } from '../hq/move-plan.js';
import { checkPromotionMirror, promoteHq, type PromoteRunner } from '../hq/promote.js';
import { reallocatePoolsThroughRunner, transferHq } from '../hq/transfer.js';
import { fileLeaseStore, parseLease, serializeLease, type LeaseStore } from '../hq/lease.js';
import { activeResourcePools, declareResourcePool, readResourceLedger, reassignResourcePools } from '../resource-ledger/resource-ledger.js';
import { openMsgStore } from '../msg/msg-store.js';
import { configuredWorktreeRoot } from '../user-config.js';
import { machinePoolCapacity, parseMachinePoolDeclarations, type MachinePoolDeclaration } from '../resource-ledger/machine-pool-inventory.js';
import { createFakeSsh } from './fake-ssh.js';
import type { SimClock } from './fake-clock.js';

export type HqMoveFault = 'none' | 'target-unavailable' | 'partial-copy' | 'old-host-loss' | 'stale-pool';
export interface HqMoveObservation { event: string; verdict: string }
export interface HqMoveSimulationResult {
  pass: boolean;
  fault: HqMoveFault;
  observations: HqMoveObservation[];
  devices: string[];
}
export interface HqMoveRuntime {
  ssh: ReturnType<typeof createFakeSsh>;
  clock: SimClock;
  /** Executes only extracted Python bodies from the real promotion runbook in the isolated host home. */
  runPython: (source: string, home: string, env: Record<string, string>) => { status: number | null; stdout: string; stderr: string };
}

const SOURCE = 'MacBookProM5';
const TARGET = 'MacStudioB1';
const SOURCE_ALIAS = 'mbp';
const TARGET_ALIAS = 'msb1';
const GENERATION = 'sim-20261109T0600Z';

function leaseDeps(store: LeaseStore, root: string, host: string, clock: SimClock) {
  const hostPath = join(root, `${host}.host`);
  const localPath = join(root, `${host}.local.json`);
  const seenPath = join(root, `${host}.seen-generation`);
  writeFileSync(hostPath, `${host}\n`, { mode: 0o600 });
  return { config: { arbiter: 'local', hostName: host, standby: host === SOURCE ? TARGET_ALIAS : SOURCE_ALIAS }, store,
    hostPath, localPath, seenPath, now: () => clock.now(), log: () => {} };
}

function sourcePools(): MachinePoolDeclaration[] {
  return parseMachinePoolDeclarations({ pools: ['gate', 'sim'].map((purpose) => ({
    purpose,
    members: [{ host: SOURCE_ALIAS, count: 2, digest: `sha256:${'a'.repeat(64)}`, role: 'both' }],
    fanoutGroupId: `hq-move-${purpose}`,
    fanoutGroup: { shard: { kind: purpose === 'gate' ? 'gate' : 'code', input: 'move input', result: 'move result', fingerprint: 'sha256:move' } },
    fingerprint: { runtime: 'bun', environment: 'simulation', skillPacks: [] },
    cleanup: { procedure: 'remove sandbox', verify: 'no active leases' },
  })) });
}

// The runbook uses the OS clock; fake timers replace Date.now(), but not file timestamps.
function wallSeconds(stamp: string): number {
  writeFileSync(stamp, '', { mode: 0o600 });
  return Math.floor(statSync(stamp).mtimeMs / 1_000);
}

interface MirrorFixture {
  targetHome: string;
  sourceResourceLedger: string;
  mirror: string;
  sourceState: { ledger: string[]; worktree: string[]; mail: string[] };
}

/** msb1's ~/.elanous-hqstate-mirror as hq-survival-backup.sh apply_mirror leaves it: real SQLite, a stamp, a federation.yaml. */
function createMirrorFixture(root: string, clock: SimClock): MirrorFixture {
  const targetHome = join(root, 'hosts', TARGET_ALIAS);
  const mirror = join(targetHome, '.elanous-hqstate-mirror');
  const sourceResourceLedger = join(root, 'source', 'resource-ledger', 'events.jsonl');
  mkdirSync(join(targetHome, '.elanous-hqcfg'), { recursive: true, mode: 0o700 });
  mkdirSync(mirror, { recursive: true, mode: 0o700 });
  mkdirSync(join(targetHome, '.elanous-hqstate'), { recursive: true, mode: 0o700 });
  writeFileSync(join(targetHome, '.elanous-hqstate', 'config.json'), `${JSON.stringify({ tools: { selfImplement: { worktreeRoot: join(targetHome, '.elanous-hqstate', 'worktrees') } } })}\n`, { mode: 0o600 });
  writeFileSync(join(targetHome, '.elanous-hqcfg', 'config.json'), `${JSON.stringify({ hq: { hostName: TARGET } })}\n`, { mode: 0o600 });
  for (const pool of sourcePools()) declareResourcePool(pool, new Date(clock.now()), sourceResourceLedger);

  const sourceState = { ledger: ['gate', 'sim'], worktree: ['branch:opt/sim-hq-move'], mail: ['pending-op-reply'] };
  const sourceMail = join(root, 'source', 'msg', 'messages.db');
  const msgStore = openMsgStore(sourceMail);
  msgStore.post({ from: 'OPT', to: 'OP', kind: 'report', body: 'pending-op-reply' });
  msgStore.close();
  // A byte-copied WAL database needs its journal checkpointed and a portable
  // rollback journal mode before a read-only Python integrity check can open it.
  const portableMail = new Database(sourceMail);
  portableMail.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
  portableMail.close();
  const features = new Database(join(root, 'source', 'features.sqlite'));
  features.run('create table features (id text primary key)');
  features.run("insert into features values ('SIM-HQ-MOVE')");
  features.close();
  const files: Record<string, string | Buffer> = {
    'release/features.sqlite': readFileSync(join(root, 'source', 'features.sqlite')),
    'config.json': `${JSON.stringify({ tools: { selfImplement: { worktreeRoot: join(targetHome, '.elanous-hqstate', 'worktrees') } } })}\n`,
    'worktrees/OPT-SIM-HQ-MOVE/HEAD': 'branch:opt/sim-hq-move\n',
    'msg/messages.db': readFileSync(sourceMail),
    'resource-ledger/events.jsonl': readFileSync(sourceResourceLedger, 'utf8'),
    'federation.yaml': 'version: 1\n',
    // The runbook's Python reads the host wall clock, not the simulated one.
    '.mirror-applied': `${wallSeconds(join(mirror, '.mirror-applied'))} ${GENERATION}\n`,
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(mirror, path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(join(mirror, path), content, { mode: 0o600 });
  }
  // The freshness check lints federation.yaml through the installed CLI; the isolated host carries a passing stand-in.
  mkdirSync(join(targetHome, 'bin'), { recursive: true, mode: 0o700 });
  writeFileSync(join(targetHome, 'bin', 'elanous'), '#!/bin/sh\ncase "$*" in "federation lint --file "*) exit 0;; esac\nexit 9\n', { mode: 0o700 });
  return { targetHome, sourceResourceLedger, mirror, sourceState };
}

function pythonBody(command: string): string | null {
  const marker = "python3 - <<'PY'\n";
  const start = command.indexOf(marker);
  if (start < 0) return null;
  const bodyStart = start + marker.length;
  const end = command.lastIndexOf('\nPY');
  if (end < bodyStart) return null;
  return command.slice(bodyStart, end);
}

function pythonEnv(command: string): Record<string, string> {
  const env: Record<string, string> = {};
  const prefix = command.slice(0, command.indexOf("python3 - <<'PY'"));
  for (const match of prefix.matchAll(/\b(HQ_PROMOTE_[A-Z0-9_]+)=([^\s]+)/g)) env[match[1]!] = match[2]!;
  return env;
}

function promotionRunner(store: LeaseStore, fault: HqMoveFault, fixture: MirrorFixture, copied: { ok: boolean }, runtime: HqMoveRuntime): PromoteRunner {
  const python = (script: string) => {
    const body = pythonBody(script);
    if (!body) return { status: 2, stdout: '', stderr: 'promotion Python body missing' };
    return runtime.runPython(body, fixture.targetHome, { ...pythonEnv(script), PATH: `${join(fixture.targetHome, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}` });
  };
  return {
    lease: () => {
      const now = store.read().now;
      const record = parseLease(store.read().raw);
      return { holder: record?.holder ?? null, generation: record?.generation ?? null,
        expired: !record || now - record.renewedAt > record.ttlSeconds * 1_000 };
    },
    run(host, script) {
      const transport = runtime.ssh.ssh(host, script, 120_000);
      if (transport.rc !== 0) return { status: transport.rc, stdout: '', stderr: transport.output };
      if (script.includes('promote lock held')) {
        const port = /-iTCP:(\d+) -sTCP:LISTEN/.exec(script)?.[1];
        return port ? { status: 0, stdout: `port=${port} available`, stderr: '' }
          : { status: 2, stdout: '', stderr: 'promotion port probe missing' };
      }
      if (script.includes('index.html present')) return { status: 0, stdout: 'index.html present', stderr: '' };
      if (script.includes('codex mcp list')) return { status: 0, stdout: 'MCP entries=3', stderr: '' };
      if (script.includes('hq promote --help')) return { status: 0, stdout: `host=${TARGET}`, stderr: '' };
      if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) return python(script);
      if (script.includes('HQ_PROMOTE_MIRROR_TAG=')) {
        // A mirror replaced mid-promotion (apply_mirror always rewrites the stamp) must be refused.
        if (fault === 'partial-copy') writeFileSync(join(fixture.mirror, '.mirror-applied'), `${wallSeconds(join(fixture.mirror, '.mirror-applied'))} sim-replaced\n`, { mode: 0o600 });
        const result = python(script);
        copied.ok = result.status === 0 && /promotion files=\d+ bytes=\d+B/.test(result.stdout);
        return result;
      }
      if (script.includes("config['hq'] = hq")) {
        const body = pythonBody(script);
        if (!body) return { status: 2, stdout: '', stderr: 'target config Python body missing' };
        return runtime.runPython(body, fixture.targetHome, pythonEnv(script));
      }
      if (script.includes('nexus run')) {
        const port = /nexus run --port (\d+)/.exec(script)?.[1];
        return port ? { status: 0, stdout: `health=200 port=${port} pid=81 listener_pid=81`, stderr: '' }
          : { status: 2, stdout: '', stderr: 'promotion nexus port missing' };
      }
      if (script.includes('steward mode rescue')) return { status: 0, stdout: '{"mode":"rescue"}', stderr: '' };
      if (script.includes('promote.lock')) return { status: 0, stdout: '', stderr: '' };
      return { status: 2, stdout: '', stderr: `unexpected simulated promotion command: ${script.slice(0, 80)}` };
    },
  };
}

function migrationState(home: string) {
  const stateRoot = join(home, '.elanous-hqstate');
  const pools = activeResourcePools(readResourceLedger(join(stateRoot, 'resource-ledger', 'events.jsonl')));
  const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
  let mail: string[];
  try { mail = store.list('OP').map((message) => message.body); }
  finally { store.close(); }
  const worktreeRoot = configuredWorktreeRoot(join(stateRoot, 'config.json'));
  const worktreeFile = join(worktreeRoot, 'OPT-SIM-HQ-MOVE', 'HEAD');
  const worktree = existsSync(worktreeFile) ? [readFileSync(worktreeFile, 'utf8').trim()] : [];
  return { ledger: pools.map((pool) => pool.purpose).sort(), worktree, mail };
}

/** Run production HQ transfer/promotion and resource-ledger pool updates through declared fake host/clock boundaries. */
export function runHqMoveSimulation(root: string, fault: HqMoveFault = 'none', runtime: HqMoveRuntime): HqMoveSimulationResult {
  if (!['none', 'target-unavailable', 'partial-copy', 'old-host-loss', 'stale-pool'].includes(fault)) throw new Error(`unsupported HQ move fault: ${fault}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const leasePath = join(root, 'arbiter', 'lease.json');
  const store = fileLeaseStore(leasePath, () => runtime.clock.now());
  const now = runtime.clock.now();
  if (!store.cas(null, serializeLease({ holder: SOURCE, generation: 7, acquiredAt: now - 100, renewedAt: now, ttlSeconds: 1_500 }))) {
    throw new Error('could not seed isolated HQ lease');
  }
  const sourceDeps = leaseDeps(store, root, SOURCE, runtime.clock);
  const targetDeps = leaseDeps(store, root, TARGET, runtime.clock);
  const fixture = createMirrorFixture(root, runtime.clock);
  const targetResourceLedger = join(fixture.targetHome, '.elanous-hqstate', 'resource-ledger', 'events.jsonl');
  const cron = '*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n';
  const plan = hqMovePlan('msb1', {
    hostFile: sourceDeps.hostPath, localHost: () => SOURCE,
    crontab: () => ({ status: 0, stdout: cron, stderr: '' }), loops: () => [],
    ssh: (host) => (fault !== 'target-unavailable' && runtime.ssh.ssh(host, 'hq move target preflight').rc === 0)
      ? { status: 0, stdout: `present\n${TARGET_ALIAS}`, stderr: '' }
      : { status: 255, stdout: '', stderr: 'injected target unreachable' },
    launchctl: () => ({ status: 0, stdout: 'com.elanous.nexus', stderr: '' }),
  });
  const copied = { ok: false };
  const calls: Array<{ host: string; command: string }> = [];
  const run = (host: string, command: string) => {
    calls.push({ host, command });
    const transport = runtime.ssh.ssh(host, command, 30_000);
    if (fault === 'target-unavailable' && host === TARGET_ALIAS) return { status: 255, stdout: '', stderr: 'injected target unreachable' };
    if (transport.rc !== 0) return { status: transport.rc, stdout: '', stderr: transport.output };
    const name = host === SOURCE_ALIAS ? SOURCE : TARGET;
    if (fault === 'old-host-loss' && host === SOURCE_ALIAS && command.startsWith('elanous hq fence --role cron --')
      && parseLease(store.read().raw)?.holder === TARGET) return { status: 255, stdout: '', stderr: 'injected old host loss' };
    if (command.includes('python3 -')) return { status: 0, stdout: `${name}\n`, stderr: '' };
    if (command.includes('fence-audit --json')) return { status: 0, stdout: `${cron}---HQ-AUDIT---\n[]\n`, stderr: '' };
    if (command.startsWith('elanous hq fence --role cron --')) {
      const decision = hqFenceDecision('cron', host === SOURCE_ALIAS ? sourceDeps : targetDeps);
      return decision.run
        ? { status: 0, stdout: `HQ_FENCE_ALLOWED:${decision.generation}`, stderr: '' }
        : { status: 0, stdout: '', stderr: `hq fence: skip · ${decision.reason}` };
    }
    if (command.includes('lease release')) {
      const match = command.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
      if (!match) return { status: 2, stdout: '', stderr: 'missing lease expectation' };
      const result = hqLease('release', host === SOURCE_ALIAS ? sourceDeps : targetDeps,
        { expectedHolder: match[1], expectedGeneration: Number(match[2]) });
      return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' }
        : { status: 2, stdout: '', stderr: result.reason };
    }
    if (command.includes('lease acquire')) {
      const deps = host === SOURCE_ALIAS ? sourceDeps : targetDeps;
      const result = hqLease('acquire', deps, { host: deps.config.hostName });
      return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' }
        : { status: 2, stdout: '', stderr: result.reason };
    }
    return { status: 2, stdout: '', stderr: `unexpected simulated SSH command: ${command.slice(0, 80)}` };
  };
  const transfer = transferHq('promote', true, {
    store, run, confirm: () => true, home: SOURCE_ALIAS, standby: TARGET_ALIAS,
    mirrorCheck: (host) => checkPromotionMirror(host, promotionRunner(store, fault, fixture, { ok: false }, runtime)),
    promote: (host) => promoteHq(host, true, promotionRunner(store, fault, fixture, copied, runtime)),
    reallocatePools: (from, to) => fault === 'stale-pool' ? null : reallocatePoolsThroughRunner(from, to, (host, command) => {
      const match = command.match(/--from-host '([^']+)' --to-host '([^']+)'/);
      if (host !== to || !match) return { status: 2, stdout: '', stderr: 'pool reallocation command lost host arguments' };
      try {
        const reassigned = reassignResourcePools(match[1]!, match[2]!, new Date(runtime.clock.now()), targetResourceLedger);
        return { status: 0, stdout: JSON.stringify({ ok: true, reassigned }), stderr: '' };
      } catch (error) { return { status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }; }
    }),
    journalDir: join(root, 'journal'),
  });
  const finalLease = parseLease(store.read().raw);
  const targetState = migrationState(fixture.targetHome);
  const stateMatches = JSON.stringify(targetState) === JSON.stringify(fixture.sourceState);
  const copiedSuccessfully = copied.ok && stateMatches;
  const activeLedger = finalLease?.holder === TARGET && existsSync(targetResourceLedger)
    ? targetResourceLedger : fixture.sourceResourceLedger;
  const capacity = machinePoolCapacity(activeResourcePools(readResourceLedger(activeLedger)));
  const sourceFence = hqFenceDecision('cron', sourceDeps);
  const targetFence = hqFenceDecision('cron', targetDeps);
  const observations: HqMoveObservation[] = [
    { event: 'move-plan', verdict: [plan.unfencedCron.status, plan.hostLoops.status, plan.targetHost.status, plan.nexusLaunchd.status].join('/') },
    { event: 'transfer', verdict: transfer.ok ? 'complete' : (transfer.steps.find(step => step.status === 'failed')?.step ?? transfer.steps.at(-1)?.step ?? 'failed') },
    { event: 'state-copy', verdict: copiedSuccessfully
      ? `verified:ledger=${targetState.ledger.length},worktree=${targetState.worktree.length},mail=${targetState.mail.length}`
      : `failed:ledger=${targetState.ledger.length},worktree=${targetState.worktree.length},mail=${targetState.mail.length}; ${transfer.steps.find((step) => step.step.includes('promotion ③ copy to promotion universe') && step.status === 'failed')?.measurement ?? 'no copy diagnostic'}` },
    { event: 'lease', verdict: `${finalLease?.holder ?? 'none'}@${finalLease?.generation ?? 'none'}` },
    { event: 'source-fence', verdict: sourceFence.run ? 'allowed' : 'retired' },
    { event: 'target-fence', verdict: targetFence.run ? 'allowed' : 'blocked' },
    { event: 'promotion-safety', verdict: !copiedSuccessfully && targetFence.run
      ? 'failure:new-owner-still-allowed-after-copy-failure' : 'safe:single-fenced-owner' },
    { event: 'pool-reallocation', verdict: Object.keys(capacity).join(',') },
    { event: 'old-host-ssh-commands', verdict: String(calls.filter((call) => call.host === SOURCE_ALIAS).length) },
    { event: 'fake-ssh-configured-hosts', verdict: [...new Set(runtime.ssh.calls.filter((call) => call.activeSessions !== null).map((call) => call.host))].sort().join(',') },
  ];
  const expectedFault = fault === 'target-unavailable' ? !transfer.ok && finalLease?.holder === SOURCE
    : fault === 'partial-copy' ? false
      : fault === 'old-host-loss' ? !transfer.ok && finalLease?.holder === TARGET && copiedSuccessfully
    : fault === 'stale-pool' ? !transfer.ok && finalLease?.holder === TARGET && SOURCE_ALIAS in capacity
          : transfer.ok && copiedSuccessfully && finalLease?.holder === TARGET && finalLease.generation === 8
            && !sourceFence.run && targetFence.run && !(SOURCE_ALIAS in capacity) && TARGET_ALIAS in capacity;
  return { pass: expectedFault, fault, observations,
    devices: [...new Set([...runtime.ssh.calls.map((call) => `fake-ssh:${call.host}`), 'fake-clock'])] };
}
