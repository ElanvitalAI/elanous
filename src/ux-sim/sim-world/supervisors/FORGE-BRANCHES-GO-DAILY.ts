// 12-23: the forge held 35,641 branches, 22,036 of them of pull requests that ended long ago. Each day every branch gets one state, and only that kind goes.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanForgeBranches, readOwners, liveForgePorts, type ForgePorts } from '../../../kit/git-ref-hygiene/forge-branches.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import type { SimWorldScenario } from '../types.js';

const DAY = 86_400_000, NOW = Date.parse('2026-12-24T01:00:00Z');
const git = (cwd: string, args: string[], input?: string, date = NOW): string => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
  { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: new Date(date).toISOString(), GIT_AUTHOR_DATE: new Date(date).toISOString() } }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FORGE-BRANCHES-GO-DAILY',
  title: 'Each branch of the forge gets one state a day; only branches of pull requests that ended long ago go',
  async run(ctx) {
    const rule = { ...loadGitHygienePolicy().forge_branches, min_branches: 1 };
    const build = (name: string) => {
      const home = join(ctx.universeRoot, name), forge = join(home, 'forge.git');
      mkdirSync(home, { recursive: true });
      git(home, ['init', '-q', '--bare', '--initial-branch', 'main', forge]);
      const tree = git(forge, ['mktree'], '');
      const commit = (message: string, days: number) => git(forge, ['commit-tree', '-m', message, tree], '', NOW - days * DAY);
      const set = (ref: string, oid: string) => git(forge, ['update-ref', ref, oid]);
      set('refs/heads/main', commit('base', 30));
      const pulls: Record<number, { state: string; closedAt: string | null; head: string; comments?: string[]; total?: number }> = {};
      const pull = (number: number, branch: string, ended: number | null, oid = commit(`pull ${number}`, 20)) => {
        set(`refs/heads/${branch}`, oid); set(`refs/pull/${number}/head`, oid);
        pulls[number] = { state: ended === null ? 'OPEN' : 'CLOSED', closedAt: ended === null ? null : new Date(NOW - ended * DAY).toISOString(), head: branch };
        return oid;
      };
      const ended = pull(1, 'seat/ended', 6);
      pull(2, 'seat/open', null);
      pull(3, 'seat/just-ended', 4);
      pull(4, 'release/0.4', 30);
      pull(5, 'seat/checked-out', 30);
      pull(6, 'seat/went-on', 30); set('refs/heads/seat/went-on', commit('work after the pull request', 9));
      pull(7, 'seat/twice', 30, commit('two pull requests', 20)); pulls[8] = { state: 'OPEN', closedAt: null, head: 'other' }; set('refs/pull/8/head', git(forge, ['rev-parse', 'refs/heads/seat/twice']));
      pull(9, 'seat/raced', 30);
      pull(10, 'seat/useful', 30);
      set('refs/heads/seat/new-work', commit('today', 1));
      set('refs/heads/backup/owned', commit('to save', 40));
      const state = { answers: true, quota: 5000, now: NOW, before: (_: string[]) => {}, owned: {} as Record<string, string> };
      const ports: ForgePorts = {
        tips: async () => git(forge, ['for-each-ref', '--format=%(objectname)%09%(refname)']),
        used: async () => ['seat/checked-out'],
        owners: () => ({ 'backup/owned': 'SAVE-OWNED', 'seat/useful': 'SAVE-USEFUL', ...state.owned }),
        own: more => { Object.assign(state.owned, more); },
        prove: async () => { throw new Error('a branch seen today for the first time is not judged'); },
        save: async () => { throw new Error('nothing to save'); },
        now: () => state.now,
        graphql: async (query, variables) => {
          if (!state.answers) return {};
          if (query.startsWith('mutation')) {
            const updates = (variables.i as { refUpdates: { name: string; beforeOid: string; force: boolean }[] }).refUpdates;
            state.before(updates.map(u => u.name));
            assert.ok(updates.every(u => u.force === false && u.beforeOid));
            try { git(forge, ['update-ref', '--stdin'], updates.map(u => `delete ${u.name} ${u.beforeOid}\n`).join('')); return { data: { updateRefs: {} } }; } catch (e) { return { data: { updateRefs: null }, errors: [String(e)] }; }
          }
          const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
          const repository: Record<string, unknown> = { id: 'R1', pullRequests: page(Object.values(pulls).filter(p => p.state === 'OPEN').map(p => ({ headRefName: p.head, baseRefName: 'main' }))),
            refs: page(git(forge, ['for-each-ref', '--format=%(refname:lstrip=2)%09%(objectname)%09%(committerdate:iso-strict)', 'refs/heads/']).split('\n').map(l => { const [n, oid, committedDate] = l.split('\t'); return { name: n, target: { oid, committedDate } }; })) };
          for (const [, n] of query.matchAll(/p(\d+):pullRequest/gu)) {
            const p = pulls[Number(n)], comments = p?.comments ?? ['done'];
            repository[`p${n}`] = p ? { state: p.state, closedAt: p.closedAt, body: '', comments: { totalCount: p.total ?? comments.length, nodes: comments.map(body => ({ body })) } } : null;
          }
          return { data: { rateLimit: { remaining: state.quota }, repository } };
        },
      };
      return { home, forge, ports, state, pulls, ended, names: () => git(forge, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']).split('\n'), run: (r = rule) => cleanForgeBranches('sample/project', r, home, ports) };
    };

    const a = build('daily'), all = a.names();
    const row = await a.run();
    assert.deepEqual(all.filter(n => !a.names().includes(n)).sort(), ['seat/ended', 'seat/raced']);
    // twice: one of its two pull requests is open · went-on: its last commit is in no pull request, so nobody holds it
    assert.deepEqual(row.states, { open_pr: 2, in_use: 5, to_rescue: 2, deleted: 2, unowned: 1 });
    assert.equal(Object.values(row.states).reduce((s, n) => s + n, 0), row.branches);
    assert.deepEqual(JSON.parse(readFileSync(join(a.home, 'forge-branches-unowned.json'), 'utf8')).names.map((n: { name: string }) => n.name), ['seat/went-on']);
    // the way back
    const back = readFileSync(join(a.home, 'forge-branches-deleted.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { name: string; oid: string; pulls: number[] }).find(l => l.name === 'seat/ended')!;
    assert.deepEqual([back.oid, git(a.forge, ['rev-parse', `refs/pull/${back.pulls[0]}/head`])], [a.ended, a.ended]);

    // somebody pushes between the reading and the deletion: the old value no longer fits and the batch is refused
    const b = build('raced');
    b.state.before = () => { git(b.forge, ['update-ref', 'refs/heads/seat/raced', git(b.forge, ['rev-parse', 'refs/heads/main'])]); };
    const raced = await b.run();
    assert.deepEqual([raced.states.deleted, raced.refused, b.names().length], [0, 2, all.length]);

    // the pull request opens again after the first reading
    const c = build('reopened'), real = c.ports.graphql;
    let asked = 0;
    c.ports.graphql = async (q, v) => { if (q.includes('p1:pullRequest') && ++asked === 2) Object.assign(c.pulls[1]!, { state: 'OPEN', closedAt: null }); return real(q, v); };
    assert.equal((await c.run()).states.deleted, 1);
    assert.ok(c.names().includes('seat/ended'));

    // a limit, no answer, a short list, little quota: what is over waits, and nothing is guessed
    const d = build('limits');
    assert.equal((await d.run({ ...rule, max_per_run: 1 })).states.unowned, 2);
    await assert.rejects(d.run({ ...rule, min_branches: 100 }), /not whole/u);
    d.state.quota = rule.min_quota - 1; await assert.rejects(d.run(), /quota/u);
    d.state.answers = false; await assert.rejects(d.run(), /did not answer/u);
    assert.equal(d.names().length, all.length - 1);

    // 12-23: 559 branches went although a comment said that they stay. Such a branch is kept and listed; one with comments nobody could read waits.
    const e = build('asked-to-stay');
    e.pulls[1]!.comments = ['stale draft · 가지 보존 · 필요하면 reopen', 'closed'];
    e.pulls[9]!.total = 140;
    const stay = await e.run();
    assert.deepEqual([e.names().length, stay.states.deleted, stay.states.to_rescue, stay.states.unowned], [all.length, 0, 3, 2]);
    assert.deepEqual(e.state.owned, { 'seat/ended': 'CLOSED-PR-1-SAYS-KEEP' });
    assert.deepEqual((await e.run()).states.to_rescue, 3);
    const says = new RegExp(rule.keep_said, 'iu');
    for (const text of ['브랜치는 지우지 않습니다.', 'The branch is preserved.', '가지는 남김', 'work is identified; no branch deletion.']) assert.ok(says.test(text), text);
    for (const text of ['Merged by the train.', 'main 과 충돌해 닫습니다', 'superseded by #12']) assert.ok(!says.test(text), text);

    // the real list: only added to, what stands there wins, and a broken file stops the pass
    const live = liveForgePorts(loadGitHygienePolicy(), e.home, e.home), list = join(e.home, 'forge-branch-owners.json');
    assert.deepEqual(readOwners(e.home), {});
    writeFileSync(list, JSON.stringify({ a: 'CELL-A' }));
    live.own({ a: 'CLOSED-PR-1-SAYS-KEEP', b: 'CLOSED-PR-2-SAYS-KEEP' });
    assert.deepEqual(live.owners(), { a: 'CELL-A', b: 'CLOSED-PR-2-SAYS-KEEP' });
    writeFileSync(list, '{'); assert.throws(() => live.owners());
    // The first day is small; a second pass the same day adds nothing to it; the next day looks at the first and takes the large limit.
    const small = { ...rule, first_run: 1 }, p = build('first-day');
    const one = await p.run(small), again = await p.run(small);
    assert.deepEqual([one.limit, one.states.deleted, again.limit, again.states.deleted], [1, 1, 1, 0]);
    p.state.now = NOW + DAY;
    const two = await p.run(small);
    assert.deepEqual([two.limit, two.wrong, two.states.deleted], [rule.max_per_run, undefined, 1]); // the other one of the two
    // Somebody puts one of them back: that pass deletes nothing, the branch stays for good, and the small limit is back.
    const putBack = JSON.parse(readFileSync(join(p.home, 'forge-branches-trust.json'), 'utf8')).deleted[0] as { name: string; oid: string };
    git(p.forge, ['update-ref', `refs/heads/${putBack.name}`, putBack.oid]);
    git(p.forge, ['update-ref', 'refs/heads/again/late', p.ended]);
    p.state.now = NOW + 2 * DAY;
    const three = await p.run(small);
    assert.deepEqual([three.wrong, three.states.deleted], [[putBack.name], 0]);
    p.state.now = NOW + 3 * DAY;
    const four = await p.run(small);
    assert.deepEqual([four.limit, four.wrong, four.states.deleted], [1, undefined, 1]);
    assert.ok(p.names().includes(putBack.name) && !p.names().includes('again/late'));
    // The pull request that held the commit is gone from the forge: wrong too.
    git(p.forge, ['update-ref', '-d', 'refs/pull/1/head']);
    p.state.now = NOW + 4 * DAY;
    assert.deepEqual((await p.run(small)).wrong, ['again/late']);

    ctx.recorder.event('forge-branches-go-daily', { deleted: row.states.deleted, unowned: row.states.unowned });
    return { ok: true };
  },
}];
