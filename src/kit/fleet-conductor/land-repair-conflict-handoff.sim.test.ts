// LAND-REPAIR-CONFLICT-HANDOFF (12-22): fleet LAND-REPAIR-* goals ended as `mission-startup-failed` before any brain ran when
// merging their PR head into fresh main conflicted (49053 · 49059 · 49107 — all test-file conflicts). Resolving that conflict
// is the repair goal's own work. Scenes, on real git against a bare remote (only GitHub and the agent are replaced):
//   1. a conflicted repair goal launches with the conflicted tree ⊕ $w/conflicts.txt, the agent resolves it into one merge
//      commit, and the delivered head carries no markers;
//   2. a delivery that still carries conflict markers is refused at harvest;
//   3. a repair goal without conflicts and a non-repair goal start exactly as before (no conflicts.txt, clean tree).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, missionLaunchScript, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from './graph-nodes.js';
import { conflictMarkerFiles, fleetMissionCheckoutScript } from './index.js';

const PR = 49053;

function world() {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-conflict-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig') };
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = join(root, 'seed');
  git(root, 'clone', '-q', remote, seed);
  const commit = (msg: string) => git(seed, '-c', 'user.email=seed@example.invalid', '-c', 'user.name=seed', 'commit', '-q', '-m', msg);
  mkdirSync(join(seed, 'test'), { recursive: true });
  writeFileSync(join(seed, 'test', 'a.test.ts'), "expect(names).toEqual(['annotate', 'chart']);\n");
  writeFileSync(join(seed, 'src.ts'), 'export const x = 1;\n');
  git(seed, 'add', '.'); commit('base');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const base = git(seed, 'rev-parse', 'HEAD');
  // PR branch: adds 'recall' to the same test line
  git(seed, 'checkout', '-q', '-b', 'OP/pr');
  writeFileSync(join(seed, 'test', 'a.test.ts'), "expect(names).toEqual(['annotate', 'chart', 'recall']);\n");
  git(seed, 'add', '.'); commit('pr work');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/OP/pr');
  const prHead = git(seed, 'rev-parse', 'HEAD');
  git(root, '--git-dir', remote, 'update-ref', `refs/pull/${PR}/head`, prHead);
  // a clean PR (touches another file) for the no-conflict scene
  git(seed, 'checkout', '-q', base);
  writeFileSync(join(seed, 'src.ts'), 'export const x = 2;\n');
  git(seed, 'add', '.'); commit('clean pr');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/OP/clean-pr');
  git(root, '--git-dir', remote, 'update-ref', `refs/pull/${PR + 1}/head`, git(seed, 'rev-parse', 'HEAD'));
  // main moves on the same test line → the repair merge conflicts
  git(seed, 'checkout', '-q', '-B', 'main', base);
  writeFileSync(join(seed, 'test', 'a.test.ts'), "expect(names).toEqual(['annotate', 'chart', 'devices']);\n");
  git(seed, 'add', '.'); commit('main moves');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const mainHead = git(seed, 'rev-parse', 'HEAD');
  const policy = loadFleetConductorPolicy();
  const checkout = (repairPr: number | null) => fleetMissionCheckoutScript({ ...policy,
    placement: { ...policy.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: remote } }, repairPr, join(root, 'no-hq-repo'));
  const launch = (name: string, repairPr: number | null, agent: string) => {
    const w = join(root, name);
    mkdirSync(w);
    const r = spawnSync('sh', ['-c', missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(w), checkout: checkout(repairPr), command: agent })],
      { encoding: 'utf8', env });
    return { w, status: r.status, out: r.stdout.trim().split('\n').filter(Boolean), err: r.stderr };
  };
  return { root, remote, git, launch, mainHead, prHead };
}

const report = 'echo {} > "$w/receipt.tmp"';

test('LAND-REPAIR-CONFLICT-HANDOFF 1: a conflicted repair launches, the brain resolves it into one merge commit, no markers', () => {
  const s = world();
  try {
    const agent = [
      'cd "$w/tree" || exit 1',
      'echo AGENT_RAN',
      'echo "CONFLICTS $(tr "\\n" " " < "$w/conflicts.txt")"',
      'grep -q "^<<<<<<< " test/a.test.ts && echo MARKERS_PRESENT',
      // the brain's resolution: keep both sides' intent
      `printf '%s\\n' "expect(names).toEqual(['annotate', 'chart', 'devices', 'recall']);" > test/a.test.ts`,
      'git add test/a.test.ts || exit 1',
      'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --no-edit || exit 1',
      // the capsule pre-push tsc hook needs the real repo's scripts; this synthetic repo has none (that gate is proven elsewhere)
      'git push -q --no-verify origin HEAD:refs/heads/OP/pr || exit 1',
      report,
    ].join('\n');
    const r = s.launch('conflicted', PR, agent);
    expect(r.status).toBe(0);
    expect(r.out).toEqual(['AGENT_RAN', 'CONFLICTS test/a.test.ts ', 'MARKERS_PRESENT']);
    expect(existsSync(join(r.w, 'receipt.json'))).toBe(true);
    const delivered = s.git(s.root, '--git-dir', s.remote, 'rev-parse', 'refs/heads/OP/pr');
    const parents = s.git(s.root, '--git-dir', s.remote, 'rev-list', '--parents', '-n', '1', delivered).split(' ').slice(1);
    expect(parents.sort()).toEqual([s.mainHead, s.prHead].sort());
    expect(conflictMarkerFiles(join(r.w, 'tree'), s.mainHead, delivered)).toEqual([]);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test('LAND-REPAIR-CONFLICT-HANDOFF 2: a delivery that still carries conflict markers is found and refused at harvest', () => {
  const s = world();
  try {
    const agent = [
      'cd "$w/tree" || exit 1',
      'git add -A || exit 1',
      'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --no-edit || exit 1',
      // the capsule pre-push tsc hook needs the real repo's scripts; this synthetic repo has none (that gate is proven elsewhere)
      'git push -q --no-verify origin HEAD:refs/heads/OP/pr || exit 1',
      report,
    ].join('\n');
    const r = s.launch('markers', PR, agent);
    expect(r.status).toBe(0);
    const delivered = s.git(s.root, '--git-dir', s.remote, 'rev-parse', 'refs/heads/OP/pr');
    const markers = conflictMarkerFiles(join(r.w, 'tree'), s.mainHead, delivered);
    expect(markers).toEqual(['test/a.test.ts']);

    // harvest: the same goal, the moved head, the live check's answer through the port
    const dir = join(s.root, 'fleet-conductor');
    mkdirSync(dir);
    const now = new Date('2026-12-22T01:00:00Z');
    const at = now.toISOString();
    const id = `LAND-REPAIR-${PR}`;
    const goals: Ledger['goals'] = { [id]: { id, kind: 'land-repair', title: id, version: 'test', world: 'land', priority: 'P0', done: '',
      route: 'goal', why: '', status: 'placed', batch: id, host: 'h', attempts: 0, at, triedHosts: [] } };
    const batches: Ledger['batches'] = { [id]: { id, at, host: 'h', executionPath: 'mission', hostClass: 'local', goalKinds: { [id]: 'land-repair' },
      state: 'placed', goals: [id], account: null, repairHeads: { [id]: s.prHead } } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    const checked: Array<[number, string]> = [];
    const ports = {
      hosts: () => ['h'],
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${PR} head=${delivered.slice(0, 12)}` }),
      prView: () => ({ state: 'OPEN', isDraft: false, head: delivered }),
      conflictMarkers: (pr: number, head: string) => { checked.push([pr, head]); return markers; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), runId: 'harvest', ports };
    expect(nodeHarvest(d).queued).toEqual([]);
    expect(checked).toEqual([[PR, delivered]]);
    const goal = readLedger(d).goals[id]!;
    expect(goal.status).not.toBe('done');
    expect(goal.summary).toContain('LAND-REPAIR-CONFLICT-HANDOFF: delivery refused — conflict markers left in test/a.test.ts');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'repair-conflict-markers', pr: PR, files: ['test/a.test.ts'] }));
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test('LAND-REPAIR-CONFLICT-HANDOFF 3: a clean repair and a non-repair goal start as before', () => {
  const s = world();
  try {
    const probe = ['cd "$w/tree" || exit 1', 'test -e "$w/conflicts.txt" && echo HAS_CONFLICTS', 'git status --porcelain | wc -l | tr -d " "',
      'git rev-parse HEAD', report].join('\n');
    const clean = s.launch('clean-repair', PR + 1, probe);
    expect(clean.status).toBe(0);
    expect(clean.out[0]).toBe('0');
    expect(clean.out).not.toContain('HAS_CONFLICTS');
    const fresh = s.launch('implement', null, probe);
    expect(fresh.status).toBe(0);
    expect(fresh.out).toEqual(['0', s.mainHead]);
    // a merge that fails for another reason (not a conflict) still stops before the agent
    const broken = s.launch('broken', PR + 7, ['echo AGENT_RAN', report].join('\n'));
    expect(broken.status).not.toBe(0);
    expect(broken.out).not.toContain('AGENT_RAN');
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});
