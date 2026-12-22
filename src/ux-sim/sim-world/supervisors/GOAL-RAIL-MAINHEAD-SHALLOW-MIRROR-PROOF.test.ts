import { expect, test } from 'bun:test';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runGitCommand, setGitCommandRunnerForTesting } from '../../../git-fs/runner.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

function git(repo: string, ...args: string[]) {
  const r = runGitCommand(repo, args);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
const origin = 'refs/remotes/origin/main';
const local = 'refs/heads/main';
const policy = landingPolicy();

test('C1 shallow mirror below the boundary still dispatches the fetched ops landing', async () => {
  const s = scene();
  const stale = s.info.commit;
  s.land(-1, 'docs/base.md');
  s.info.commit = s.main();
  s.land(0);
  const head = s.main();
  const repo = join(s.dir, 'repo.git'), source = join(s.dir, 'source');
  renameSync(repo, source);
  git(s.dir, 'clone', '--bare', '--depth=2', pathToFileURL(source).href, repo);
  git(repo, 'update-ref', origin, head);
  git(repo, 'fetch', '--depth=1', 'origin', stale);
  git(repo, 'update-ref', local, stale);
  expect(git(repo, 'rev-parse', '--is-shallow-repository')).toBe('true');
  expect(runGitCommand(repo, ['merge-base', local, origin], {}).status).toBe(1);
  expect(s.facts()).toMatchObject({ 'rail.mainSha': head, 'rail.opsAhead': true, 'rail.installPending': true });
  expect(await s.tick(policy.spacing_min)).toBe(1);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([head]);
  expect(git(repo, 'rev-parse', local)).toBe(stale);
}, 60000);

test('E2 local must prove a fast-forward between fetches', () => {
  const s = scene();
  s.land(0);
  const repo = join(s.dir, 'repo.git');
  git(repo, 'update-ref', origin, s.info.commit);
  expect(s.facts()['rail.mainSha']).toBe(s.main());
  git(repo, 'update-ref', '-d', local);
  expect(s.facts()['rail.mainSha']).toBe(s.info.commit);
  writeFileSync(join(repo, '.git', local), 'f'.repeat(40) + '\n');
  expect(s.facts()['rail.mainSha']).toBe(s.info.commit);
});

for (const fault of ['missing', 'timeout']) test('C2 closed install and one visible incident for ' + fault, async () => {
  const s = scene();
  const repo = join(s.dir, 'repo.git');
  const limit = policy.facts_unknown_min;
  const timeouts: unknown[] = [];
  if (fault === 'missing') git(repo, 'update-ref', '-d', origin);
  else setGitCommandRunnerForTesting((_cwd, _args, opts) => {
    timeouts.push(opts.timeout);
    return { status: null, errorCode: 'ETIMEDOUT', stdout: '', stderr: '' };
  });
  try {
    expect(s.facts()).toMatchObject({ 'rail.factsUnknown': true, 'rail.mainAhead': undefined });
    await s.tick(0);
    await s.tick(limit - 1);
    expect(s.incidents()).toHaveLength(0);
    await s.tick(limit + 1);
    await s.tick(limit + 2);
    expect(s.incidents().map(i => [i.key, i.owner])).toEqual([['rail-facts-unknown', policy.owner]]);
    const fires = s.fires('rail-on-condition');
    expect(fires).toHaveLength(1);
    expect(fires[0]?.reason).toContain('rail.factsUnknown=true');
    expect(s.decisions()).toEqual([]);
    expect(s.events()).toEqual([]);
    if (fault === 'timeout') expect([...new Set(timeouts)]).toEqual([5000]);
  } finally { if (fault === 'timeout') setGitCommandRunnerForTesting(undefined); }
}, 60000);

test('a healthy observation resets the outage deadline', async () => {
  const s = scene();
  const repo = join(s.dir, 'repo.git');
  const limit = policy.facts_unknown_min;
  git(repo, 'update-ref', '-d', origin);
  await s.tick(0);
  git(repo, 'update-ref', origin, s.info.commit);
  await s.tick(limit);
  git(repo, 'update-ref', '-d', origin);
  await s.tick(limit + 1);
  expect(s.incidents()).toHaveLength(0);
  await s.tick(2 * limit + 2);
  expect(s.incidents()).toHaveLength(1);
}, 60000);

test('C3 regular install rc 78 survives unlock-fail on the fire row', async () => {
  const s = scene(0, false);
  s.land(0);
  await s.tick(119, { regular: true });
  expect(s.results).toEqual([78]);
  expect(s.fires()[0]?.error).toContain('install: rail run: LandingDecisionRefusal: no GREEN main check');
}, 60000);
