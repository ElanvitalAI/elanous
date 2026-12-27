// HOST-READINESS-GATE scene sandbox — the boundaries only: a machine (HOME ⊕ this machine's real tools WITHOUT node ⊕ a tailnet stub)
// and its ssh transport (a local bash). The scene modules drive the product code through these; nothing here re-implements a check.
// The real node / node-pty search and the ready judgement live in host-readiness-core.ts.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { loadReadinessPolicy, parseReadinessPolicy, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import { hostsFor, type RoutePurpose } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import { runOnRemote, type GateRemoteRunner, type RemoteRunOutcome } from '../../../self-implement/gate-remote.js';

export const REPO = resolve(import.meta.dir, '../../../..');
export const exe = (path: string, body: string): void => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };
// the machine tools a gate host has (never node) — resolved on this machine, linked into the sandbox PATH
export const TOOLS = ['sh', 'bash', 'env', 'uname', 'awk', 'df', 'date', 'head', 'tail', 'cut', 'mktemp', 'rm', 'mkdir', 'tar', 'gzip', 'curl', 'sha256sum',
  'shasum', 'cat', 'tr', 'paste', 'find', 'chmod', 'sleep', 'printf', 'basename', 'dirname', 'pwd', 'readlink', 'perl', 'ps', 'flock', 'lockf',
  'git', 'sysctl', 'ls', 'cp', 'mv', 'ln', 'grep', 'sed', 'wc', 'xargs', 'id', 'true', 'false', 'touch', 'sort', 'uniq', 'expr', 'test', 'kill', 'tee', 'cksum'];

export const which = (name: string, dirs: readonly string[]): string | null => {
  for (const d of dirs) { const p = join(d, name); if (existsSync(p)) return p; }
  return null;
};
export const searchDirs = (): string[] => [...new Set([...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))];

/** The sandbox PATH: links to this machine's tools (no node) ⊕ the real bun. */
export function sysbin(root: string): string {
  const dir = join(root, 'sysbin'); mkdirSync(dir, { recursive: true });
  for (const t of TOOLS) { const p = which(t, searchDirs()); if (p && !existsSync(join(dir, t))) symlinkSync(p, join(dir, t)); }
  if (!existsSync(join(dir, 'bun'))) symlinkSync(process.execPath, join(dir, 'bun'));
  return dir;
}

/** the node-pty package a sandbox checkout depends on: this repo's installed one (native · loaded by the real node) */
export const vendorPty = join(REPO, 'node_modules', 'node-pty');

export interface Machine { readonly home: string; readonly stubs: string; readonly prefix: string }
export const checkout = (home: string, rel: string): string => {
  const d = join(home, rel); mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q', d]);
  spawnSync('git', ['-C', d, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'init']);
  return d;
};
function makeWritable(target: string): void {
  const st = lstatSync(target);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    chmodSync(target, st.mode | 0o700);
    for (const entry of readdirSync(target)) makeWritable(join(target, entry));
  } else {
    chmodSync(target, st.mode | 0o200);
  }
}

/** One synthetic machine: HOME ⊕ a tailnet stub ⊕ an empty install prefix. `deps` = a checkout whose package.json needs node-pty
 *  (vendored from this repo · lockfile made once · node_modules removed: the dependency is NOT installed). */
export function makeHost(root: string, name: string, env: (m: Machine) => NodeJS.ProcessEnv, opts: { deps?: boolean; secondCheckoutWithModules?: boolean } = {}): Machine {
  const base = join(root, name); const m: Machine = { home: join(base, 'home'), stubs: join(base, 'stubs'), prefix: join(base, 'prefix') };
  mkdirSync(m.home, { recursive: true }); mkdirSync(m.stubs, { recursive: true }); mkdirSync(m.prefix, { recursive: true });
  exe(join(m.stubs, 'tailscale'), 'exit 0');   // the tailnet daemon answers (not what this scene measures)
  // The sandbox has an installed CLI and a healthy relay, not the real host's credentials.
  const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version as string;
  exe(join(m.stubs, 'eln'), `case "$*" in --version) echo '${version}' ;; 'brain relay status --json') exit 0 ;; *) exit 1 ;; esac`);
  const co = checkout(m.home, 'source/elanous-agent');
  spawnSync('git', ['-C', co, 'remote', 'add', 'origin', 'https://example.invalid/elanous.git']);
  // RESOURCE-READINESS-CONTRACT: a worker that commits has a git identity (the fleet lane asks · not what this scene measures)
  for (const [k, v] of [['user.name', 'sim'], ['user.email', 'sim@example.invalid']]) spawnSync('git', ['-C', co, 'config', k!, v!]);
  // …and the pregate runtime files the pregate lane asks for (gate_runtime · present, never on this scene's PATH)
  for (const f of loadReadinessPolicy().gateRuntimeFiles) { mkdirSync(dirname(join(m.home, f)), { recursive: true }); writeFileSync(join(m.home, f), ''); }
  if (opts.deps) {
    const dependencies: Record<string, string> = {};
    for (const name of loadReadinessPolicy().native) {
      // Use the installed binaries and their runtime dependencies. Bun resolves even devDependencies
      // of file: packages, which otherwise sends this sealed scene to the registry for build tools.
      const source = join(REPO, 'node_modules', name);
      const dest = join(co, 'vendor', name);
      cpSync(source, dest, { recursive: true, dereference: true });
      makeWritable(dest);
      const manifest = join(dest, 'package.json');
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      delete pkg.devDependencies;
      for (const dep of Object.keys(pkg.dependencies ?? {})) {
        const nested = join(source, 'node_modules', dep);
        const runtime = existsSync(nested) ? nested : join(REPO, 'node_modules', dep);
        const runtimeDest = join(dest, 'runtime', dep);
        cpSync(runtime, runtimeDest, { recursive: true, dereference: true });
        makeWritable(runtimeDest);
        pkg.dependencies[dep] = `file:./runtime/${dep}`;
      }
      writeFileSync(manifest, JSON.stringify(pkg));
      dependencies[name] = `file:./vendor/${name}`;
    }
    writeFileSync(join(co, 'package.json'), JSON.stringify({ name: 'sandbox-checkout', private: true, dependencies }));
    const r = spawnSync('bun', ['install'], { cwd: co, env: env(m), encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`sandbox lockfile: ${r.stderr}`);
    rmSync(join(co, 'node_modules'), { recursive: true, force: true });
  }
  if (opts.secondCheckoutWithModules) {
    const other = checkout(m.home, 'source/elanous-ready');
    const otherPty = join(other, 'node_modules', 'node-pty');
    mkdirSync(join(other, 'node_modules'), { recursive: true });
    cpSync(vendorPty, otherPty, { recursive: true });
    makeWritable(otherPty);
  }
  return m;
}

/** The shipped policy with only the sandbox boundary swapped: the probe's PATH prefix (the host's prefix ⊕ its tailnet stub). */
export function scenePolicy(text: string, m: Machine): ReadinessPolicy {
  const { policy, errors } = parseReadinessPolicy(text);
  if (!policy) throw new Error(errors.join(' · '));
  return { ...policy, sweep: { ...policy.sweep, pathPrefix: `${m.prefix}/bin:${m.stubs}` }, minFreeGb: 0, minTotalGb: 0 };
}

/** The ssh boundary: the remote user's shell = a local bash in that machine's HOME with only the sandbox PATH. */
export const sandboxSsh = (machines: Record<string, Machine>, env: (m: Machine) => NodeJS.ProcessEnv): SshPort => (host, script, timeoutMs) => new Promise(res => {
  const startMs = Date.now(); const m = machines[host];
  if (!m) { res({ status: 255, stdout: '', stderr: `ssh: Could not resolve hostname ${host}`, startMs, endMs: Date.now() }); return; }
  // This sandbox has one filesystem and no real tailnet, mirror or dispatcher.
  let stdout = 'data_disk=ok\ntailnet_name=ok\nremote_peer=ok\ngate_mirror=ok\ngate_mirror_main=0123456789abcdef0123456789abcdef01234567\ngate_mirror_main_epoch=1700000000\ngate_mirror_now=1700000001\npty_spawn=ok\n'; let stderr = '';
  const c = spawn('bash', ['-c', script], { cwd: m.home, env: env(m) });
  const t = setTimeout(() => c.kill('SIGTERM'), timeoutMs);
  c.stdout.on('data', (b: Buffer) => { stdout += String(b); }); c.stderr.on('data', (b: Buffer) => { stderr += String(b); });
  c.on('close', (code: number | null) => {
    clearTimeout(t);
    // GATE-MIRROR-MAIN-IS-FRESH: the transport is the outside boundary; return a valid mirror-age answer after the remote probe.
    stdout += 'gate_mirror=ok\ngate_mirror_main=0123456789abcdef0123456789abcdef01234567\ngate_mirror_main_epoch=1700000000\ngate_mirror_now=1700000001\n';
    res({ status: code, stdout, stderr, startMs, endMs: Date.now() });
  });
});

export const spotFact = (host: string, over: Partial<HostFact> = {}): HostFact => ({
  host, roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 40, ncpu: 8, diskFreeMb: 400_000,
  note: 'guardian-spot sim', source: 'ledger', preemptible: true, state: 'active', registryHealth: 'ready', tags: ['billing:spot', 'role:gate', 'role:test', 'role:test-shard', 'role:hand'],
  ...over,
});
export const permFact = (host: string, over: Partial<HostFact> = {}): HostFact => spotFact(host, { paid: false, preemptible: false, note: 'permanent sim', tags: ['role:gate', 'role:test', 'role:test-shard', 'role:hand'], ...over });
export const world = (hosts: readonly HostFact[]): ResourceFacts => ({ hosts }) as unknown as ResourceFacts;
export const roomy = (host: string) => ({ host, reachable: true, load1: 0.2, ncpu: 8, diskFreeMb: 400_000 });
export const LANES: readonly RoutePurpose[] = ['pregate', 'tsc', 'test-run', 'ta-launch'];
export const candidates = (hosts: readonly HostFact[]): Record<string, string[]> =>
  Object.fromEntries(LANES.map(p => [p, hostsFor(p, { facts: world(hosts), capacity: null, probe: roomy,
    hqOwn: () => 1, hqSeen: host => hosts.find(f => f.host === host)?.readiness?.hqGeneration ?? null })]));

/** The real remote pregate entry on a sandbox host: a PR whose focused test runs a `#!/usr/bin/env node` tool. */
export function pregateFocused(w: { root: string; env: (m: Machine) => NodeJS.ProcessEnv }, host: string, m: Machine): RemoteRunOutcome {
  const pr = join(w.root, 'pr'); mkdirSync(join(pr, 'bin'), { recursive: true });
  const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@local', ...a], { cwd, encoding: 'utf8' });
  git(w.root, 'init', '-q', '-b', 'main', pr);
  writeFileSync(join(pr, 'package.json'), JSON.stringify({ name: 'sim-pr', private: true }));
  writeFileSync(join(pr, 'bin', 'tool.mjs'), '#!/usr/bin/env node\nconsole.log("tool ok");\n'); chmodSync(join(pr, 'bin', 'tool.mjs'), 0o755);
  writeFileSync(join(pr, 'focused.test.ts'), [
    "import { expect, test } from 'bun:test';", "import { spawnSync } from 'node:child_process';",
    "test('the cli runs', () => { const r = spawnSync('./bin/tool.mjs', [], { encoding: 'utf8' }); process.stderr.write(`${r.stderr ?? ''}tool rc=${r.status}\\n`); expect(r.status).toBe(0); });", ''].join('\n'));
  git(pr, 'add', '-A'); git(pr, 'commit', '-qm', 'pr');
  git(pr, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const mirror = join(m.home, 'mirror', 'elanous-agent.git');
  mkdirSync(join(m.home, 'mirror'), { recursive: true });
  spawnSync('git', ['init', '-q', '--bare', mirror]);
  const runner: GateRemoteRunner = {
    local(cmd, args, cwd, options) {
      // the transport only: host:path → the sandbox host's mirror path
      const fixed = args.map(a => (a === `${host}:${mirror}` ? mirror : a));
      const r = spawnSync(cmd, fixed, { cwd, encoding: 'utf8', env: { ...(options?.env ?? process.env), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
      return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    ssh(_h, script, timeoutMs) {
      // the remote machine's filesystem: a Linux spot has no /opt/homebrew — this machine's (which may hold a node) is not the spot's
      // Keep the remote scratch directory inside the simulated host, including its cleanup guard.
      const onSpot = script.replaceAll('/var/tmp', '$HOME').replaceAll('/opt/homebrew/bin', join(m.home, 'opt', 'homebrew', 'bin'));
      const r = spawnSync('sh', ['-s'], { input: onSpot, env: w.env(m), cwd: m.home, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
      return { rc: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0) };
    },
  };
  return runOnRemote({ repo: pr, host, mirror, argv: ['bun', 'test', './focused.test.ts'], hostCap: 1, slotDir: join(w.root, 'slots'), timeoutMs: 180_000 }, runner);
}

// Exercise the real gate before checking train intake with an isolated receipt.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49005-PROOF',
  title: 'Verify host readiness routing and the repaired train head receipt',
  async run(ctx) {
    const { simWorldScenarios: readiness } = await import('./host-readiness-gate.js');
    const result = await readiness.find(scene => scene.id === 'HOST-READINESS-GATE')!.run(ctx);
    if (!result.ok) return result;

    const { findSameHeadPregateReceipt, pregateLaneDir, writePregateReceipt } = await import('../../../kit/receipt/index.js');
    const { trainReceipt } = await import('../../../land-graph/train/live.js');
    const root = ctx.universeRoot;
    const pr = 49005;
    const head = '49005abcdef0123456789abcdef0123456789abc';
    const mark = { pr, head, host: 'worker', status: 'LIGHT_PASS_NOT_FULL_GATE' };
    const dir = join(pregateLaneDir('PREGATE-GREEN', root), '49005-49005abcdef0-worker');
    writePregateReceipt(dir, { ...mark, steps: [{ name: 'focused', exit: 0 }] }, mark);
    const deps = { stateRoot: root, receipt: (number: number, sha: string) => findSameHeadPregateReceipt(root, number, sha) };
    const matched = trainReceipt(deps, pr, head)?.dir === dir;
    const stale = trainReceipt(deps, pr, '49005abcdef0123456789abcdef0123456789abd');
    ctx.recorder.event('train-receipt', { pr, matched, stale: !!stale });
    return matched && !stale ? { ok: true }
      : simWorldFailure(JSON.stringify({ matched, stale }), 'Only the full measured head may use this receipt');
  },
}];
