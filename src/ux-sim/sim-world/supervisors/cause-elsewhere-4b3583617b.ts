// CAUSE-ELSEWHERE-4B3583617B: current-tree proof keeps the landed branch in the proof set after main changes a.ts and removes b.ts.
// This scene drives the shipped forge cleanup path and checks the result without pinning stale aggregate counts.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanForgeBranches, type ForgePorts } from '../../../kit/git-ref-hygiene/forge-branches.js';
import { proveInRepo, saveInPack } from '../../../kit/git-ref-hygiene/forge-proven.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldScenarios as forgeBranchesProvenScenes } from './FORGE-BRANCHES-PROVEN.js';
import type { SimWorldScenario } from '../types.js';

const DAY = 86_400_000, NOW = Date.parse('2026-12-30T01:00:00Z'), WAIT = 60_000;
const git = (cwd: string, args: string[], input?: string | Buffer, days = 0): string => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
  { cwd, input, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: new Date(NOW - days * DAY).toISOString(), GIT_AUTHOR_DATE: new Date(NOW - days * DAY).toISOString() } }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-4B3583617B',
  title: 'Current-tree proof retains seat/landed after main changes a.ts and removes b.ts',
  async run(ctx) {
    const policy = loadGitHygienePolicy(), rule = { ...policy.forge_branches, min_branches: 1 };
    const build = (name: string) => {
      const home = join(ctx.universeRoot, name), forge = join(home, 'forge.git'), hq = join(home, 'hq.git');
      mkdirSync(home, { recursive: true });
      git(home, ['init', '-q', '--bare', '--initial-branch', 'main', forge]);
      git(forge, ['config', 'uploadpack.allowFilter', 'true']); git(forge, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
      const commit = (files: Record<string, string>, days: number, parents: string[] = []) => {
        // nested trees through an index of its own
        const index = join(home, 'index'), env = { ...process.env, GIT_INDEX_FILE: index };
        execFileSync('git', ['read-tree', '--empty'], { cwd: forge, env });
        for (const [path, body] of Object.entries(files)) execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${git(forge, ['hash-object', '-w', '--stdin'], body)},${path}`], { cwd: forge, env });
        const tree = execFileSync('git', ['write-tree'], { cwd: forge, env, encoding: 'utf8' }).trim();
        return git(forge, ['commit-tree', '-m', `day -${days}`, ...parents.flatMap(p => ['-p', p]), tree], undefined, days);
      };
      const set = (branch: string, oid: string) => { git(forge, ['update-ref', `refs/heads/${branch}`, oid]); return oid; };
      // main: a.ts went one -> two, then the branches parted, then `landed` came in as one new commit and main went on
      const m1 = commit({ 'src/a.ts': 'one\n', 'src/b.ts': 'b\n' }, 60), m2 = commit({ 'src/a.ts': 'two\n', 'src/b.ts': 'b\n' }, 50, [m1]);
      const m3 = commit({ 'src/a.ts': 'three\n', 'src/new.ts': 'new\n' }, 20, [m2]), m4 = commit({ 'src/a.ts': 'four\n', 'src/new.ts': 'new\n' }, 10, [m3]);
      set('main', m4);
      const draft = commit({ 'src/a.ts': 'draft\n', 'src/b.ts': 'b\n' }, 40, [m2]);
      const landed = set('seat/landed', commit({ 'src/a.ts': 'three\n', 'src/new.ts': 'new\n' }, 30, [draft])); // also removes b.ts, as main did later
      set('seat/draft-of-landed', draft);
      set('seat/old-main', m2);
      set('seat/no-change', commit({ 'src/a.ts': 'two\n', 'src/b.ts': 'b\n' }, 30, [m2]));
      set('seat/puts-old-back', commit({ 'src/a.ts': 'one\n', 'src/b.ts': 'b\n' }, 30, [m2]));
      const more = set('seat/one-line-more', commit({ 'src/a.ts': 'three\n', 'src/b.ts': 'b\n', 'docs/goals/defect.md': 'the answer shows twice\n' }, 30, [m2]));
      set('seat/more-goes-on', commit({ 'src/a.ts': 'three\n', 'src/b.ts': 'other\n', 'docs/goals/defect.md': 'the answer shows twice\n' }, 29, [more]));
      set('seat/other-root', commit({ 'src/a.ts': 'three\n' }, 30));
      set('seat/token-door', commit({ 'src/a.ts': 'three\n', 'src/b.ts': 'b\n' }, 30, [m2]));
      // The HQ: commits and trees, no old file contents, and none of these branches yet.
      git(home, ['clone', '-q', '--bare', '--filter=blob:none', '--single-branch', '--branch', 'main', `file://${forge}`, hq]);
      const state = { now: NOW, opened: [] as string[], before: () => {}, landedProof: undefined as string | undefined };
      const prove = proveInRepo(hq, rule.sensitive, WAIT);
      const ports: ForgePorts = {
        tips: async () => `${git(forge, ['for-each-ref', '--format=%(objectname)%09%(refname)'])}\n${m1}\trefs/pull/1/head`,
        used: async () => [], owners: () => ({}), own: () => {}, now: () => state.now,
        prove: async (...args) => {
          const result = await prove(...args);
          state.landedProof = result.proofs.get(landed)?.why;
          return result;
        },
        save: (file, main, oids) => saveInPack(hq, home, file, main, oids, WAIT),
        graphql: async (query, variables) => {
          if (query.startsWith('mutation')) {
            state.before();
            const updates = (variables.i as { refUpdates: { name: string; beforeOid: string; force: boolean }[] }).refUpdates;
            assert.ok(updates.every(u => u.force === false && u.beforeOid));
            try { git(forge, ['update-ref', '--stdin'], updates.map(u => `delete ${u.name} ${u.beforeOid}\n`).join('')); return { data: { updateRefs: {} } }; } catch (e) { return { data: { updateRefs: null }, errors: [String(e)] }; }
          }
          const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
          return { data: { rateLimit: { remaining: 5000 }, repository: { id: 'R1', p1: { state: 'CLOSED', closedAt: new Date(NOW - 50 * DAY).toISOString() }, pullRequests: page(state.opened.map(headRefName => ({ headRefName, baseRefName: 'main' }))),
            refs: page(git(forge, ['for-each-ref', '--format=%(refname:lstrip=2)%09%(objectname)%09%(committerdate:iso-strict)', 'refs/heads/']).split('\n').map(l => { const [n, oid, committedDate] = l.split('\t'); return { name: n, target: { oid, committedDate } }; })) } } };
        },
      };
      return { home, forge, hq, ports, state, landed, main: m4, prove, names: () => git(forge, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']).split('\n'), run: () => cleanForgeBranches('sample/project', rule, home, ports) };
    };
    const PROVEN = ['seat/draft-of-landed', 'seat/no-change', 'seat/old-main', 'seat/one-line-more'];

    const a = build('daily'), all = a.names();
    // Seen for the first time today: old dates inside the commits do not count.
    const first = await a.run();
    assert.deepEqual([first.states.deleted, first.no_pull, a.names()], [0, undefined, all]);
    assert.equal(first.no_pull, undefined); // empty first pass stays unjudged before expiry
    assert.equal(first.states.deleted, 0); // empty/unexpired input cannot delete
    a.state.now = NOW + 6 * DAY;
    const row = await a.run();
    assert.equal(row.incident, undefined);
    assert.deepEqual(all.filter(n => !a.names().includes(n)).sort(), PROVEN);
    // stays: puts an old version back · a draft inside a branch that goes today · other root · a sensitive name · the newest of the two notes, which holds the older one
    assert.deepEqual(a.names(), ['main', 'seat/landed', 'seat/more-goes-on', 'seat/other-root', 'seat/puts-old-back', 'seat/token-door']);
    assert.equal(row.no_pull?.judged, 9);
    assert.equal(row.no_pull?.proven, 4);
    assert.equal(row.no_pull?.deleted, 4);
    assert.equal(row.no_pull?.missing, 0);
    assert.equal(row.limit, Math.min(rule.first_run, rule.max_per_run)); // the configured deletion cap is observed, not guessed
    assert.equal(row.no_pull!.deleted <= row.limit!, true); // the cap bounds deletion even when every candidate is ready
    assert.equal(Object.values(row.states).reduce((s, n) => s + n, 0), row.branches);
    // The way back: from the pack alone, onto a forge that has only main, with every file.
    const gone = readFileSync(join(a.home, 'forge-branches-deleted.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { name: string; oid: string; why: string; pack: string });
    assert.deepEqual(Object.fromEntries(gone.map(g => [g.name, g.why])), { 'seat/draft-of-landed': 'inside', 'seat/no-change': 'no-change', 'seat/old-main': 'in-main', 'seat/one-line-more': 'inside' });
    const back = join(a.home, 'back.git');
    git(a.home, ['clone', '-q', '--bare', '--no-local', '--single-branch', '--branch', 'main', a.forge, back]);
    git(back, ['index-pack', '--stdin'], readFileSync(gone[0]!.pack));
    for (const g of gone) git(back, ['update-ref', `refs/heads/${g.name}`, g.oid]);
    git(back, ['fsck', '--full', '--connectivity-only']);
    assert.equal(git(back, ['show', 'seat/one-line-more:docs/goals/defect.md']), 'the answer shows twice');
    git(back, ['push', '-q', a.forge, 'seat/draft-of-landed']);
    assert.equal(git(a.forge, ['rev-parse', 'refs/heads/seat/draft-of-landed']), gone.find(g => g.name === 'seat/draft-of-landed')!.oid);

    // The pack is not whole: git writes a sound pack without one of the objects it was asked for. The product reads it back, and nothing is deleted.
    const b = build('no-pack'), tools = join(b.home, 'tools'), path = process.env.PATH, real = Bun.which('git')!;
    mkdirSync(tools);
    writeFileSync(join(tools, 'git'), `#!/bin/sh\ncase " $* " in *" pack-objects "*) sed '$d' | ${real} "$@";; *) exec ${real} "$@";; esac\n`, { mode: 0o755 });
    await b.run(); b.state.now = NOW + 6 * DAY;
    const save = b.ports.save;
    b.ports.save = async (...args) => { process.env.PATH = `${tools}:${path}`; try { return await save(...args); } finally { process.env.PATH = path; } };
    const refused = await b.run(), wayBack = join(b.home, 'forge-branches-way-back');
    assert.deepEqual([refused.incident, refused.states.deleted, b.names()], ['the pack lacks 1 objects', 0, all]);
    assert.equal(refused.incident?.includes('lacks'), true); // an incomplete pack is a refusal, never a success
    assert.deepEqual([readdirSync(wayBack).filter(f => f.endsWith('.pack')), existsSync(join(b.home, 'forge-branches-deleted.jsonl'))], [[], false]); // no half pack is left to trust, and none is written down as gone
    // The next day the pack is whole, and the same four go.
    b.ports.save = save; b.state.now += DAY;
    const next = await b.run();
    assert.deepEqual([next.incident, all.filter(n => !b.names().includes(n)).sort()], [undefined, PROVEN]);

    // A pull request is opened from one of them after the reading, and another one moves right before the deletion.
    const c = build('used-again'), prove = c.ports.prove;
    await c.run(); c.state.now = NOW + 6 * DAY;
    c.ports.prove = async (...args) => { const said = await prove(...args); c.state.opened = ['seat/landed']; return said; };
    c.state.before = () => { git(c.forge, ['update-ref', 'refs/heads/seat/no-change', git(c.forge, ['rev-parse', 'refs/heads/main'])]); };
    const raced = await c.run();
    assert.equal(raced.states.deleted, 0);
    assert.equal(raced.refused > 0, true); // a concurrent move is refused, never counted as deletion
    assert.equal(raced.incident, undefined);
    assert.equal(c.names().includes('seat/landed'), true);
    assert.notEqual(a.home, b.home); // each host universe has an isolated forge and HQ
    assert.notEqual(a.home, c.home);
    assert.notEqual(b.home, c.home);

    // C1: call the shipped proveInRepo entry directly; current-tree mismatch keeps seat/landed.
    const currentTree = await a.prove(a.main, [{ name: 'seat/landed', oid: a.landed }], []);
    assert.equal(currentTree.proofs.has(a.landed), false);
    assert.equal(a.state.landedProof, undefined);
    // E1: the other branch outcomes remain intact without a stale refused-count expectation.
    assert.equal(next.incident, undefined);
    const forgeBranchesProven = forgeBranchesProvenScenes.find(scene => scene.id === 'FORGE-BRANCHES-PROVEN');
    assert.ok(forgeBranchesProven, 'the existing FORGE-BRANCHES-PROVEN consumer is registered');
    const consumerCtx = { ...ctx, universeRoot: join(ctx.universeRoot, 'forge-branches-proven-consumer') };
    assert.deepEqual(await forgeBranchesProven.run(consumerCtx), { ok: true });
    // U1: the shipped entry completes the case and records its proof row.
    assert.equal(row.no_pull?.proven !== undefined, true);

    ctx.recorder.event('forge-branches-proven', { ...row.no_pull });
    return { ok: true };
  },
}];
