// GH-BUDGET-GOVERNOR — the one gh door's cooldown · budget · shared open-PR snapshot. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  activeCooldown, classifyGhCall, cooldownPath, detectRateLimit, ghGovernorPolicyPath, governGhRun, GOVERNOR_EXIT, governorActor, governorSeat, graphqlUsedLastHour,
  graphRunActor, observeGhCall, isActorKey, isGovernorRefusal, laneCapNow, laneOf, ledgerPath, noteRateLimit, parseGhGovernorPolicy, type GhGovernorPolicy, type GovernorDeps, type RawGhRun, governGhRunAsync,
} from './index.js';
import { readRateWindowFile, writeRateWindowFile } from './rate-window.js';
import { invalidateOpenPrSnapshot, localGitLatestPath, readOpenPrSnapshot, readOpenPrSnapshotFile, snapshotPath, type SnapshotDeps, type SnapshotRun } from './open-pr-snapshot.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const r = mkdtempSync(join(tmpdir(), 'gh-gov-')); roots.push(r); return r; };
const policy = (): GhGovernorPolicy => parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const T0 = Date.parse('2026-11-28T11:00:00.000Z');
const ok = (stdout: string): RawGhRun => ({ status: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const LIMIT = 'GraphQL: API rate limit already exceeded for user ID 19355785.';

test('a dead cooldown probe is not held when the process lookup is permission-limited', () => {
  const root = tmp();
  mkdirSync(join(root, 'gh-governor'), { recursive: true });
  writeFileSync(join(root, 'gh-governor', 'cooldown-graphql.json'), JSON.stringify({
    until: T0 + 600_000, at: T0, durationSec: 900, reason: 'probe', firstHitBy: 'test', label: 'pr view', hits: 1, probe: 2 ** 30,
  }));
  expect(activeCooldown({ stateRoot: root, now: () => T0 }, 'graphql')).toBeNull();
});

describe('policy (graphs/policies/gh-governor.yaml)', () => {
  test('the shipped YAML parses with the incident numbers', () => {
    const p = policy();
    expect([p.snapshot.ttlSec, p.snapshot.staleMaxSec, p.snapshot.waitForRefresherSec, p.snapshot.listLimit, p.snapshot.filesBatch]).toEqual([60, 900, 20, 3000, 25]);
    expect([p.cooldown.defaultSec, p.cooldown.maxSec, p.cooldown.escalateFactor, p.cooldown.escalateWindowSec]).toEqual([120, 900, 2, 600]);
    expect(p.budget.graphqlPerSeatPerHour).toBe(2000);
    expect(p.budget.graphqlPerActorPerHour).toBe(1000);
    expect(p.budget.graphqlGlobalPerHour).toBe(4000);
    expect([p.localGitLatest.refreshIntervalSec, p.localGitLatest.staleMaxSec, p.localGitLatest.fetchTimeoutSec, p.localGitLatest.prRefPrefix]).toEqual([120, 1200, 180, 'refs/remotes/origin/pr']);
    expect(p.localGitLatest.retryTimeoutSec).toBe(200); // LAND-LOCAL-GIT-REFRESH-TIMEOUT: must exceed fetch_timeout_sec
    expect(p.lanes.map(l => [l.name, l.graphqlPerHour])).toEqual([['land-graph', 1200], ['release-graph', 300], ['op-land-chain', 2000]]);
    expect(laneOf(p, governorActor({ ELANOUS_ACTOR: 'op-land-chain' }, '/h/hq/seats/OP'))?.name).toBe('op-land-chain');
    expect(p.lanes[0]!.actors).toContain('graph:land-graph');
    expect(p.lanes[1]!.actors).toContain('graph:release-loop');
  });
  test('a lane with a malformed actor or a missing number is refused', () => {
    const base = readFileSync(ghGovernorPolicyPath(), 'utf8');
    expect(() => parseGhGovernorPolicy(base.replace('actors: [graph:land-graph,', 'actors: [land graph,'))).toThrow('gh-governor policy: invalid lanes.land-graph.actors');
    expect(() => parseGhGovernorPolicy(base.replace('graphql_per_hour: 1200', 'graphql_per_hour: lots'))).toThrow('gh-governor policy: invalid lanes.land-graph.graphql_per_hour');
    expect(() => parseGhGovernorPolicy(base.replace(/\n  graphql_per_actor_per_hour: \d+[^\n]*/, ''))).toThrow('gh-governor policy: invalid budget.graphql_per_actor_per_hour');
    expect(() => parseGhGovernorPolicy(base.replace(/\n  graphql_global_per_hour: \d+[^\n]*/, ''))).toThrow('gh-governor policy: invalid budget.graphql_global_per_hour');
    expect(() => parseGhGovernorPolicy(base.replace('pr_ref_prefix: refs/remotes/origin/pr', 'pr_ref_prefix: origin/pr/'))).toThrow('gh-governor policy: invalid local_git_latest.pr_ref_prefix');
  });
  test('a missing number is refused, not defaulted', () => {
    expect(() => parseGhGovernorPolicy('open_pr_snapshot: { ttl_sec: 60 }\n')).toThrow('gh-governor policy: invalid open_pr_snapshot.stale_max_sec');
  });
});

describe('classify', () => {
  test('GraphQL vs REST · read vs write · meta', () => {
    expect(classifyGhCall(['api', 'graphql', '--paginate', '-f', 'query=query { viewer { login } }'])).toEqual({ kind: 'graphql', write: false, label: 'api graphql' });
    expect(classifyGhCall(['api', 'graphql', '-f', 'query=mutation { x }'])).toEqual({ kind: 'graphql', write: true, label: 'api graphql' });
    // a body with no method is a POST: the read cache must never answer it
    expect(classifyGhCall(['api', 'repos/o/r/pulls', '--input', '-']).write).toBe(true);
    expect(classifyGhCall(['api', 'repos/o/r/pulls', '--input=body.json']).write).toBe(true);
    expect(classifyGhCall(['api', 'graphql', '--input', '-']).write).toBe(true);
    expect(classifyGhCall(['api', '--method', 'GET', 'repos/o/r/pulls', '--input', '-']).write).toBe(false);
    expect(classifyGhCall(['api', 'graphql', '--method', 'GET', '--input', 'body.json']).write).toBe(false);
    expect(classifyGhCall(['api', '--input', 'rate_limit', 'repos/o/r/pulls'])).toMatchObject({ kind: 'rest', write: true, route: expect.any(String) });
    const plain = classifyGhCall(['api', 'repos/o/r/pulls']);
    for (const flag of ['-R', '--repo']) expect(classifyGhCall(['api', flag, 'owner/repo', 'repos/o/r/pulls'])).toEqual(plain);
    expect(classifyGhCall(['pr', 'view', '40001', '--json', 'number'])).toEqual({ kind: 'graphql', write: false, label: 'pr view' });
    expect(classifyGhCall(['pr', 'ready', '40001'])).toEqual({ kind: 'graphql', write: true, label: 'pr ready' });
    expect(classifyGhCall(['api', 'repos/o/n/compare/a...b'])).toEqual({ kind: 'rest', write: false, label: 'api rest', route: 'compare/a...b' });
    expect(classifyGhCall(['api', '-X', 'POST', 'repos/o/n/issues/12/comments'])).toEqual({ kind: 'rest', write: true, label: 'api rest', route: 'issues/:n/comments' });
    expect(classifyGhCall(['api', 'rate_limit'])).toEqual({ kind: 'meta', write: false, label: 'api rate_limit' });
    expect(classifyGhCall(['auth', 'status'])).toEqual({ kind: 'meta', write: false, label: 'auth' });
  });
});

describe('secondary-limit detection', () => {
  test('the incident text · secondary wording · Retry-After · an ordinary failure', () => {
    expect(detectRateLimit(LIMIT)).toEqual({ secondary: false, text: LIMIT });
    expect(detectRateLimit('HTTP 403: You have exceeded a secondary rate limit. Retry-After: 90')).toEqual({ secondary: true, retryAfterSec: 90, text: 'HTTP 403: You have exceeded a secondary rate limit. Retry-After: 90' });
    expect(detectRateLimit('HTTP 404: Not Found')).toBeNull();
  });
});

const gov = (root: string, seat: string, now: () => number, p = policy()): GovernorDeps => ({ stateRoot: root, now, seat, policy: p });

describe('global cooldown', () => {
  test('a secondary limit answered to one seat cools every seat: no spawn, exit 75, the ledger row says cooldown', () => {
    const root = tmp(); let now = T0; let spawned = 0;
    const exec = () => { spawned++; return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 403: You have exceeded a secondary rate limit.') }; };
    expect(governGhRun(gov(root, 'HAND-A', () => now), ['pr', 'list'], exec).status).toBe(1);
    expect(spawned).toBe(1);
    expect(JSON.parse(readFileSync(cooldownPath(root), 'utf8'))).toMatchObject({ durationSec: 120, firstHitBy: 'HAND-A', label: 'pr list', hits: 1, until: T0 + 120_000 });
    now = T0 + 30_000;
    const other = governGhRun(gov(root, 'JUD', () => now), ['pr', 'ready', '40001'], exec);
    expect([other.status, other.refused, spawned]).toEqual([75, 'cooldown', 1]);
    expect(other.stderr.toString()).toContain('[gh-governor] SKIPPED pr ready · GitHub cooldown until 11:02:00Z (90s left');
    now = T0 + 121_000;
    expect(governGhRun(gov(root, 'JUD', () => now), ['pr', 'view', '1'], () => ok('{}')).status).toBe(0);
    const rows = readFileSync(ledgerPath(root, T0), 'utf8').trim().split('\n').map(l => JSON.parse(l).o);
    expect(rows).toEqual(['rate-limited', 'cooldown', 'ok']);
  });
  test('ambiguous GraphQL wording with an exhausted primary counter holds only GraphQL until reset', () => {
    const root = tmp();
    // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW-full-1129` synthetic quota fixture
    const quota = { at: T0, core: { remaining: 4000, reset: T0 / 1000 + 1800,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW-full-1129` synthetic quota fixture
      limit: 5000 }, graphql: { remaining: 0, reset: T0 / 1000 + 1800,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW-full-1129` synthetic quota fixture
      limit: 5000 } };
    writeRateWindowFile(root, quota);
    const d = { ...gov(root, 'HQ', () => T0), rateWindow: () => readRateWindowFile(root), refreshRateWindow: () => writeRateWindowFile(root, quota) };
    expect(governGhRun(d, ['pr', 'view', '47799'], () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(LIMIT) })).refused).toBe('cooldown');
    // Observe the hit directly: preflight normally prevents reaching an already exhausted quota.
    const fresh = { ...d, rateWindow: () => quota, refreshRateWindow: () => writeRateWindowFile(root, quota) };
    observeGhCall(fresh, classifyGhCall(['pr', 'view', '47799']), { exitCode: 1, output: LIMIT });
    expect(existsSync(cooldownPath(root))).toBe(false);
    expect(readRateWindowFile(root)?.graphql?.remaining).toBe(0);
    expect(governGhRun(d, ['api', 'repos/o/r'], () => ok('{}')).status).toBe(0);
  });
  test('GH-GRAPHQL-REFUSAL-KEEPS-REST: six processes at the end of a GraphQL hold → one asks GitHub', async () => {
    const root = tmp(); const at = Date.now();
    mkdirSync(join(root, 'gh-governor'), { recursive: true });
    writeFileSync(join(root, 'gh-governor', 'cooldown-graphql.json'), JSON.stringify({ until: at - 1, at: at - 15_001, durationSec: 15, reason: LIMIT, firstHitBy: 'x', label: 'pr view', hits: 1 }));
    writeFileSync(join(root, 'ask.ts'), `
      import { appendFileSync, readFileSync } from 'node:fs';
      import { ghGovernorPolicyPath, governGhRun, parseGhGovernorPolicy } from ${JSON.stringify(join(import.meta.dir, 'index.ts'))};
      const d = { stateRoot: ${JSON.stringify(root)}, now: Date.now, seat: 'S' + process.argv[2], policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')) };
      while (Date.now() < ${at + 2_500}) { /* all start together */ }
      governGhRun(d, ['pr', 'view', process.argv[2]!], () => { appendFileSync(${JSON.stringify(join(root, 'asked'))}, 'x'); Bun.sleepSync(1_500); return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; });
    `);
    const ends = await Promise.all([1, 2, 3, 4, 5, 6].map(n => Bun.spawn([process.execPath, join(root, 'ask.ts'), String(n)], { stderr: 'inherit' }).exited));
    expect(ends).toEqual([0, 0, 0, 0, 0, 0]);
    expect(readFileSync(join(root, 'asked'), 'utf8')).toBe('x');
    expect(existsSync(join(root, 'gh-governor', 'cooldown-graphql.json'))).toBe(false);
  }, 20_000);
  test('records the first observer and shows the gap between quota consumption and the ledger', () => {
    const root = tmp();
    const rateWindow = { at: T0, core: null, graphql: { remaining: 4600, reset: T0 / 1000 + 1800, limit: 5000 } }; // source: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW-full-1129`, synthetic quota sample for the secondary-limit incident
    const observer = {
      ...gov(root, 'observer', () => T0),
      rateWindow: () => rateWindow,
    };
    governGhRun(observer, ['pr', 'view', '1'], () => ok('{}'));
    governGhRun(observer, ['pr', 'list'], () => ({
      status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.'),
    }));
    noteRateLimit(gov(root, 'late-observer', () => T0 + 1), { secondary: true, text: 'late hit' }, 'pr ready');
    const saved = JSON.parse(readFileSync(cooldownPath(root), 'utf8'));
    expect(saved).toMatchObject({ firstHitBy: 'observer', label: 'pr list', hits: 2 });
    expect(saved.seat).toBeUndefined();
    expect(saved.reason).toContain('possible raw-gh bypass gap: 398 (ledger sum 2, remaining 4600/5000)');
  });
  test('REVIEW-READS-LOCAL-GIT: a file read is on the counter rate_limit shows · a paginated open-PR list counts each of its pages', () => {
    const root = tmp(); const d = gov(root, 'OP', () => T0);
    mkdirSync(join(root, 'gh-governor'), { recursive: true });
    writeFileSync(join(root, 'gh-governor', 'open-prs-o_r.json'), JSON.stringify({ prs: Object.fromEntries(Array.from({ length: 1033 }, (_, i) => [i, {}])) }));
    const list = 'repos/o/r/pulls?state=open&per_page=100';
    for (const args of [['api', '--paginate', 'repos/o/r/pulls'], ['api', '--paginate', 'repos/{owner}/{repo}/pulls?per_page=50'], ['api', list], ['api', '--paginate', 'repos/o/r/pulls?state=all'],
      ['api', '--paginate', 'repos/x/y/pulls'], ['api', 'repos/o/r/contents/src/a.ts?ref=main'], ['api', 'repos/o/r/pulls/7/files']]) governGhRun(d, args, () => ok('[]'));
    const rows = readFileSync(ledgerPath(root, T0), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { rt: string; n?: number; b?: string });
    expect(rows.map(r => [r.rt, r.n ?? 1, r.b ?? 'core'])).toEqual([['pulls', 11, 'core'], ['pulls', 21, 'core'], ['pulls', 1, 'core'], ['pulls', 1, 'core'],
      ['pulls', 1, 'core'], ['contents/src/a.ts', 1, 'core'], ['pulls/:n/files', 1, 'core2']]);
    governGhRun(d, ['api', '--paginate', list], () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 502') }));
    expect(JSON.parse(readFileSync(ledgerPath(root, T0), 'utf8').trim().split('\n').at(-1)!)).toMatchObject({ o: 'fail', nu: 1 });
    // A failed paginated request may have spent unknown pages: do not claim a precise gap, and state 모름 n건.
    const withRateWindow = { ...d, rateWindow: () => ({ at: T0, core: { limit: 5000, remaining: 4900, reset: T0 / 1000 + 1800 }, graphql: null }) };
    const said = governGhRun(withRateWindow, ['api', list],
      () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
    expect([said.status, JSON.parse(readFileSync(cooldownPath(root), 'utf8')).reason]).toEqual([1, expect.stringContaining('possible raw-gh bypass gap unavailable (모름 2건)')]);
    const skipped = governGhRun(withRateWindow, ['api', list], () => ok('[]'));
    expect(skipped.status).toBe(GOVERNOR_EXIT);
    expect(skipped.stderr.toString('utf8')).toContain('모름 2건');
  });
  test('GH-FILES-PAGES-COUNTED: slurped file pages are recorded exactly and are not unknown', () => {
    const root = tmp(); const d = gov(root, 'OP', () => T0);
    const args = ['api', 'repos/o/r/pulls/7/files?per_page=100', '--paginate', '--slurp'];
    governGhRun(d, args, () => ({
      ...ok(JSON.stringify([[{ filename: 'a.ts' }], [{ filename: 'b.ts' }], [{ filename: 'c.ts' }]])),
      stderr: Buffer.from('warning: scripted transport'),
    }));
    const row = JSON.parse(readFileSync(ledgerPath(root, T0), 'utf8').trim()) as { rt: string; n?: number; nu?: number };
    expect(row).toMatchObject({ rt: 'pulls/:n/files', n: 3 });
    expect(row.nu).toBeUndefined();
  });
  test('a paged file list that breaks off is a failure, also when a patch in it speaks of a rate limit', async () => {
    const args = ['api', 'repos/o/r/pulls/7/files?per_page=100', '--paginate', '--slurp'];
    const page = JSON.stringify([{ filename: 'a.ts', patch: `+ // You have exceeded a secondary rate limit\n${'+ x\n'.repeat(3000)}` }]);
    const broken = { status: 1, stdout: Buffer.from(`[${page},`), stderr: Buffer.from('gh: HTTP 502\n') };
    for (const run of [governGhRun, (d: GovernorDeps, a: string[], exec: () => typeof broken) => governGhRunAsync(d, a, async () => exec())]) {
      const root = tmp(); const d = gov(root, 'OP', () => T0);
      await run(d, args, () => broken);
      expect(JSON.parse(readFileSync(ledgerPath(root, T0), 'utf8').trim())).toMatchObject({ rt: 'pulls/:n/files', o: 'fail' });
      expect(governGhRun(d, args, () => ok('[]')).refused).toBeUndefined();
    }
  });
  test('GH-GOVERNOR-UNKNOWN-PAGES-SAID: counts multiple unknown-page calls (failed or rate-limited) and omits 모름 when none', () => {
    const rootWithNu = tmp();
    const dWithNu = { ...gov(rootWithNu, 'OP', () => T0), rateWindow: () => ({ at: T0, core: { limit: 5000, remaining: 4850, reset: T0 / 1000 + 1800 }, graphql: null }) };
    const paginated = ['api', '--paginate', 'repos/o/r/pulls?state=open&per_page=100'];
    // Local pre-request failure must not count as an unknown-page GitHub call.
    governGhRun(dWithNu, paginated, () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('no git remotes found') }));
    // Two calls that reached GitHub without known page counts: one ordinary failure and one rate-limited paginated call.
    governGhRun(dWithNu, paginated, () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 502') }));
    governGhRun(dWithNu, paginated, () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
    const reasonWithNu = JSON.parse(readFileSync(cooldownPath(rootWithNu), 'utf8')).reason as string;
    expect(reasonWithNu).toContain('possible raw-gh bypass gap unavailable (모름 2건)');
    const skippedWithNu = governGhRun(dWithNu, ['api', 'repos/o/r'], () => ok('{}'));
    expect(skippedWithNu.stderr.toString('utf8')).toContain('모름 2건');

    const rootNoNu = tmp();
    const dNoNu = { ...gov(rootNoNu, 'OP', () => T0), rateWindow: () => ({ at: T0, core: { limit: 5000, remaining: 4900, reset: T0 / 1000 + 1800 }, graphql: null }) };
    governGhRun(dNoNu, ['api', 'repos/o/r/pulls?state=open&per_page=100'], () => ok('[]'));
    governGhRun(dNoNu, ['api', 'repos/o/r/pulls?state=open&per_page=100'], () => ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
    const reasonNoNu = JSON.parse(readFileSync(cooldownPath(rootNoNu), 'utf8')).reason as string;
    expect(reasonNoNu).toContain('possible raw-gh bypass gap: 98 (ledger sum 2, remaining 4900/5000)');
    expect(reasonNoNu).not.toContain('모름');
  });
  test('Retry-After wins · a repeat hit within the window doubles · capped at max', () => {
    const root = tmp(); let now = T0;
    const d = gov(root, 'OP', () => now);
    expect(noteRateLimit(d, { secondary: true, retryAfterSec: 45, text: 'x' }, 'pr list').durationSec).toBe(45);
    now = T0 + 46_000;
    expect(noteRateLimit(d, { secondary: true, text: 'x' }, 'pr list').durationSec).toBe(90);
    now += 91_000;
    expect(noteRateLimit(d, { secondary: true, text: 'x' }, 'pr list').durationSec).toBe(180);
    for (let i = 0; i < 4; i++) { now = activeCooldown(d)!.until + 1_000; noteRateLimit(d, { secondary: true, text: 'x' }, 'pr list'); }
    expect(activeCooldown(d)!.durationSec).toBe(900);
    now = activeCooldown(d)!.until + 601_000; // past the escalate window: back to the default
    expect(noteRateLimit(d, { secondary: true, text: 'x' }, 'pr list').durationSec).toBe(120);
  });
  test('a late limit answer during a cooldown keeps the until (no extension storm)', () => {
    const root = tmp(); let now = T0;
    const d = gov(root, 'OP', () => now);
    noteRateLimit(d, { secondary: true, text: 'x' }, 'pr list');
    now = T0 + 10_000;
    expect(noteRateLimit(d, { secondary: true, text: 'x' }, 'api graphql')).toMatchObject({ until: T0 + 120_000, hits: 2 });
  });
});

describe('per-seat GraphQL budget', () => {
  test('reads over the hourly cap are refused once each with the git alternative · writes and other seats pass', () => {
    const root = tmp(); const now = () => T0;
    const p = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8').replace('graphql_per_seat_per_hour: 2000', 'graphql_per_seat_per_hour: 3'));
    const seat = gov(root, 'HAND-A', now, p);
    for (let i = 0; i < 3; i++) expect(governGhRun(seat, ['pr', 'view', String(i)], () => ok('{}')).status).toBe(0);
    const refused = governGhRun(seat, ['pr', 'view', '9'], () => ok('{}'));
    expect([refused.status, refused.refused]).toEqual([75, 'budget']);
    expect(refused.stderr.toString()).toContain('[gh-governor] REFUSED pr view · seat HAND-A GraphQL budget 3/3 per hour');
    expect(refused.stderr.toString()).toContain('git ls-remote origin refs/pull/<N>/head');
    expect(governGhRun(seat, ['pr', 'ready', '9'], () => ok('')).status).toBe(0);
    expect(governGhRun(seat, ['api', 'repos/o/n/pulls/9'], () => ok('{}')).status).toBe(0); // REST is not the GraphQL budget
    expect(governGhRun(gov(root, 'JUD', now, p), ['pr', 'view', '9'], () => ok('{}')).status).toBe(0);
    expect(graphqlUsedLastHour(seat, 'HAND-A')).toBe(4);
    const daemon = gov(root, 'unattributed', now, p); // metered, never refused
    for (let i = 0; i < 5; i++) expect(governGhRun(daemon, ['pr', 'view', String(i)], () => ok('{}')).status).toBe(0);
    expect(graphqlUsedLastHour(daemon, 'unattributed')).toBe(5);
  });
  test('the seat ceiling still caps all actors of a seat together', () => {
    const root = tmp(); const now = () => T0;
    const p = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8').replace('graphql_per_seat_per_hour: 2000', 'graphql_per_seat_per_hour: 5').replace('graphql_per_actor_per_hour: 1000', 'graphql_per_actor_per_hour: 3'));
    const a = { ...gov(root, 'OP', now, p), actor: 'pane:w1:p1' };
    const b = { ...gov(root, 'OP', now, p), actor: 'pane:w1:p2' };
    const statuses = [a, a, a, a, b, b, b].map((d, i) => governGhRun(d, ['pr', 'view', String(i)], () => ok('{}')).status);
    expect(statuses).toEqual([0, 0, 0, 75, 0, 0, 75]);
    const last = governGhRun(b, ['pr', 'view', '9'], () => ok('{}'));
    expect(last.stderr.toString()).toContain('[gh-governor] REFUSED pr view · seat OP GraphQL budget 5/5 per hour');
  });
});

describe('per-actor GraphQL budget (GH-BUDGET-PER-ACTOR)', () => {
  const small = () => parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')
    .replace('graphql_per_seat_per_hour: 2000', 'graphql_per_seat_per_hour: 6').replace('graphql_per_actor_per_hour: 1000', 'graphql_per_actor_per_hour: 4')
    .replace('graphql_per_hour: 1200', 'graphql_per_hour: 3')
    // the lane's literal wall (GUARDIAN-SLOT-STALE-GH-BUDGET borrowing is its own test below)
    .replace('lane_borrow_keep_per_hour: 1000', ''));
  test('GUARDIAN-SLOT-STALE-GH-BUDGET: a lane over its literal number borrows the measured global headroom above the keep — and stops when the global fills', () => {
    const root = tmp(); const now = () => T0;
    const p = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8').replace('graphql_per_hour: 1200', 'graphql_per_hour: 3')
      .replace('graphql_global_per_hour: 4000', 'graphql_global_per_hour: 10').replace('lane_borrow_keep_per_hour: 1000', 'lane_borrow_keep_per_hour: 4'));
    expect(laneCapNow(p, { graphqlPerHour: 3 }, { global: 0 })).toEqual({ cap: 9, borrowed: 6 }); // 출처: #47920 장면 리터럴(global 10 · keep 4 · lane 3)
    expect(laneCapNow(p, { graphqlPerHour: 3 }, { global: 8 })).toEqual({ cap: 3, borrowed: 0 }); // 출처: #47920 장면 리터럴(global 10 · keep 4 · lane 3)
    const land = { ...gov(root, 'OP', now, p), actor: 'graph:land-graph/run-7' };
    // global 10 · keep 4: the lane passes its literal 3 and stops where the borrow meets the used calls (3 + (10 − n − 4) > n → n < 4.5)
    const st = [0, 1, 2, 3, 4, 5].map(i => governGhRun(land, ['pr', 'view', String(i)], () => ok('{}')).status);
    expect(st).toEqual([0, 0, 0, 0, 0, 75]);
    expect(governGhRun(land, ['pr', 'view', '9'], () => ok('{}')).stderr.toString()).toContain('GraphQL budget 5/4 (3 + borrowed 1)');
  });
  test('one actor over its cap is refused; another actor of the same seat and the land-graph lane still pass', () => {
    const root = tmp(); const now = () => T0; const p = small();
    const pump = { ...gov(root, 'OP', now, p), actor: 'seat:OP' };
    const elnOp = { ...gov(root, 'OP', now, p), actor: 'pane:wK:p1' };
    const land = { ...gov(root, 'OP', now, p), actor: 'graph:land-graph/run-7' };
    for (let i = 0; i < 4; i++) expect(governGhRun(pump, ['pr', 'view', String(i)], () => ok('{}')).status).toBe(0);
    // GH-QUOTA-BURN-1204: `pr diff` is REST (not GraphQL) — the GraphQL pump uses `pr checks`.
    const refused = governGhRun(pump, ['pr', 'checks', '9'], () => ok('{}'));
    expect([refused.status, refused.refused]).toEqual([75, 'budget']);
    expect(refused.stderr.toString()).toContain('[gh-governor] REFUSED pr checks · actor seat:OP GraphQL budget 4/4 (seat OP 4/6) per hour');
    expect(governGhRun(elnOp, ['pr', 'view', '9'], () => ok('{}')).status).toBe(0);
    // the lane is billed apart: its 3 pass even though the seat has spent 5 of 6
    expect([0, 1, 2].map(i => governGhRun(land, ['pr', 'view', String(i)], () => ok('{}')).status)).toEqual([0, 0, 0]);
    const laneOver = governGhRun(land, ['pr', 'view', '3'], () => ok('{}'));
    expect(laneOver.stderr.toString()).toContain('[gh-governor] REFUSED pr view · lane land-graph (graph:land-graph/run-7) GraphQL budget 3/3 per hour');
    expect(graphqlUsedLastHour(pump, 'OP')).toBe(5);
    const rows = readFileSync(ledgerPath(root, T0), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { s: string; a: string; ln?: string; o: string });
    expect(rows.filter(r => r.o === 'budget').map(r => [r.s, r.a, r.ln ?? null])).toEqual([['OP', 'seat:OP', null], ['OP', 'graph:land-graph/run-7', 'land-graph']]);
    expect(rows.filter(r => r.ln === 'land-graph' && r.o === 'ok')).toHaveLength(3);
  });
  test('an unattributed daemon stays metered only; an unattributed lane actor has its lane number', () => {
    const root = tmp(); const now = () => T0; const p = small();
    const daemon = gov(root, 'unattributed', now, p);
    for (let i = 0; i < 8; i++) expect(governGhRun(daemon, ['pr', 'view', String(i)], () => ok('{}')).status).toBe(0);
    const release = { ...gov(root, 'unattributed', now, p), actor: 'graph:release-loop/r1' };
    expect(laneOf(p, release.actor)?.name).toBe('release-graph');
    expect(governGhRun(release, ['pr', 'view', '1'], () => ok('{}')).status).toBe(0);
  });
  test('rows written before actors (no `a`) bill the seat actor', () => {
    const root = tmp(); const now = () => T0; const p = small();
    mkdirSync(join(ledgerPath(root, T0), '..'), { recursive: true });
    writeFileSync(ledgerPath(root, T0), Array.from({ length: 4 }, (_, i) => JSON.stringify({ t: T0 - 1000 - i, s: 'OP', k: 'graphql', w: 0, l: 'pr view', o: 'ok' })).join('\n') + '\n');
    expect(governGhRun({ ...gov(root, 'OP', now, p), actor: 'seat:OP' }, ['pr', 'view', '1'], () => ok('{}')).refused).toBe('budget');
    expect(governGhRun({ ...gov(root, 'OP', now, p), actor: 'pane:p9' }, ['pr', 'view', '1'], () => ok('{}')).status).toBe(0);
  });
  test('the actor of a process: ELANOUS_ACTOR → non-seat identity link → els pane → seat', () => {
    expect(governorActor({ ELANOUS_ACTOR: graphRunActor('land-graph', 'run-1'), ELANOUS_TRACK: 'OP' }, '/x')).toBe('graph:land-graph/run-1');
    expect(governorActor({ ELANOUS_ACTOR: 'pregate-pump' }, '/h/hq/seats/OP')).toBe('actor:pregate-pump');
    expect(governorActor({ ELANOUS_ACTOR: 'bad actor', ELANOUS_TASK_CARD_ID: 'GH-1' }, '/h/hq/seats/OP')).toBe('ta-card:GH-1');
    expect(governorActor({ ELANOUS_LOOP_NAME: 'land-steward', ELANOUS_ELS_PANE: 'w1:p2' }, '/h/hq/seats/OP')).toBe('loop-agent:land-steward');
    expect(governorActor({ ELANOUS_ELS_PANE: 'w1:p2' }, '/h/hq/seats/OP')).toBe('pane:w1:p2');
    expect(governorActor({}, '/h/hq/seats/OP/.claude/wt/a')).toBe('seat:OP');
    expect(governorActor({}, '/tmp')).toBe('unattributed');
    expect([isActorKey('graph:land-graph/r1'), isActorKey('Graph:x'), isActorKey('pane:'), isActorKey('nokind')]).toEqual([true, false, false, false]);
  });
  test('a lane matches its graph and the runs of it, never a longer graph id', () => {
    const p = policy();
    expect(laneOf(p, 'graph:land-graph')?.name).toBe('land-graph');
    expect(laneOf(p, 'graph:land-graph/2026-11-29-abc')?.name).toBe('land-graph');
    expect(laneOf(p, 'graph:land-graph-shadow/x')).toBeNull();
    expect(laneOf(p, 'seat:OP')).toBeNull();
  });
  test('the budget key is the seat of the process', () => {
    expect(governorSeat({ ELANOUS_TRACK: 'op' }, '/x')).toBe('OP');
    expect(governorSeat({}, '/h/hq/seats/HAND-B/.claude/wt/a')).toBe('HAND-B');
    expect(governorSeat({}, '/tmp')).toBe('unattributed');
  });
});

// ── Shared snapshot ─────────────────────────────────────────────────────────────────────────────────────────────────

const listRow = (n: number, head: string) => ({ number: n, headRefOid: head, headRefName: `b${n}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `t${n}`, author: { login: 'tc' }, body: `칸: C${n}`, labels: [] });
function fakeGitHub(rows: () => Array<{ number: number; headRefOid: string }>, filesOf: (n: number) => string[], big: readonly number[] = []) {
  const calls: string[] = [];
  let fail: string | null = null;
  const run = (args: string[]): SnapshotRun => {
    calls.push(args[0] === 'api' ? (args[1]?.startsWith('repos/') ? 'api paginate' : 'api graphql') : `${args[0]} ${args[1]}`);
    if (fail) return { ok: false, exitCode: 1, stdout: '', stderr: fail };
    if (args[0] === 'pr') return { ok: true, exitCode: 0, stdout: JSON.stringify(rows().map(r => listRow(r.number, r.headRefOid))), stderr: '' };
    if (args[0] === 'api' && args[1]?.startsWith('repos/')) return { ok: true, exitCode: 0, stdout: JSON.stringify([filesOf(Number((args[1].match(/pulls\/(\d+)/) ?? [])[1] ?? 0)).map(filename => ({ filename }))]), stderr: '' };
    const q = args.find(a => a.startsWith('query='))!;
    const repo: Record<string, unknown> = {};
    for (const m of q.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) {
      const n = Number(m[2]);
      repo[`p${n}`] = { headRefOid: rows().find(r => r.number === n)!.headRefOid, files: { nodes: filesOf(n).map(path => ({ path })), pageInfo: { hasNextPage: big.includes(n) } } };
    }
    return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: repo } }), stderr: '' };
  };
  return { calls, run, setFail: (f: string | null) => { fail = f; } };
}
const snapDeps = (root: string, now: () => number, run: SnapshotDeps['run'], extra: Partial<SnapshotDeps> = {}): SnapshotDeps =>
  ({ stateRoot: root, now, policy: policy(), run, sleep: () => {}, ...extra });
const T = { slug: 'acme/widget' };

describe('open-PR snapshot', () => {
  test('five readers within the TTL → one list read · files only for unseen heads · rows keep files = [{ path }]', () => {
    const root = tmp(); let now = T0;
    const prs = [{ number: 1, headRefOid: 'a'.repeat(40) }, { number: 2, headRefOid: 'b'.repeat(40) }];
    const gh = fakeGitHub(() => prs, n => [`src/f${n}.ts`]);
    const reads = [0, 1, 2, 3, 4].map(() => readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run)));
    expect(reads.map(r => r.source)).toEqual(['fresh', 'cache', 'cache', 'cache', 'cache']);
    expect(gh.calls).toEqual(['pr list', 'api graphql']);
    expect(reads[4]!.prs.map(p => [p.number, p.body, p.files])).toEqual([[1, '칸: C1', [{ path: 'src/f1.ts' }]], [2, '칸: C2', [{ path: 'src/f2.ts' }]]]);
    // TTL passed, same heads: the list only (files cache by number@head).
    now = T0 + 61_000;
    expect(readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run)).source).toBe('fresh');
    expect(gh.calls).toEqual(['pr list', 'api graphql', 'pr list']);
    // A new head on #2: one files read for it.
    prs[1] = { number: 2, headRefOid: 'c'.repeat(40) };
    now = T0 + 122_000;
    readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    expect(gh.calls).toEqual(['pr list', 'api graphql', 'pr list', 'pr list', 'api graphql']);
  });
  // OPEN-PR-SNAPSHOT-LOCAL-FILES-DIFF — a > 100-file head is answered by the synced local ref (git diff, API 0);
  // only when that is unavailable does the old REST paginate path run.
  test('>100-file PR: local git diff answers with zero gh api calls; without a fresh sync it falls back to REST paginate', () => {
    const root = tmp(); const now = T0;
    const prs = [{ number: 1, headRefOid: 'a'.repeat(40) }, { number: 2, headRefOid: 'b'.repeat(40) }];
    const gh = fakeGitHub(() => prs, n => [`src/big-${n}.ts`], [2]); // #2 has more pages (hasNextPage: true)
    const gitCalls: Array<{ repo: string; args: readonly string[] }> = [];
    const fakeGit = (repo: string, args: readonly string[]): { status: number | null; stdout: string; stderr: string } => {
      gitCalls.push({ repo, args });
      return args[0] === 'diff'
        ? { status: 0, stdout: `src/z.ts\nsrc/a.ts\nsrc/z.ts\n`, stderr: '' }
        : { status: 1, stdout: '', stderr: 'unexpected' };
    };
    mkdirSync(join(root, 'gh-governor'), { recursive: true });
    writeFileSync(localGitLatestPath(root, T), JSON.stringify({ v: 1, slug: T.slug, repo: '/tmp/any-repo', mainRef: 'refs/remotes/origin/main', mainSha: 'e'.repeat(40),
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt: now, lastTryAt: now, lastError: null, refreshes: 1, failures: 0 }));
    const r = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run, { git: fakeGit }));
    expect(gh.calls).toEqual(['pr list']); // neither GraphQL files nor REST pagination ran
    // Where main is, once for the whole refresh (SAME-MERGE-BASE-SAME-FILES), then one comparison for each new head.
    expect(gitCalls).toEqual([['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'], ...['a', 'b'].map(c => ['diff', '--name-only', '--no-renames', `refs/remotes/origin/main...${c.repeat(40)}`])]
      .map(args => ({ repo: '/tmp/any-repo', args })));
    expect(r.prs.find(p => p.number === 2)!.files).toEqual([{ path: 'src/a.ts' }, { path: 'src/z.ts' }]); // sorted · deduped
    expect(r.skipped).toBeUndefined(); // contract: the field is present only when non-empty
    // Fallback: no local repo → the old path pages REST for that one PR only.
    const gh2 = fakeGitHub(() => prs, n => [`src/big-${n}.ts`], [2]);
    const r2 = readOpenPrSnapshot(T, snapDeps(tmp(), () => now, gh2.run));
    expect(gh2.calls).toEqual(['pr list', 'api graphql', 'api paginate']);
    expect(r2.prs.find(p => p.number === 2)!.files).toEqual([{ path: 'src/big-2.ts' }]);
    expect(r2.prs.find(p => p.number === 1)!.files).toEqual([{ path: 'src/big-1.ts' }]);
    expect(r2.skipped).toBeUndefined();
  });
  test('>100-file PR: an answer of REST that cannot be read whole is «not known», never fewer names', () => {
    const prs = [{ number: 2, headRefOid: 'b'.repeat(40) }], names = Array.from({ length: 150 }, (_, i) => ({ filename: `src/f${i}.ts` }));
    const read = (stdout: string) => {
      const gh = fakeGitHub(() => prs, () => ['src/f0.ts'], [2]);
      return readOpenPrSnapshot(T, snapDeps(tmp(), () => T0, args => {
        if (args[0] === 'api' && args[1]?.startsWith('repos/')) return { ok: true, exitCode: 0, stdout, stderr: '' };
        const r = gh.run(args);
        return args[0] === 'api' ? { ...r, stdout: String(r.stdout).replace('"files":', '"changedFiles":150,"files":') } : r;
      }));
    };
    const whole = JSON.stringify([names.slice(0, 100), names.slice(100)]);
    expect(read(whole).prs[0]!.files).toEqual(names.map(f => ({ path: f.filename })));
    const bad = { cut: whole.slice(0, -40), flat: JSON.stringify(names), lines: names.map(f => f.filename).join('\n'), empty: '[]', onePage: JSON.stringify([names.slice(0, 100)]),
      oddPage: JSON.stringify([names, { message: 'Server Error' }]), noName: JSON.stringify([[...names, { sha: 'x' }]]) };
    for (const [what, stdout] of Object.entries(bad)) {
      const r = read(stdout);
      expect([what, r.prs.length, r.skipped?.map(s => s.why)]).toEqual([what, 0, ['files-unreadable']]);
    }
  });
  test('a reader that lost the lock waits for the refresher\'s file — never a second GitHub read', () => {
    const root = tmp(); const now = T0;
    const gh = fakeGitHub(() => [{ number: 7, headRefOid: 'd'.repeat(40) }], () => ['a.md']);
    mkdirSync(join(root, 'gh-governor'), { recursive: true });
    writeFileSync(`${snapshotPath(root, T)}.lock`, `424242 ${now}`); // a live refresher in another process
    let waits = 0;
    const r = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run, {
      alive: () => true,
      sleep: () => { if (++waits === 3) writeFileSync(snapshotPath(root, T), JSON.stringify({ v: 1, slug: T.slug, fetchedAt: now, prs: [{ number: 7, headRefOid: 'd'.repeat(40), files: [{ path: 'a.md' }] }] })); },
    }));
    expect([r.source, r.prs.length, waits, gh.calls.length]).toEqual(['cache', 1, 3, 0]);
  });
  test('cooldown: the last snapshot is served (≤ stale max) · none → GhGovernorRefusal · no GitHub read', () => {
    const root = tmp(); let now = T0;
    const gh = fakeGitHub(() => [{ number: 1, headRefOid: 'a'.repeat(40) }], () => ['x.ts']);
    readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    now = T0 + 120_000;
    noteRateLimit(gov(root, 'OP', () => now), { secondary: true, text: LIMIT }, 'pr list');
    expect(readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run)).source).toBe('stale');
    invalidateOpenPrSnapshot(root, T);
    let err: unknown = null;
    try { readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run)); } catch (e) { err = e; }
    expect(isGovernorRefusal(err)).toBe(true);
    expect(gh.calls).toEqual(['pr list', 'api graphql']);
  });
  test('a head that moves between the list and the files read: the snapshot is complete, with the new head and its files', () => {
    const root = tmp(); let now = T0;
    const prs = [{ number: 1, headRefOid: 'a'.repeat(40) }, { number: 2, headRefOid: 'b'.repeat(40) }, { number: 3, headRefOid: 'c'.repeat(40) }];
    const gh = fakeGitHub(() => prs, n => [`src/f${n}.ts`]);
    // #2 is pushed while the list answer is in flight: the files read sees its new head.
    const moving: SnapshotDeps['run'] = (args) => { const r = gh.run(args); if (args[0] === 'pr') prs[1] = { number: 2, headRefOid: 'd'.repeat(40) }; return r; };
    const r1 = readOpenPrSnapshot(T, snapDeps(root, () => now, moving));
    expect([r1.source, r1.prs.map(p => [p.number, p.headRefOid.slice(0, 1), p.files]), r1.skipped]).toEqual(['fresh',
      [[1, 'a', [{ path: 'src/f1.ts' }]], [2, 'd', [{ path: 'src/f2.ts' }]], [3, 'c', [{ path: 'src/f3.ts' }]]], undefined]);
    now = T0 + 61_000;
    const r2 = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    expect([r2.source, r2.prs.map(p => [p.number, p.headRefOid.slice(0, 1)]), r2.skipped]).toEqual(['fresh', [[1, 'a'], [2, 'd'], [3, 'c']], undefined]);
    expect(gh.calls).toEqual(['pr list', 'api graphql', 'pr list']); // nothing left to read again
  });
  test('partial GraphQL errors isolate only the errored alias, even on nonzero exit', () => {
    const root = tmp(); let now = T0;
    const prs = [1, 2, 3].map(n => ({ number: n, headRefOid: String(n).repeat(40) }));
    const gh = fakeGitHub(() => prs, n => [`src/f${n}.ts`]);
    const partial: SnapshotDeps['run'] = args => {
      const r = gh.run(args); if (args[0] !== 'api') return r;
      const body = JSON.parse(String(r.stdout));
      body.errors = [{ message: 'files unavailable', path: ['repository', 'p2', 'files'] }];
      return { ...r, ok: false, exitCode: 1, stdout: JSON.stringify(body), stderr: 'GraphQL: files unavailable' };
    };
    const first = readOpenPrSnapshot(T, snapDeps(root, () => now, partial));
    expect(first.prs.map(p => p.number)).toEqual([1, 3]);
    expect(first.skipped).toEqual([{ number: 2, head: '2'.repeat(40), why: 'files-unreadable' }]);
    now += 61_000;
    expect(readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run)).prs.map(p => p.number)).toEqual([1, 2, 3]);
  });
  test('OPEN-PR-LIST-READS-TO-THE-END: 1,001 open PRs are all in the copy; a list as long as the limit is not trusted and the last copy stays', () => {
    const root = tmp(); let now = T0;
    const prs = Array.from({ length: 1_001 }, (_, i) => ({ number: i + 1, headRefOid: String(i + 1).padStart(40, '0') })).reverse(); // gh lists the newest first
    const gh = fakeGitHub(() => prs, n => [`src/f${n}.ts`]);
    // gh as it is: it cuts the list at --limit and says nothing
    const cut: SnapshotDeps['run'] = args => { const r = gh.run(args); return args[0] === 'pr' ? { ...r, stdout: JSON.stringify((JSON.parse(String(r.stdout)) as unknown[]).slice(0, Number(args[args.indexOf('--limit') + 1]))) } : r; };
    const deps = snapDeps(root, () => now, cut);
    const whole = readOpenPrSnapshot(T, deps);
    expect([whole.prs.length, whole.prs.some(p => p.number === 1)]).toEqual([prs.length, true]);
    now += 61_000;
    const short = { ...deps, policy: { ...deps.policy, snapshot: { ...deps.policy.snapshot, listLimit: prs.length } } };
    expect(readOpenPrSnapshot(T, short)).toMatchObject({ source: 'stale', fetchedAt: T0 });
    expect(readOpenPrSnapshotFile(root, T)?.fetchedAt).toBe(T0);
  });

  test('invalid listed OID is explicitly excluded, preserving valid PRs', () => {
    const root = tmp();
    const gh = fakeGitHub(() => [{ number: 1, headRefOid: 'a'.repeat(40) }, { number: 2, headRefOid: 'not-an-oid' }], n => [`src/f${n}.ts`]);
    const result = readOpenPrSnapshot(T, snapDeps(root, () => T0, gh.run));
    expect(result.prs.map(p => p.number)).toEqual([1]);
    expect(result.skipped).toEqual([{ number: 2, head: 'not-an-oid', why: 'invalid-head' }]);
  });
  test('a failed files request (GitHub error) keeps the old snapshot (no PR with an unknown file set)', () => {
    const root = tmp(); let now = T0;
    const prs = [{ number: 1, headRefOid: 'a'.repeat(40) }];
    const gh = fakeGitHub(() => prs, () => ['x.ts']);
    readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    prs.push({ number: 2, headRefOid: 'b'.repeat(40) });
    now = T0 + 61_000;
    const failing: SnapshotDeps['run'] = (args) => (args[0] === 'api' ? { ok: false, exitCode: 1, stdout: '', stderr: 'HTTP 502' } : gh.run(args));
    const r = readOpenPrSnapshot(T, snapDeps(root, () => now, failing));
    expect([r.source, r.prs.map(p => p.number)]).toEqual(['stale', [1]]);
    expect(existsSync(`${snapshotPath(root, T)}.lock`)).toBe(false);
  });
  test('invalidateOpenPrSnapshot with leftPr removes only that PR and keeps the rest cached', () => {
    const root = tmp(); let now = T0;
    const prs = [{ number: 1, headRefOid: 'a'.repeat(40) }, { number: 2, headRefOid: 'b'.repeat(40) }, { number: 3, headRefOid: 'c'.repeat(40) }];
    const gh = fakeGitHub(() => prs, n => [`src/f${n}.ts`]);
    const first = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    expect(first.prs.map(p => p.number)).toEqual([1, 2, 3]);
    expect(gh.calls).toEqual(['pr list', 'api graphql']);

    now = T0 + 1_000;
    invalidateOpenPrSnapshot(root, T, { leftPr: 2 });
    const afterLeave = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    expect(afterLeave.source).toBe('cache');
    expect(afterLeave.prs.map(p => p.number)).toEqual([1, 3]);
    expect(afterLeave.fetchedAt).toBe(T0);
    expect(gh.calls).toEqual(['pr list', 'api graphql']); // no new GitHub calls

    // Full invalidation (without leftPr) drops the snapshot so the next read refreshes from GitHub.
    now = T0 + 2_000;
    invalidateOpenPrSnapshot(root, T);
    const afterFull = readOpenPrSnapshot(T, snapDeps(root, () => now, gh.run));
    expect(afterFull.source).toBe('fresh');
    expect(gh.calls).toEqual(['pr list', 'api graphql', 'pr list']);
  });
});

describe('global GraphQL sum cap (LATEST-LOCAL-GIT-SOURCE)', () => {
  test('global sum across seats and reserved lanes refuses reads once reached · writes and REST still pass', () => {
    const root = tmp(); const now = () => T0;
    const p = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8').replace('graphql_global_per_hour: 4000', 'graphql_global_per_hour: 4'));
    expect(governGhRun(gov(root, 'HAND-A', now, p), ['pr', 'view', '1'], () => ok('{}')).status).toBe(0);
    expect(governGhRun(gov(root, 'HAND-B', now, p), ['pr', 'view', '2'], () => ok('{}')).status).toBe(0);
    expect(governGhRun({ ...gov(root, 'OP', now, p), actor: 'graph:land-graph/r1' }, ['pr', 'list'], () => ok('[]')).status).toBe(0);
    expect(governGhRun({ ...gov(root, 'OP', now, p), actor: 'actor:op-land-chain' }, ['pr', 'view', '3'], () => ok('{}')).status).toBe(0);
    const seatHit = governGhRun(gov(root, 'JUD', now, p), ['pr', 'view', '4'], () => ok('{}'));
    const laneHit = governGhRun({ ...gov(root, 'OP', now, p), actor: 'graph:land-graph/r2' }, ['pr', 'list'], () => ok('[]'));
    expect([seatHit.status, seatHit.refused, laneHit.status, laneHit.refused]).toEqual([75, 'budget', 75, 'budget']);
    expect(seatHit.stderr.toString()).toContain('global GraphQL budget 4/4 per hour');
    expect(laneHit.stderr.toString()).toContain('global GraphQL budget 4/4 per hour');
    expect(governGhRun(gov(root, 'JUD', now, p), ['pr', 'ready', '4'], () => ok('')).status).toBe(0);
    expect(governGhRun(gov(root, 'JUD', now, p), ['api', 'repos/o/n/pulls/4'], () => ok('{}')).status).toBe(0);
  });
});

describe('ratchet: heavy readers go through the one door', () => {
  const repo = resolve(import.meta.dir, '../../..');
  for (const file of ['src/kit/work-pull/open-pr-pages.ts', 'src/cli/land-graph-cli.ts']) {
    test(`${file} spawns no gh of its own`, () => {
      const src = readFileSync(join(repo, file), 'utf8');
      expect(src.match(/spawnSync\(\s*(gh\(\)|'gh'|"gh")/g)).toBeNull();
      expect(src.includes('--paginate')).toBe(false);
    });
  }
  // LATEST-LOCAL-GIT-SOURCE: open PRs (the per-tick hot path) are read from local git + the shared snapshot — never `gh pr view`.
  // MAIN-RED-GH-GOVERNOR-PR-VIEW-RATCHET (12-15): the snapshot holds OPEN PRs only, so later single-PR reads of a PR it cannot
  // answer go through the governed ghJson/json door (#45418 merged-repair reconcile · #45695 rebuild view · #45932 landed facts,
  // #53867 fresh-body verification · #53406 review-gate state).
  // The old «0 calls» regex went red on main 12-12 and failed every focused gate that touches this directory. The ratchet now pins
  // each call site to its named single-PR reader: a new `pr view` anywhere else (an open-PR hot-path read) is still refused.
  // Whole-file scan (\s spans newlines — a call split as `['pr',\n 'view']` is still a site); a site is allowed only inside what a
  // named reader opens: a top-level function up to its closing `}` line · a const up to the next `;` at line end.
  const PR_VIEW = /['"]pr['"]\s*,\s*['"]view['"]/g;
  const READERS: readonly (readonly [RegExp, RegExp])[] = [
    [/export function landedPrFromGh\(/g, /\n\}\n/], // a MERGED PR's facts for the post-land window (#45932)
    [/export function readFreshLandBody\(/g, /\n\}\n/], // final fresh-body verification for one PR (#53867)
    [/function reviewGatePrFromGh\(/g, /\n\}\n/],      // authoritative state and merge facts for one PR (#53406)
    [/const readPr = deps\.readPr \?\? /g, /;\s*\n/],  // merged-repair reconcile: state ⊕ mergeCommit of a landed repair PR (#45418)
    [/const viewRebuildPr = /g, /;\s*\n/],               // rebuild-or-close: one PR re-read before a rebuild decision (#45695)
    [/const viewStackBase = /g, /;\s*\n/],              // stack rebind: the base PR, merged / closed included (#47532)
    [/const viewBeforeClose = /g, /;\s*\n/],            // triage close CAS: one re-read right before the close write (#47579)
    [/closedPr: async \(n: number\) => \{/g, /\n\s*\},\n/], // neither on main nor open: one CLOSED-state read of a single PR (#51256)
  ];
  const unnamedPrViews = (src: string): number[] => {
    const spans = READERS.flatMap(([open, close]) => [...src.matchAll(open)].map(m => {
      const from = m.index!;
      const stop = src.slice(from).search(close);
      return [from, stop < 0 ? src.length : from + stop] as const;
    }));
    return [...src.matchAll(PR_VIEW)].map(m => m.index!).filter(at => !spans.some(([a, b]) => at >= a && at <= b));
  };
  test('src/cli/land-graph-cli.ts reads open PRs without gh pr view — pr view only in the named non-open single-PR readers', () => {
    const src = readFileSync(join(repo, 'src/cli/land-graph-cli.ts'), 'utf8');
    const lineOf = (at: number) => src.slice(0, at).split('\n').length;
    expect(unnamedPrViews(src).map(at => `${lineOf(at)}: ${src.slice(at, at + 60)}`)).toEqual([]);
  });
  test('the pr view ratchet catches a new hot-path read — single-line and split across lines — outside the named readers', () => {
    const allowed = "const viewRebuildPr = (n: number) => ghJson(['pr', 'view', String(n)], target);\n";
    expect(unnamedPrViews(allowed)).toEqual([]);
    expect(unnamedPrViews(`${allowed}const hot = ghJson(['pr', 'view', '1'], target);\n`)).toHaveLength(1);
    expect(unnamedPrViews(`${allowed}const hot = ghJson(['pr',\n  'view', '1'], target);\n`)).toHaveLength(1);
    expect(unnamedPrViews(`const x = 1;\nconst hot = gh([\n  "pr" ,\n  "view"]);\n`)).toHaveLength(1);
    // a function reader covers its own body only — a read after its closing brace is a new site
    const fn = "export function landedPrFromGh(n: number) {\n  let raw;\n  raw = json(['pr', 'view', String(n)]);\n}\n";
    expect(unnamedPrViews(fn)).toEqual([]);
    expect(unnamedPrViews(`${fn}const hot = json(['pr',\n'view']);\n`)).toHaveLength(1);
  });
});
