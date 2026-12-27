import { liveGhGovernorPolicy } from '../kit/gh-governor/index.js';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickLand } from '../land-graph/land-graph.js';
import { defaultLandDeps, ghInvocation, landToolPath, landTscFirstHost, ratchetEnv, repoSlugFromUrl, resolveLandPrNow, resolveLandRepo, spawnLand } from './land-graph-cli.js';
import * as landCli from './land-graph-cli.js';
import * as landHosts from './land-graph-hosts.js';
import * as landReplay from './land-graph-replay.js';
import { invalidateOpenPrSnapshot, snapshotPath } from '../kit/gh-governor/open-pr-snapshot.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { runRepairLandingProof } from '../ux-sim/sim-world/land/GOAL-POST-LAND-CORE-45695-PROOF.js';

// The land-graph trigger runs `land graph tick` with cwd = the installed package dir (not a git repo);
// a bare `gh pr list` there fails with «fatal: not a git repository». gh must never depend on the cwd.
const saved = { cwd: process.cwd(), gh: process.env.LAND_GRAPH_GH, repo: process.env.GH_REPO, home: process.env.HOME };
let nonRepo = '';
beforeEach(() => { nonRepo = realpathSync(mkdtempSync(join(tmpdir(), 'lg-nonrepo-'))); });
afterEach(() => {
  process.chdir(saved.cwd);
  resetElanousConfigDir();
  for (const [k, v] of [['LAND_GRAPH_GH', saved.gh], ['GH_REPO', saved.repo], ['HOME', saved.home]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('land graph gh target', () => {
  test('origin URL → owner/name (https · scp · .git)', () => {
    expect(repoSlugFromUrl('https://github.com/acme/widget.git\n')).toBe('acme/widget');
    expect(repoSlugFromUrl('git@github.com:acme/widget.git')).toBe('acme/widget');
    expect(repoSlugFromUrl('https://github.com/acme/widget')).toBe('acme/widget');
    expect(repoSlugFromUrl('/local/path')).toBeNull();
  });

  test('GH_REPO wins; else the repo root origin; else nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-root-'));
    spawnSync('git', ['init', '-q', root]);
    spawnSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:acme/widget.git']);
    expect(resolveLandRepo({ env: { GH_REPO: 'o/n' }, defaultRoot: root })).toEqual({ root, slug: 'o/n' });
    expect(resolveLandRepo({ env: {}, cfgRepo: join(root, 'missing'), defaultRoot: root })).toEqual({ root, slug: 'acme/widget' });
    expect(resolveLandRepo({ env: {}, defaultRoot: join(root, 'missing') })).toEqual({ root: null, slug: null });
    expect(ghInvocation(['pr', 'list'], { root, slug: 'acme/widget' })).toEqual({ args: ['pr', 'list', '--repo', 'acme/widget'], cwd: root });
    expect(ghInvocation(['api', 'repos/acme/widget/pulls/1'], { root, slug: 'acme/widget' })).toEqual({ args: ['api', 'repos/acme/widget/pulls/1'], cwd: root }); // gh api refuses --repo
  });

  test('tick from a non-repo cwd passes --repo to every gh call', async () => {
    const log = join(nonRepo, 'gh.log');
    const fake = join(nonRepo, 'fake-gh.sh');
    // Fake gh: fails exactly like the real one when no --repo is given, else records argv and lists no PRs.
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${log}'\ncase " $* " in *" --repo acme/widget "*) echo '[]';; *) echo 'failed to run git: fatal: not a git repository' >&2; exit 1;; esac\n`);
    chmodSync(fake, 0o755);
    process.env.LAND_GRAPH_GH = fake;
    process.env.GH_REPO = 'acme/widget';
    process.chdir(nonRepo);
    const state = mkdtempSync(join(tmpdir(), 'lg-state-'));
    const r = await tickLand(defaultLandDeps({ stateRoot: state, mode: 'shadow', post: () => {}, record: () => {} }));
    expect(r.error).toBeUndefined();
    expect(r.decisions).toEqual([]);
    // GH-BUDGET-GOVERNOR: the list comes from the shared snapshot's one refresh — every page, no files field.
    expect(readFileSync(log, 'utf8')).toContain(`pr list --state open --limit ${liveGhGovernorPolicy()!.snapshot.listLimit} --json`);
    expect(readFileSync(log, 'utf8')).not.toContain(',files,');
  }, 20_000); // 출처: #46373 pregate light msb1 — one live tickLand (fake gh · snapshot refresh) measured 5.04 s under load; same bound as #43886 below
});

test('same-head label change from gh re-judges a refused PR on the next tick', async () => {
  // Do not let the host's HQ clone override the fake GH snapshot with real PR refs.
  process.env.HOME = nonRepo;
  setElanousConfigDir(nonRepo);
  // Bun may cache os.homedir(), and the temporary directory may be inside the checkout.
  // Use a separate empty git repository so local-ref refresh cannot fetch the host's origin.
  spawnSync('git', ['init', '-q', nonRepo]);
  writeFileSync(join(nonRepo, 'config.json'), JSON.stringify({ land: { graph: { repo: nonRepo } } }));
  const json = join(nonRepo, 'pr.json');
  const fake = join(nonRepo, 'gh.sh');
  const org = join(nonRepo, 'org.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const pr = { number: 40001, headRefOid: 'a'.repeat(40), baseRefName: 'main', isDraft: false, state: 'OPEN', title: 't', author: { login: 'tc' }, files: [{ path: 'src/x.ts' }], body: 'same body', labels: [] as Array<{ name: string }> };
  writeFileSync(fake, `#!/bin/sh\ncase "$*" in *labels*) ;; *) exit 2;; esac\ncase "$2" in list) printf '['; cat '${json}'; printf ']';; view) cat '${json}';; esac\n`);
  chmodSync(fake, 0o755);
  process.env.LAND_GRAPH_GH = fake;
  process.env.GH_REPO = 'acme/widget';
  writeFileSync(json, JSON.stringify(pr));
  // #42888: the live review hold reads pregate security only from a receipt bound to its SUMMARY digest — a missing dir is
  // «receipt-security-repair» (wait), which never reaches the stale-revert guard this test counts. Give it a verified clean receipt.
  const receiptDir = join(nonRepo, 'receipt');
  mkdirSync(receiptDir);
  const receiptBytes = JSON.stringify({ pr: pr.number, head: pr.headRefOid, host: 'test', status: 'GREEN', security: { status: 'PASS', candidates: [] } });
  writeFileSync(join(receiptDir, 'receipt.json'), receiptBytes);
  writeFileSync(join(receiptDir, 'SUMMARY.json'), JSON.stringify({ pr: pr.number, head: pr.headRefOid, host: 'test', status: 'GREEN',
    receipt: join(receiptDir, 'receipt.json'), receiptSha256: createHash('sha256').update(receiptBytes).digest('hex') }));
  let guards = 0;
  const d = defaultLandDeps({ stateRoot: nonRepo, mode: 'live', org: { path: org },
    // Train intake stops at ready. Exercise the single-PR guard with one available slot.
    deskSubmitRetire: false, desk: null, slots: 1, slotsNow: () => 1,
    receipt: () => ({ dir: receiptDir, head: pr.headRefOid, host: 'test', focused: ['x'], rawDir: '/raw' }),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    // Keep the pre-merge reread on the fake snapshot, not host-local refs for a real PR number.
    prNow: async n => resolveLandPrNow(n, { repo: { root: null, slug: 'acme/widget' }, stateRoot: join(nonRepo, 'reread') }),
    judHold: () => null, staleRevert: () => { guards++; return { ok: false, why: 'test refusal' }; },
    // 12-12 #45511 (absence delegation expired 06:20 KST): without a clearing review every PR waits review-required and never
    // reaches the stale-revert guard this test counts — the review admission is a fixture, not the host clock's delegation
    reviewHold: () => ({ admit: true, via: 'clear', why: 'test: clearing review on this head' }),
    post: () => {}, record: () => {},
  });
  await tickLand(d);
  await tickLand(d);
  expect(guards).toBe(1);
  pr.labels = [{ name: 'reviewed' }];
  writeFileSync(json, JSON.stringify(pr));
  invalidateOpenPrSnapshot(nonRepo, { slug: 'acme/widget' }); // the shared snapshot's TTL (60 s) has passed
  invalidateOpenPrSnapshot(join(nonRepo, 'reread'), { slug: 'acme/widget' });
  const result = await tickLand(d);
  expect(guards).toBe(2);
  expect(result.decisions[0]?.why).toContain('re-judge: context changed');
}, 20_000); // 출처: #43886 pregate msb1 — three live tickLand passes (fake gh · receipt verify) measured 4.9–5.04 s at load ~20; the 5 s default flaked at base a7e914 too

describe('land command PATH (11-26: launchd python3 = system 3.9 → land-name-diff-check TypeError → every live land STOP)', () => {
  test('existing package-manager bin dirs go first, no duplicates, the rest keeps its order', () => {
    const exists = (d: string) => d === '/opt/homebrew/bin';
    expect(landToolPath('/usr/bin:/bin:/opt/homebrew/bin', exists)).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    expect(landToolPath(undefined, () => false)).toBe('');
    expect(landToolPath('/usr/bin', () => true)).toBe('/opt/homebrew/bin:/usr/local/bin:/usr/bin');
    expect(landToolPath('/usr/bin::/bin', () => false)).toBe('/usr/bin::/bin'); // no package-manager dir → PATH untouched
    expect(landToolPath(':/usr/bin', exists)).toBe('/opt/homebrew/bin::/usr/bin'); // the empty (cwd) segment survives
  });
});

describe('LAND-TICK-CEILING spawnLand', () => {
  test('exit code and output come back like spawnSync', async () => {
    const r = await spawnLand('sh', ['-c', 'echo hi; echo err >&2; exit 3'], { cwd: tmpdir(), env: process.env, timeoutMs: 10_000 }); // 출처: #41128
    expect([r.status, r.stdout.trim(), r.stderr.trim()]).toEqual([3, 'hi', 'err']);
  });
  test('timeout kills the whole group (a grandchild holding the pipe) and resolves with status null', async () => {
    const t0 = Date.now();
    const r = await spawnLand('sh', ['-c', 'sleep 30 & sleep 30'], { cwd: tmpdir(), env: process.env, timeoutMs: 200 }); // 출처: #41128
    expect(r.status).toBe(null);
    expect(Date.now() - t0).toBeLessThan(10_000); // 출처: #41128 (pipe held by the background sleep must not wait 30 s)
  });
});

// LAND-TSC-ON-LANE (12-01 23:4x 실측: lane opened 8 hosts for 41 slots, yet every land-time tsc went to the first tsc host · load 20/18).
describe('land-time tsc follows the land lane host', () => {
  test('each land takes its lane host first for tsc when the registry routes tsc there', () => {
    const lane = ['lane-a', 'lane-b', 'lane-c'];
    const firsts = [0, 1, 2, 3].map(n => landTscFirstHost(ratchetEnv(lane, n), ['tsc-a', 'lane-c', 'lane-a', 'lane-b']));
    expect(firsts).toEqual(['lane-a', 'lane-b', 'lane-c', 'lane-a']);
  });
  test('no lane, or a lane host not routable for tsc → the registry first tsc host', () => {
    expect(landTscFirstHost({}, ['tsc-a', 'lane-c'])).toBe('tsc-a');
    expect(landTscFirstHost({ LAND_RATCHET_HOST: 'gone-x' }, ['tsc-a', 'lane-c'])).toBe('tsc-a');
    expect(landTscFirstHost({}, [])).toBeUndefined();
  });
});

// RATCHET-UNMEASURED rotation (12-03: a retry on the same head kept re-entering the same host-not-allowed lane host —
// land:ratchet-unmeasured repeated 8x on pr:41512 pr:40767 pr:42167 pr:42165 pr:42168 pr:42149). A retry's ratchetAttempt
// must shift the lane-host index, not just the per-tick landN counter, so the same head does not re-enter the same host.
describe('land-time ratchet host rotates by the retry attempt (RATCHET-UNMEASURED)', () => {
  test('a higher ratchetAttempt at the same landN picks a different lane host', () => {
    const lane = ['lane-a', 'lane-b', 'lane-c'];
    const landN = 0;
    const first = ratchetEnv(lane, landN + 0).LAND_RATCHET_HOST;
    const retry = ratchetEnv(lane, landN + 1).LAND_RATCHET_HOST;
    expect(first).toBe('lane-a');
    expect(retry).not.toBe(first);
    expect(retry).toBe('lane-b');
  });
  test('each unmeasured refusal advances the rotation one more host, never looping back within the lane size', () => {
    const lane = ['lane-a', 'lane-b', 'lane-c'];
    const hosts = [0, 1, 2].map(ratchetAttempt => ratchetEnv(lane, 0 + ratchetAttempt).LAND_RATCHET_HOST);
    expect(hosts).toEqual(['lane-a', 'lane-b', 'lane-c']);
    expect(new Set(hosts).size).toBe(lane.length); // RATCHET-UNMEASURED: 8 same-head retries must not keep hammering lane-a
  });
});

test('repair CLI verifies the replacement and notices the exhausted original once', async () => {
  const { checked, open, noticed, once, closed } = await runRepairLandingProof(nonRepo);
  expect({ checked, open, noticed, once, closed }).toEqual({ checked: true, open: true, noticed: true, once: true, closed: true });
}, 60_000);

test('openSnapshot keeps the dropped snapshot only within the requested age', () => {
  setElanousConfigDir(nonRepo);
  process.env.GH_REPO = 'acme/widget';
  writeFileSync(join(nonRepo, 'config.json'), JSON.stringify({ land: { graph: { repo: nonRepo } } }));
  const stateRoot = join(nonRepo, 'isolated');
  const target = { slug: 'acme/widget', cwd: nonRepo };
  const file = snapshotPath(stateRoot, target);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: Date.now() - 5_000, prs: [{ number: 1 }] }));
  invalidateOpenPrSnapshot(stateRoot, target);
  const deps = defaultLandDeps({ stateRoot });
  expect(deps.openSnapshot!()).toBeNull();
  expect(deps.openSnapshot!(10)?.prs[0]?.number).toBe(1);
  expect(deps.openSnapshot!(1)).toBeNull();
});

test('land CLI exposes the host and replay implementations without wrappers', () => {
  expect(landCli.ratchetEnv).toBe(landHosts.ratchetEnv);
  expect(landCli.retryHost).toBe(landHosts.retryHost);
  expect(landCli.replayDay).toBe(landReplay.replayDay);
  expect(landCli.replayMarkdown).toBe(landReplay.replayMarkdown);
});

test('CLI replay ignores incomplete attempts and retains completed attempts in file order', () => {
  writeFileSync(join(nonRepo, 'coach-land-42.out'), 'starting');
  writeFileSync(join(nonRepo, 'coach-land-42b.out'), '· rc=0 · MERGED');
  writeFileSync(join(nonRepo, 'coach-land-7.out'), '· rc=0 · MERGED');
  writeFileSync(join(nonRepo, 'unrelated.out'), '· rc=0 · MERGED');
  const reads: number[] = [];
  const rows = landCli.replayDay(nonRepo, pr => { reads.push(pr); return []; });
  expect(reads).toEqual([42, 7]);
  expect(rows.map(({ pr, attempt, actual, graph, match }) => ({ pr, attempt, actual, graph, match }))).toEqual([
    { pr: 42, attempt: 'coach-land-42b', actual: 'MERGED', graph: 'land', match: true },
    { pr: 7, attempt: 'coach-land-7', actual: 'MERGED', graph: 'land', match: true },
  ]);
  expect(landCli.replayDay(join(nonRepo, 'missing'), () => { throw new Error('unexpected read'); })).toEqual([]);
});

test('CLI retry host admits only eligible fresh routes and falls back to an eligible pick', () => {
  const nowMs = Date.parse('2026-12-27T00:00:00Z');
  const stateRoot = join(nonRepo, 'state');
  mkdirSync(join(stateRoot, 'res'), { recursive: true });
  const route = (host: string, at: string) => writeFileSync(join(stateRoot, 'res', 'route.json'), JSON.stringify({ host, at }));
  const pick = () => 'lane-c';
  const hosts = ['lane-a', 'lane-b', 'lane-c'];
  route('lane-b', new Date(nowMs).toISOString());
  expect(landCli.retryHost('lane-a', hosts, { stateRoot, nowMs, pick })).toBe('lane-b');
  route('retired', new Date(nowMs).toISOString());
  expect(landCli.retryHost('lane-a', hosts, { stateRoot, nowMs, pick })).toBe('lane-c');
  route('lane-b', new Date(nowMs + 1).toISOString());
  expect(landCli.retryHost('lane-a', hosts, { stateRoot, nowMs, pick })).toBe('lane-c');
  expect(landCli.retryHost('lane-a', [], { stateRoot, nowMs, pick: () => { throw new Error('unexpected pick'); } })).toBe('');
});

test('land CLI split retains a smaller entrypoint than the pre-split baseline', () => {
  // Before the split in #58812, land-graph-cli.ts was 4,314 lines.
  const lines = (name: string) => readFileSync(join(import.meta.dir, name), 'utf8').split('\n').length - 1;
  expect(lines('land-graph-cli.ts')).toBeLessThan(4314);
  expect(lines('land-graph-hosts.ts')).toBeGreaterThan(0);
  expect(lines('land-graph-replay.ts')).toBeGreaterThan(0);
});

test('host selection and replay are independent leaves of the land CLI', () => {
  const scanner = new Bun.Transpiler({ loader: 'ts' });
  const modules = ['./land-graph-cli.js', './land-graph-hosts.js', './land-graph-replay.js'];
  const edges = modules.map(name => {
    const source = readFileSync(join(import.meta.dir, name.replace(/\.js$/, '.ts')), 'utf8');
    return [...new Set(scanner.scanImports(source).map(i => i.path).filter(path => modules.includes(path)))].sort();
  });
  expect(edges).toEqual([modules.slice(1), [], []]);
});

test('landed reads use the supplied state root for the shared open snapshot', async () => {
  setElanousConfigDir(nonRepo);
  process.env.GH_REPO = 'acme/widget';
  writeFileSync(join(nonRepo, 'config.json'), JSON.stringify({ land: { graph: { repo: nonRepo } } }));
  process.env.LAND_GRAPH_GH = join(nonRepo, 'no-network');
  const stateRoot = join(nonRepo, 'isolated');
  const file = snapshotPath(stateRoot, { slug: process.env.GH_REPO });
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: [{ number: 1 }] }));
  const deps = defaultLandDeps({ stateRoot });
  expect(await deps.landedPr!(1)).toBeNull();
  expect(deps.landedReadStats!()).toMatchObject({ localOpen: 1, gh: 0 });
});
