import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withCapsuleBase, capsuleBaseSyncPolicy } from '../../../worker/fleet-child-harness-worktree.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
function fixture(root: string) {
  const repo = join(root, 'repo'); mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'base']);
  return { repo, head: git(repo, ['rev-parse', 'HEAD']).trim() };
}

// Isolate the legacy checkout from the host: the default may point to a real fleet repository.
async function warmScene(root: string) {
  const { repo, head } = fixture(root);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'moving main']);
  const mirror = join(root, 'mirror.git'), checkout = join(root, 'fleet');
  git(root, ['clone', '-q', '--bare', repo, mirror]);
  const conductor = loadFleetConductorPolicy();
  execFileSync('bash', ['-c', fleetCheckoutScript({ ...conductor, placement: { ...conductor.placement, remoteRepo: checkout } }, mirror, head, join(root, 'no-legacy-repo'))], { env: process.env });
  check(git(checkout, ['rev-parse', 'HEAD']).trim() === head, 'bootstrap followed moving main');
  check(git(checkout, ['rev-parse', '--git-common-dir']).trim() === mirror, 'bootstrap duplicated warm store');
  // Other work holds the checkout lock: a finished checkout is used at once, one that is still being written is waited for.
  for (const f of ['a.txt', 'z.txt']) writeFileSync(join(repo, f), f);
  git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', 'files']); const full = git(repo, ['rev-parse', 'HEAD']).trim(), filled = join(root, 'filled.git'), used = join(root, 'used');
  git(root, ['clone', '-q', '--bare', repo, filled]);
  const begin = () => spawnSync('bash', ['-c', `${fleetCheckoutScript({ ...conductor, placement: { ...conductor.placement, remoteRepo: used } }, filled, full, join(root, 'no-legacy-repo'))}\npwd`], { encoding: 'utf8', timeout: 4000 }).status;
  // Two pieces of work begin at once on a server without the checkout: one makes it, the other waits and uses it.
  const bin = join(root, 'counted'), made = join(root, 'made.log'), realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim(); mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in "worktree add "*) echo add >> '${made}'; sleep 1;; esac\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const both = await Promise.all([0, 1].map(() => Bun.spawn(['bash', '-c', fleetCheckoutScript({ ...conductor, placement: { ...conductor.placement, remoteRepo: used } }, filled, full, join(root, 'no-legacy-repo'))], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdout: 'ignore', stderr: 'ignore' }).exited));
  check(both.join() === '0,0' && readFileSync(made, 'utf8') === 'add\n', `two starts at once made the checkout ${readFileSync(made, 'utf8').split('add').length - 1} times, ends ${both.join()}`);
  check(begin() === 0, 'the first start made no checkout'); mkdirSync(`${used}.checkout-lock`);
  check(begin() === 0, 'a finished checkout stood in line behind other work');
  rmSync(join(used, 'z.txt')); check(begin() !== 0, 'a checkout that is still being written was used');
  rmSync(`${used}.checkout-lock`, { recursive: true });
  let argvSeen: readonly string[] = [], bodyHead = '';
  const host = { ...realChildHarnessHost, prExists: () => true, start: (argv: readonly string[], cwd: string) => {
    argvSeen = argv; bodyHead = git(cwd, ['rev-parse', 'HEAD']).trim();
    return spawn(process.execPath, ['-e', `console.log(JSON.stringify({stage:'pr-opened',ok:true,prNumber:42,prUrl:'https://github.com/fixture/repo/pull/42'}))`], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } };
  const driver = createChildHarnessFleetDriver(host, { env: { ELANOUS_UNIVERSE_HEAD_SHA: head }, afterDone: null, salvagePushPolicy: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const capsule = await driver.spawn({ goal: 'Pinned capsule', owner: 'sim', params: { repo: checkout } }, policy, () => {});
  await driver.cleanup!(capsule.ref, policy);
  check(bodyHead === head && argvSeen[argvSeen.indexOf('--base') + 1] === head, 'body or nested implementation lost dispatched SHA');
  const patched = createChildHarnessFleetDriver(host, { env: { ELANOUS_UNIVERSE_HEAD_SHA: 'a'.repeat(40), ELANOUS_UNIVERSE_PATCH_HASH: 'b'.repeat(64) }, afterDone: null, salvagePushPolicy: null });
  const inherited = await patched.spawn({ goal: 'Launcher-owned patched universe', owner: 'sim', params: { repo: checkout } }, policy, () => {});
  await patched.cleanup!(inherited.ref, policy);
  check(bodyHead === head, 'patched universe tried to fetch its private HEAD');
  // CUT-BODY-GOES-ON: the next server gets the unfinished work as a park branch and starts on it.
  git(checkout, ['commit', '-q', '--allow-empty', '-m', 'unfinished work']);
  const work = git(checkout, ['rev-parse', 'HEAD']).trim(), park = `park/CELL-GOES-ON/${work.slice(0, 12)}`;
  git(checkout, ['update-ref', `refs/heads/${park}`, work]); git(checkout, ['checkout', '-q', '--detach', head]);
  const next = await driver.spawn({ goal: 'Go on', owner: 'sim', params: { repo: checkout, base: park } }, policy, () => {});
  await driver.cleanup!(next.ref, policy);
  check(bodyHead === work, 'the parked work did not go on');
  const lost = await driver.spawn({ goal: 'Go on', owner: 'sim', params: { repo: checkout, base: 'park/CELL-GOES-ON/' + '0'.repeat(12) } }, policy, () => {}).then(() => '', String);
  check(lost.includes('nothing named park/CELL-GOES-ON/'), 'a missing name is not told: ' + lost);
}

// FLEET-CANARY-HEAD-MISMATCH: HQ sends the install SHA as goal.base while main keeps landing (12-22 08:51, 9 landings).
// The nested harness must start at that SHA. Without a base, or for a body that opens its own PR, the default-branch tip stays.
async function pinnedBaseScene(root: string) {
  const { repo, head } = fixture(root);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'landed after the install']);
  const moved = git(repo, ['rev-parse', 'HEAD']).trim();
  check(moved !== head, 'fixture main did not move');
  let nested: string | undefined, bodyHead = '';
  const host = { ...realChildHarnessHost, prExists: () => true, start: (argv: readonly string[], cwd: string) => {
    nested = argv[argv.indexOf('--base') + 1]; bodyHead = git(cwd, ['rev-parse', 'HEAD']).trim();
    return spawn(process.execPath, ['-e', `console.log(JSON.stringify({stage:'worktree-completed',ok:true}))`], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } };
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const launch = async (runtime: string, base?: string) => {
    const driver = createChildHarnessFleetDriver(host, { env: {}, afterDone: null, salvagePushPolicy: null });
    const capsule = await driver.spawn({ goal: 'Create the probe file.', owner: 'sim', params: { repo, runtime, ...(base ? { base } : {}) } }, policy, () => {});
    await driver.cleanup!(capsule.ref, policy);
    return [nested, bodyHead];
  };
  const seen = [await launch('graph-ship', head), await launch('graph-ship'), await launch('graph', head)];
  const tip = 'elanous:default-branch';
  check(JSON.stringify(seen) === JSON.stringify([[head, head], [tip, moved], [tip, head]]), 'nested base: ' + JSON.stringify(seen));
}

async function timeoutScene(root: string) {
  const { repo } = fixture(root), head = 'a'.repeat(40);
  let attempts = 0, started = false, summary = '';
  const host = { ...realChildHarnessHost, git: (cwd: string, args: readonly string[], timeout?: number) => {
    if (args[0] === 'fetch') {
      check(args.at(-1) === head && args.includes('--no-write-fetch-head') && args.includes('--refmap='), 'fetch moved a ref');
      check(timeout === capsuleBaseSyncPolicy().timeoutMs, 'fetch has no policy timeout');
      attempts++; throw Error('synthetic timeout');
    }
    return git(cwd, args);
  }, start: (() => { started = true; throw Error('must not start'); }) };
  const driver = createChildHarnessFleetDriver(host, { env: { ELANOUS_UNIVERSE_HEAD_SHA: head }, afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  try { await driver.spawn({ goal: 'Synthetic slow transport', owner: 'sim', params: { repo } }, policy, () => {}); }
  catch (e) { summary = String(e); }
  check(attempts === 2 && !started && summary.includes('git worktree base sync failed'), 'timeout did not stop before body');
  const dir = join(root, 'conductor'); mkdirSync(dir);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: { A: {
    id: 'A', version: '0.4.24', kind: 'implement', world: 'worker', priority: 'P1', title: 'A', done: '', route: 'goal', why: '',
    status: 'autopsy', attempts: 2, at: '2026-12-21T00:00:00Z', triedHosts: [], goal: 'Fix A', host: 'sim-old', summary,
  } } }));
  const launched: string[] = [];
  const ports = { hosts: () => ['sim-old', 'sim-new'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'sim' }), launch: (host: string) => { launched.push(host); return { ok: true, detail: 'placed' }; } } as unknown as ConductorPorts;
  const d: ConductorDeps = { now: new Date('2026-12-21T01:00:00Z'), dir, runId: 'sim', ports, policy: loadFleetConductorPolicy() };
  nodeAutopsy(d);
  const row = readLedger(d).goals.A!;
  check(row.attempts === 2 && row.cls === 'worktree' && row.status === 'verified', 'infra burned an attempt or lost worktree class');
  nodePlace(d);
  check(launched.join() === 'sim-new', 'goal not re-placed on another host');
}

async function historyScene(root: string) {
  const { repo } = fixture(root);
  git(repo, ['branch', 'repair']);
  // Depth 50 cannot see the shared parent on either side.
  for (const branch of ['main', 'repair']) {
    git(repo, ['checkout', '-q', branch]);
    for (let i = 0; i < 60; i++) git(repo, ['commit', '-q', '--allow-empty', '-m', `${branch}-${i}`]);
  }
  const main = git(repo, ['rev-parse', 'main']).trim(), repair = git(repo, ['rev-parse', 'repair']).trim();
  const shallow = join(root, 'shallow');
  git(root, ['clone', '-q', '--depth=50', '--branch=main', `file://${repo}`, shallow]);
  git(shallow, ['fetch', '-q', '--depth=50', 'origin', repair]);
  let missing = false;
  try { git(shallow, ['merge-base', main, repair]); } catch { missing = true; }
  check(missing, 'fixture is not shallow enough');
  const worktree = join(root, 'repair-body');
  withCapsuleBase(shallow, main, repair, git, () => git(shallow, ['worktree', 'add', '-q', '--detach', worktree, main]));
  git(worktree, ['merge', '-q', '--no-edit', repair]);
  git(worktree, ['merge-base', '--is-ancestor', main, 'HEAD']);
  git(worktree, ['merge-base', '--is-ancestor', repair, 'HEAD']);
}

async function concurrentScene(root: string) {
  const { repo, head } = fixture(root);
  const helper = resolve(import.meta.dir, '../../../worker/fleet-child-harness-worktree.ts');
  const marker = join(root, 'entered');
  const program = join(root, 'child.ts');
  writeFileSync(program, `import { withCapsuleBase } from ${JSON.stringify(helper)};
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { writeFileSync, existsSync, unlinkSync } from 'node:fs';
const [repo, head, worktree, marker] = process.argv.slice(2);
const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], {encoding:'utf8'});
withCapsuleBase(repo, head, null, git, () => {
  if (existsSync(marker)) throw Error('concurrent writer entered');
  writeFileSync(marker, 'held', {flag:'wx'});
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  git(repo, ['worktree', 'add', '-q', '--detach', worktree, head]);
  unlinkSync(marker);
});`);
  const children = [1, 2].map(i => Bun.spawn([process.execPath, program, repo, head, join(root, `body-${i}`), marker], { stdout: 'pipe', stderr: 'pipe' }));
  const results = await Promise.all(children.map(async child => ({ code: await child.exited, err: await new Response(child.stderr).text() })));
  check(results.every(r => r.code === 0), JSON.stringify(results));
  for (const i of [1, 2]) check(git(join(root, `body-${i}`), ['rev-parse', 'HEAD']).trim() === head, 'body did not start at pinned head');
}

async function bootstrapLockScene(root: string) {
  const failures: string[] = [];
  for (const missing of [false, true]) {
    const dir = join(root, missing ? 'missing' : 'present'); mkdirSync(dir);
    const { repo } = fixture(dir);
    const mirror = join(dir, 'mirror.git'), checkout = join(dir, 'fleet');
    git(dir, ['clone', '-q', '--bare', repo, mirror]);
    if (missing) git(repo, ['commit', '-q', '--allow-empty', '-m', 'new head']);
    const head = git(repo, ['rev-parse', 'HEAD']).trim();
    const marker = join(dir, 'held'), program = join(dir, 'holder.ts');
    const modulePath = resolve(import.meta.dir, '../../../worker/fleet-child-harness-worktree.ts');
    writeFileSync(program, `import { withCapsuleBase } from ${JSON.stringify(modulePath)};
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [repo, head, marker] = process.argv.slice(2);
withCapsuleBase(repo, head, null, (cwd, args) => execFileSync('git', ['-C', cwd, ...args], {encoding:'utf8'}), () => {
  writeFileSync(marker, 'held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
});`);
    const holder = Bun.spawn([process.execPath, program, mirror, missing ? git(mirror, ['rev-parse', 'HEAD']).trim() : head, marker], { stdout: 'pipe', stderr: 'pipe' });
    for (let i = 0; i < 200 && !existsSync(marker); i++) await Bun.sleep(10);
    if (!existsSync(marker)) { failures.push(`C1: expected capsule lock held, observed holder not ready`); await holder.exited; continue; }
    const bin = join(dir, 'bin'), log = join(dir, 'git.log'); mkdirSync(bin);
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
    const policy = loadFleetConductorPolicy();
    const script = fleetCheckoutScript({ ...policy, placement: { ...policy.placement, remoteRepo: checkout } }, mirror, head, join(root, 'no-legacy-repo'));
    const bootstrap = Bun.spawn(['bash', '-c', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdout: 'pipe', stderr: 'pipe' });
    await Bun.sleep(700);
    const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
    const earlyFetch = calls.split('\n').some(line => line.startsWith('fetch '));
    const earlyAdd = calls.split('\n').some(line => line.startsWith('worktree add '));
    if (missing && earlyFetch) failures.push('C1: expected bootstrap fetch to wait for capsule lock, observed fetch while held');
    if (earlyAdd) failures.push(`E1: expected ${missing ? 'missing' : 'present'}-head registration to wait for capsule lock, observed worktree add while held`);
    if (earlyFetch || earlyAdd) failures.push(`U1: expected shipped bootstrap to wait for capsule lock, observed ${earlyFetch ? 'fetch' : 'worktree add'} while held`);
    const holderCode = await holder.exited, bootstrapCode = await bootstrap.exited;
    const stderr = await new Response(bootstrap.stderr).text();
    if (holderCode !== 0 || bootstrapCode !== 0 || !existsSync(join(checkout, '.git')) || git(checkout, ['rev-parse', 'HEAD']).trim() !== head)
      failures.push(`E1: expected ${missing ? 'missing' : 'present'} head bootstrap success at ${head}, observed holder=${holderCode} bootstrap=${bootstrapCode} ${stderr.trim()}`);
  }
  if (failures.length) throw Error(failures.join('\u2028'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['COREFIX-49851', bootstrapLockScene],
  ['GOAL-CAPSULE-WORKTREE-BASE-SYNC-PROOF', warmScene],
  ['CAPSULE-BASE-HQ-PIN-MOVING-MAIN', pinnedBaseScene],
  ['CAPSULE-BASE-SYNC-CONCURRENT', concurrentScene],
  ['CAPSULE-BASE-SYNC-TIMEOUT', timeoutScene],
  ['CAPSULE-BASE-SYNC-SHALLOW-REPAIR', historyScene],
].map(([id, run]) => ({ id: id as string, title: id as string, async run() {
  const root = mkdtempSync(join(tmpdir(), 'capsule-base-scene-'));
  try { await (run as (root: string) => Promise<void>)(root); return { ok: true }; }
  catch (error) { return { ok: false, diff: String(error), reason: String(error) }; }
  finally { rmSync(root, { recursive: true, force: true }); }
} }));
