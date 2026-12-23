import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ensurePrLandHeavyRemote } from '../src/cli/pr-land-heavy-remote.js';
import { recordWorldEvents } from '../src/resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../src/kit/resource-facts/facts.js';
import { GATE_REMOTE_DEFAULTS, type RemoteRunOptions } from '../src/self-implement/gate-remote.js';

const script = resolve('scripts/ci-typecheck-main-delta.sh');
const head = 'a'.repeat(40);
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

for (const seed of [17, 83]) test(`fleet seed ${seed}: baseline OOM retries on another host, normal run passes`, () => {
  const dir = mkdtempSync(join(tmpdir(), `delta-fleet-${seed}-`));
  const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
  const oldPolicy = process.env.RESOURCE_FACTS_POLICY;
  try {
    const repo = join(dir, 'repo'), bin = join(dir, 'bin'), home = join(dir, 'home');
    mkdirSync(repo); mkdirSync(bin); mkdirSync(join(repo, 'node_modules'));
    mkdirSync(join(home, 'source/elanous-agent/scripts/land'), { recursive: true });
    mkdirSync(join(home, 'source/elanous-agent/graphs/policies'), { recursive: true });
    writeFileSync(join(home, 'source/elanous-agent/scripts/land/tsc-radius.ts'), 'fake');
    writeFileSync(join(home, 'source/elanous-agent/graphs/policies/tsc-radius.yaml'), 'fake');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'package.json'), '{}\n');
    git(repo, 'add', 'package.json'); git(repo, 'commit', '-qm', 'baseline');
    const main = git(repo, 'rev-parse', 'HEAD');
    const fake = join(bin, 'bun');
    writeFileSync(fake, `#!/bin/sh\ncase "$6" in\n  main-delta:baseline) if [ "$SIM_OOM" = 1 ]; then echo 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' >&2; exit 134; fi;;\nesac\nexit 0\n`);
    chmodSync(fake, 0o755);
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'ledger');
    process.env.RESOURCE_FACTS_POLICY = join(dir, 'missing-policy');
    for (const host of ['minim5', 'mbp', 'mshq', 'aws1', 'aws2', 'gcp1']) {
      recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { registryState: 'retired' } } }], process.env.RESOURCE_FACTS_LEDGER);
    }
    const hosts = [`sim${seed}a`, `sim${seed}b`];
    for (const [i, host] of hosts.entries()) {
      recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { roles: ['gate'], health: 'healthy', priority: i + 1, registryHealth: 'ready', ncpu: 32 - i, load1: 0, memAvailGb: 64, factsAt: new Date().toISOString() } } }], process.env.RESOURCE_FACTS_LEDGER);
    }
    resetResourceFactsCache();
    const calls: string[] = [], observed: Record<string, unknown>[] = [];
    let allOom = false;
    const runRemote = (options: RemoteRunOptions) => {
      calls.push(options.host);
      const oom = allOom || calls.length === 1;
      const r = spawnSync('bash', [script, main], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`, TMPDIR: dir, SIM_OOM: oom ? '1' : '0' } });
      return { kind: 'ran' as const, rc: r.status ?? 255, stdout: Buffer.from(r.stdout + (r.status === 0 ? '[pr-land-extra-gates] pass global=measured interference=measured files=1\n' : '')), stderr: Buffer.from(r.stderr), commit: head, host: options.host, ms: 1 };
    };
    const input = { pr: seed, head, main, repo, evidenceDir: join(dir, 'evidence') };
    const deps = { settings: { ...GATE_REMOTE_DEFAULTS, host: hosts[0], slotWaitSeconds: 0 }, runRemote, observe: (_event: string, data: Record<string, unknown>) => observed.push(data) };
    const result = ensurePrLandHeavyRemote(input, deps);
    expect(result).toMatchObject({ ok: true, source: 'remote', host: hosts[1] });
    expect(calls).toEqual(hosts);
    expect(observed).toContainEqual(expect.objectContaining({ outcome: 'unmeasured', reason: 'tsc-main-delta-oom', attemptedHost: hosts[0] }));
    calls.length = 0; allOom = true;
    const failed = ensurePrLandHeavyRemote({ ...input, pr: seed + 1000 }, deps);
    expect(failed).toMatchObject({ ok: false, source: 'unmeasured', reason: expect.stringContaining('tsc-main-delta-oom (infra unmeasured; retry exhausted)') });
    expect(calls).toEqual(hosts);
  } finally {
    if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    if (oldPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = oldPolicy;
    resetResourceFactsCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
