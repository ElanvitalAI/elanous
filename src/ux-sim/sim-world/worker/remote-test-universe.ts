// SIM-WORLD worker · REMOTE-CHILD-TEST-UNIVERSE (대표 12-04 05:43 «시험 우주 원격 연결 가능하게 해 주세요.»). A test parent's
// remote child must run the parent's tree in the test universe on the worker, never the worker's installed eln against its
// prod ledgers. The world is real git + real bash: a bare repo stands for GitHub, a clone for the parent tree, and each «worker
// host» is a HOME directory holding its own ~/fleet-repo clone; the fake ssh runs the REAL launcher script
// (src/worker/remote-universe.ts) with `bash -s` under that HOME through the REAL live port (src/worker/subagent-overflow.ts).
// Seven scenes: same sha · sha missing → fetch · dirty tree → patch + hash · prod write refused · worker offline → re-dispatch ·
// prod parent unchanged · cache LRU.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { runLedgerDir } from '../../../self-implement/run-ledger-paths.js';
import { recordRemoteUniverseEvidence, type RemoteUniverseTransport } from './remote-universe-evidence.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { testProcessSignal } from '../../../instance/test-write-guard.js';
import {
  captureUniverse, parseRemoteUniversePolicy, REMOTE_UNIVERSE_COMMAND, remoteUniverseBootVerdict, remoteUniverseScript, universeTreeKey,
  type RemoteUniversePolicy, type UniverseCapture,
} from '../../../worker/remote-universe.js';
import { createLiveSubagentOverflow, remoteChildHarnessCommand, runRemoteWithRedispatch, type SshRun } from '../../../worker/subagent-overflow.js';
import { loadSubagentScaleOutPolicy, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const GIT_ENV = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
const cleanEnv = (home: string): NodeJS.ProcessEnv => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, LANG: 'C', ...GIT_ENV }) as unknown as NodeJS.ProcessEnv;

const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  JSON.stringify(got) === JSON.stringify(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${JSON.stringify(got)} · want ${JSON.stringify(want)}` };
const first = (...checks: (Outcome | null)[]): Outcome => checks.find((c) => c !== null) ?? { ok: true };

/** The child every scene runs — a command shard that prints which universe and which tree it ran in. */
const PROBE: readonly string[] = ['sh', '-c',
  'printf "%s|%s|%s|%s|%s" "$ELANOUS_REMOTE_UNIVERSE" "$(git rev-parse HEAD)" "$(cat app.txt)" "$(cat new.txt 2>/dev/null || echo -)" "$ELANOUS_UNIVERSE_HEAD_SHA"'];
const probeEnv = (taskId: string, extra: Partial<SubagentEnvelope> = {}): SubagentEnvelope =>
  ({ taskId, description: 'probe', prompt: '', subagentType: 'command', depth: 0, argv: PROBE, ...extra });

export function simPolicy(github: string, over: { maxEntries?: number } = {}): RemoteUniversePolicy {
  const doc = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/policies/remote-universe.yaml'), 'utf8')) as Record<string, unknown>;
  return parseRemoteUniversePolicy({ ...doc, repo_url: `file://${github}`, cache: { ...(doc.cache as object), ...(over.maxEntries ? { max_entries: over.maxEntries } : {}) } });
}

/** One world: GitHub (bare) · the parent's tree (a clone) · worker homes, each with ~/fleet-repo cloned now. */
export function universeWorld(workers: readonly string[] = ['worker-a', 'worker-b']) {
  const dir = mkdtempSync(join(tmpdir(), 'rtu-sim-'));
  const github = join(dir, 'github.git');
  const tree = join(dir, 'parent');
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: cleanEnv(dir), stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  git(dir, 'init', '--quiet', '--bare', '--initial-branch=main', github);
  git(dir, 'clone', '--quiet', github, tree);
  git(tree, 'checkout', '--quiet', '-B', 'main');
  writeFileSync(join(tree, 'app.txt'), 'v1\n');
  git(tree, 'add', 'app.txt');
  git(tree, 'commit', '--quiet', '-m', 'c1');
  git(tree, 'push', '--quiet', 'origin', 'main');
  const homes: Record<string, string> = {};
  for (const w of workers) {
    homes[w] = join(dir, `home-${w}`);
    mkdirSync(homes[w], { recursive: true });
    git(homes[w], 'clone', '--quiet', github, join(homes[w], 'fleet-repo'));
  }
  // macOS lacks the flock CLI. Keep real locks on the launcher’s inherited file descriptors.
  const bin = join(dir, 'bin');
  if (!Bun.which('flock')) {
    mkdirSync(bin);
    writeFileSync(join(bin, 'flock'), `#!/usr/bin/env python3
import fcntl
import sys

flags = sys.argv[1:-1]
mode = fcntl.LOCK_SH if '-s' in flags else fcntl.LOCK_EX
if '-n' in flags:
    mode |= fcntl.LOCK_NB
try:
    fcntl.flock(int(sys.argv[-1]), mode)
except BlockingIOError:
    sys.exit(1)
`, { mode: 0o755 });
  }
  const transport: RemoteUniverseTransport[] = [];
  const offline = new Set<string>();
  const calls: { host: string; command: string; stdin: string | null }[] = [];
  const ssh: SshRun = (host, command, stdin) => {
    calls.push({ host, command, stdin });
    if (offline.has(host) || !homes[host]) {
      transport.push('offline');
      return Promise.resolve({ code: 255, stdout: '', stderr: `ssh: connect to host ${host}: Connection refused` });
    }
    if (command !== REMOTE_UNIVERSE_COMMAND) {
      transport.push('prod-command');
      return Promise.resolve({ code: 0, stdout: '{"reply":"prod body"}', stderr: '' });
    }
    return new Promise((res, rej) => {
      const env = cleanEnv(homes[host]!);
      env.PATH = `${bin}:${env.PATH}`;
      const child = spawn('bash', ['-s'], { cwd: homes[host], env, stdio: ['pipe', 'pipe', 'pipe'] });
      transport.push('launcher');
      let out = '', err = '';
      child.stdout.on('data', (b: Buffer) => { out += b.toString('utf8'); });
      child.stderr.on('data', (b: Buffer) => { err += b.toString('utf8'); });
      child.on('error', rej);
      child.on('close', (code) => res({ code, stdout: out, stderr: err }));
      child.stdin.end(stdin ?? '');
    });
  };
  const capture = (kind: 'test' | 'prod' = 'test'): UniverseCapture => {
    const r = captureUniverse({
      treeRoot: tree, root: kind === 'test' ? join(dir, 'parent', '.elanous-test') : join(dir, 'prod-home', '.elanous'),
      prodRoot: join(dir, 'prod-home', '.elanous'), env: {} as NodeJS.ProcessEnv, host: 'parent-host',
      git: (args) => { const p = spawnSync('git', [...args], { cwd: tree, env: cleanEnv(dir) }); return { code: p.status ?? 128, stdout: p.stdout ?? Buffer.alloc(0) }; },
      buildSha: () => '', policy: simPolicy(github),
    });
    if ('error' in r) throw new Error(r.error);
    return r;
  };
  const logs: Record<string, unknown>[] = [];
  const port = (cap: () => UniverseCapture, policy: RemoteUniversePolicy = simPolicy(github)) => createLiveSubagentOverflow({
    timeoutMs: 60_000, ssh, captureUniverse: async () => cap(), universePolicy: policy,
    probe: async (h) => (offline.has(h) ? null : { ramTotalMb: 65_536, ramFreeMb: 60_000, cpus: 16, load1: 0 }),
    hostNames: async () => workers.filter((w) => !offline.has(w)), log: (_e, d) => { logs.push(d); },
  });
  const cacheKeys = (host: string): string[] => {
    const c = join(homes[host]!, 'fleet-repo', '.universe-cache');
    return existsSync(c) ? readdirSync(c).filter((n) => !n.startsWith('.')).sort() : [];
  };
  const stateRoots = (host: string): string[] => {
    const s = join(homes[host]!, '.elanous-remote-universes');
    return existsSync(s) ? readdirSync(s) : [];
  };
  return { dir, github, tree, homes, git, offline, calls, ssh, capture, port, logs, cacheKeys, stateRoots, transport, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const lastLog = (logs: readonly Record<string, unknown>[]): string[] => (logs.at(-1)?.lines as string[] | undefined) ?? [];

async function sameSha(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld();
  try {
    const c1 = w.git(w.tree, 'rev-parse', 'HEAD');
    const r = await w.port(() => w.capture()).runRemote(probeEnv('s1'), 'worker-a', 'child-harness');
    const lines = lastLog(w.logs);
    const stateRoots = w.stateRoots('worker-a');
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-same-sha', { head: c1, output: r.output, lines, stateRoots, transport: w.transport });
    return first(same('child ran the parent sha in the test universe', r.output, `test|${c1}|v1|-|${c1}`),
      same('commit was already on the worker', lines.filter((l) => l.startsWith('commit-present') || l.startsWith('fetch')), [`commit-present ${c1}`]),
      same('run line', lines.some((l) => l.startsWith(`run kind=test head=${c1} base=${c1} patch=none`)), true),
      same('per-run state root removed', stateRoots, []));
  } finally { w.done(); }
}

async function shaFetch(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld();
  try {
    writeFileSync(join(w.tree, 'app.txt'), 'v2\n');
    w.git(w.tree, 'commit', '--quiet', '-am', 'c2');
    w.git(w.tree, 'push', '--quiet', 'origin', 'main');
    const c2 = w.git(w.tree, 'rev-parse', 'HEAD');
    const port = w.port(() => w.capture());
    const a = await port.runRemote(probeEnv('f1'), 'worker-a', 'child-harness');
    const fetched = lastLog(w.logs).filter((l) => /^(fetch|commit-present|cache-hit) /.test(l));
    const b = await port.runRemote(probeEnv('f2'), 'worker-a', 'child-harness');
    const again = lastLog(w.logs).filter((l) => /^(fetch|commit-present|cache-hit) /.test(l));
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-sha-fetch', {
      head: c2, fetched, again, outputs: [a.output, b.output], transport: w.transport,
    });
    return first(same('sha missing on the worker → fetched, then run', [fetched, a.output], [[`fetch ${c2}`], `test|${c2}|v2|-|${c2}`]),
      same('second run is a cache hit', [again, b.output], [[`cache-hit ${c2}`], `test|${c2}|v2|-|${c2}`]));
  } finally { w.done(); }
}

async function dirtyPatch(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld();
  try {
    const c1 = w.git(w.tree, 'rev-parse', 'HEAD');
    writeFileSync(join(w.tree, 'app.txt'), 'v3\n');
    w.git(w.tree, 'commit', '--quiet', '-am', 'c3 unpushed');
    const c3 = w.git(w.tree, 'rev-parse', 'HEAD');
    writeFileSync(join(w.tree, 'app.txt'), 'v3-dirty\n');
    writeFileSync(join(w.tree, 'new.txt'), 'fresh\n');
    const cap = w.capture();
    const r = await w.port(() => cap).runRemote(probeEnv('d1'), 'worker-b', 'child-harness');
    const lines = lastLog(w.logs);
    // the same patch body under a stamp whose hash was altered — the launcher refuses before applying
    const tampered = { ...cap.stamp, patchHash: 'f'.repeat(64) };
    const bad = await w.ssh('worker-b', REMOTE_UNIVERSE_COMMAND, remoteUniverseScript({ stamp: tampered, patch: cap.patch, argv: PROBE, child: 'command', runTag: 'd2', policy: simPolicy(w.github) }), { timeoutMs: 60_000 });
    const cacheKeys = w.cacheKeys('worker-b');
    const hashMismatch = bad.stderr.includes('patch hash mismatch');
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-dirty-patch', {
      base: cap.stamp.baseSha, head: cap.stamp.headSha, patchHash: cap.stamp.patchHash,
      output: r.output, lines, cacheKeys, badExit: bad.code, hashMismatch, transport: w.transport,
    });
    return first(same('stamp: base = the pushed merge-base · head = the unpushed commit', [cap.stamp.baseSha, cap.stamp.headSha, cap.stamp.patchHash?.length], [c1, c3, 64]),
      same('child sees the dirty tree', r.output, `test|${c1}|v3-dirty|fresh|${c3}`),
      same('patch applied with its hash', lines.includes(`patch-applied ${cap.stamp.patchHash}`), true),
      same('tree keyed by base ⊕ patch', cacheKeys, [universeTreeKey(cap.stamp)]),
      same('altered hash refused (exit 84)', [bad.code, hashMismatch], [84, true]));
  } finally { w.done(); }
}

async function prodWriteRefused(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const dir = mkdtempSync(join(tmpdir(), 'rtu-guard-'));
  try {
    const prod = prodInstanceRoot(dir);
    const ledger = runLedgerDir(prod);
    mkdirSync(ledger, { recursive: true });
    writeFileSync(join(ledger, 'sentinel.jsonl'), 'production fixture\n');
    const snapshot = () => Object.fromEntries(readdirSync(ledger, { recursive: true, withFileTypes: true })
      .map((entry) => [join(entry.parentPath, entry.name).slice(ledger.length + 1),
        entry.isFile() ? readFileSync(join(entry.parentPath, entry.name), 'latin1') : '<non-file>']));
    const ledgerBefore = snapshot();
    const env = { ...cleanEnv(dir), ELANOUS_REMOTE_UNIVERSE: 'test' } as NodeJS.ProcessEnv;
    const signal = testProcessSignal(env, '');
    const write = spawnSync(process.execPath, ['-e', `
      import { appendRunLedgerEntryChecked } from './src/self-implement/run-ledger.ts';
      const outcome = appendRunLedgerEntryChecked('sentinel', () => ({
        append: true, entry: { runId: 'sentinel', kind: 'probe' },
      }), process.argv[1]);
      console.log(JSON.stringify(outcome));
    `, '--', ledger], { cwd: REPO_ROOT, env, timeout: 60_000, encoding: 'utf8' });
    const ledgerRefused = write.status === 0 && write.stdout.trim() ===
      '{"appended":false,"result":null,"refusal":"ledger-write-refused"}';
    const boot = remoteUniverseBootVerdict({ env, root: prod, prodRoot: prod });
    const real = spawnElanousSync(['--version'], { stateDir: prod, cwd: dir, env, timeout: 60_000 });
    const bootRefused = String(real.stderr).includes('remote-universe: refused');
    const ledgerAfter = snapshot();
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-prod-write', {
      signal, ledgerRefused, boot: boot.ok, realExit: real.status, bootRefused, ledgerBefore, ledgerAfter,
    });
    return first(same('a remote test child is a test process', signal, 'ELANOUS_REMOTE_UNIVERSE=test'),
      same('prod ledger write refused', ledgerRefused, true),
      same('prod ledger unchanged', ledgerAfter, ledgerBefore),
      same('boot in the prod root refused', boot.ok, false),
      same('the real entry exits 86 with one line', [real.status, bootRefused], [86, true]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function workerOffline(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld();
  try {
    const c1 = w.git(w.tree, 'rev-parse', 'HEAD');
    w.offline.add('worker-a');
    const port = w.port(() => w.capture());
    const moves: string[] = [];
    const out = await runRemoteWithRedispatch({
      env: probeEnv('o1'), first: { host: 'worker-a', target: 'child-harness' }, policy: loadSubagentScaleOutPolicy(),
      hosts: () => port.hosts(), runRemote: (e, h, t) => port.runRemote(e, h, t), onRedispatch: (from, to) => { moves.push(`${from}→${to}`); },
    });
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-worker-offline', { head: c1, out, moves, transport: w.transport });
    return first(same('re-dispatched once', moves, ['worker-a→worker-b']),
      same('ran on the next host in the test universe', out.kind === 'result' ? [out.ranOn, out.result.output] : out, ['worker-b', `test|${c1}|v1|-|${c1}`]));
  } finally { w.done(); }
}

async function prodParent(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld();
  try {
    const env = probeEnv('p1');
    const r = await w.port(() => w.capture('prod')).runRemote(env, 'worker-a', 'child-harness');
    const call = w.calls.at(-1);
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-prod-parent', {
      command: call?.command, sentScript: call?.stdin !== null, output: r.output,
      logCount: w.logs.length, cacheKeys: w.cacheKeys('worker-a'), transport: w.transport,
    });
    return first(same('prod parent: the installed-eln command, no launcher', [call?.command, call?.stdin], [remoteChildHarnessCommand([], env), null]),
      same('no universe line, no cache', [w.logs.length, w.cacheKeys('worker-a')], [0, []]), same('result', r.output, 'prod body'));
  } finally { w.done(); }
}

async function cacheLru(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = universeWorld(['worker-a']);
  try {
    const policy = simPolicy(w.github, { maxEntries: 2 });
    const keys: string[] = [];
    const outputs: string[] = [];
    const t0 = Math.floor(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000); // in the past: the tree a run just used is always the newest
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        writeFileSync(join(w.tree, 'app.txt'), `v${i + 1}\n`);
        w.git(w.tree, 'commit', '--quiet', '-am', `c${i + 1}`);
        w.git(w.tree, 'push', '--quiet', 'origin', 'main');
      }
      const cap = w.capture();
      const result = await w.port(() => cap, policy).runRemote(probeEnv(`l${i}`), 'worker-a', 'child-harness');
      outputs.push(result.output);
      keys.push(universeTreeKey(cap.stamp));
      // a literal use time per tree (oldest first) — the LRU order does not depend on the wall clock's second
      const ready = join(w.homes['worker-a']!, 'fleet-repo', '.universe-cache', keys[i]!, '.universe-ready');
      if (i < 2) utimesSync(ready, t0 + i * 60, t0 + i * 60);
    }
    const lines = lastLog(w.logs);
    recordRemoteUniverseEvidence(ctx.recorder, 'rtu-cache-lru', {
      keys, left: w.cacheKeys('worker-a'), lines, outputs, transport: w.transport,
    });
    return first(same('oldest tree evicted past max_entries 2', w.cacheKeys('worker-a'), [keys[1]!, keys[2]!].sort()),
      same('eviction line', lines.includes(`evicted ${keys[0]}`), true));
  } finally { w.done(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RTU-SAME-SHA', title: 'test parent → the remote child runs the parent sha in the test universe · per-run state root removed', run: sameSha },
  { id: 'RTU-SHA-FETCH', title: 'sha missing on the worker → fetched from GitHub, then run · the next run is a cache hit', run: shaFetch },
  { id: 'RTU-DIRTY-PATCH', title: 'unpushed commit ⊕ dirty ⊕ untracked → one patch applied, hash checked · an altered hash is refused (84)', run: dirtyPatch },
  { id: 'RTU-PROD-WRITE-REFUSED', title: 'a remote test child writing a prod ledger is refused · booting in the prod root exits 86', run: prodWriteRefused },
  { id: 'RTU-WORKER-OFFLINE', title: 'worker offline (ssh 255) → re-dispatched to the next host, still the test universe', run: workerOffline },
  { id: 'RTU-PROD-PARENT', title: 'prod parent → the installed-eln command exactly as before · no launcher, no cache', run: prodParent },
  { id: 'RTU-CACHE-LRU', title: 'cache LRU: past max_entries the least recently used tree is evicted', run: cacheLru },
];
