// SIM-WORLD smart-merge · GH-PR-VERBS-REST (12-23 09:57 KST: GitHub refused GraphQL with REST calls left; every `gh pr …` stood still).
// Real: the shim's door (runGhDoor), its governor, ledger and read cache. Fake: the `gh` binary = one small GitHub that refuses every
// GraphQL command and answers REST from a file. Expected values are what `gh pr …` printed for the same PR, written here as literals.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ghGovernorPolicyPath, ledgerPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { ghProxyPolicyPath, parseGhProxyPolicy } from '../../../kit/gh-proxy/policy.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { GH_GOV_DEVICE, type GhGovDevice } from './gh-governor-scenes.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-23T00:57:00.000Z');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** GitHub behind `gh`: `pr …` is refused with its own words of that morning · `api …` reads and writes prs.json. */
const FAKE = (root: string) => `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2), file = ${JSON.stringify(join(root, 'prs.json'))};
appendFileSync(${JSON.stringify(join(root, 'calls.log'))}, JSON.stringify(args) + '\\n');
if (args[0] !== 'api' && existsSync(file + '.graphql')) { console.log('{"title":"from GraphQL"}'); process.exit(0); }
if (args[0] !== 'api') { console.error('GraphQL: API rate limit already exceeded for user ID 19355785.'); process.exit(1); }
const prs = JSON.parse(readFileSync(file, 'utf8')), m = args.indexOf('-X'), method = m > 0 ? args[m + 1] : 'GET';
const path = args.find(a => a.startsWith('repos/')).replace('{owner}/{repo}', 'acme/widget');
const url = new URL('https://x/' + path), n = Number(/\\/(\\d+)/.exec(url.pathname)?.[1]);
const input = args.includes('--input') ? JSON.parse(readFileSync(args[args.indexOf('--input') + 1], 'utf8')) : null;
if (method === 'GET' && !n) { const size = Number(url.searchParams.get('per_page')), page = Number(url.searchParams.get('page') ?? 1), want = url.searchParams.get('state');
  const rows = prs.filter(p => want === 'all' || p.state === want).sort((a, b) => b.number - a.number);
  console.log(JSON.stringify(rows.slice((page - 1) * size, page * size)));
  // The list moves while it is being read: the newest PR closes right after its page went out.
  if (existsSync(file + '.moving') && want === 'open' && page === 1) { rows[0].state = 'closed'; writeFileSync(file, JSON.stringify(prs)); }
  process.exit(0); }
const pr = prs.find(p => p.number === n);
if (method === 'POST' && !n) { const made = { ...prs[0], ...input, number: 900, state: 'open', html_url: 'https://github.com/acme/widget/pull/900', head: { ...prs[0].head, ref: input.head } };
  prs.push(made); writeFileSync(file, JSON.stringify(prs)); console.log(JSON.stringify(made)); process.exit(0); }
if (!pr) { console.log('{"message":"Not Found","status":"404"}'); console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
if (method === 'POST') { pr.said = input.body; writeFileSync(file, JSON.stringify(prs)); console.log(JSON.stringify({ html_url: pr.html_url + '#issuecomment-1' })); process.exit(0); }
if (method === 'PATCH') { Object.assign(pr, input); writeFileSync(file, JSON.stringify(prs)); }
console.log(JSON.stringify(pr));
`;

export const ghPrVerbsScene: SimWorldScenario = {
  id: 'SM-GH-PR-VERBS-OVER-REST',
  title: 'GH-PR-VERBS-REST: GitHub refuses GraphQL · pr view, list, create, edit, close and comment still answer through REST with the same output, 40 readers of one PR ask once, a refused write is sent once',
  devices: [GH_GOV_DEVICE],
  run: async (ctx) => {
    const d = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
    try {
      const root = d.tmp(); const bin = join(root, 'bin'); const state = join(root, 'state');
      mkdirSync(bin); mkdirSync(join(state, 'gh-governor'), { recursive: true });
      const repo = { name: 'widget', full_name: 'acme/widget', owner: { login: 'acme' } };
      const pull = (number: number) => ({ number, node_id: `PR_${number}`, title: `feat ${number}`, body: '100% <done>', state: 'open', draft: number === 7, merged_at: null, closed_at: null,
        created_at: '2026-12-23T00:00:00Z', updated_at: '2026-12-23T00:10:00Z', html_url: `https://github.com/acme/widget/pull/${number}`, labels: [], mergeable: true, mergeable_state: 'clean',
        additions: 3, deletions: 1, changed_files: 2, head: { sha: String(number).padStart(40, 'a'), ref: `OP/f${number}`, repo }, base: { sha: 'b'.repeat(40), ref: 'main', repo } });
      writeFileSync(join(root, 'prs.json'), JSON.stringify(Array.from({ length: 230 }, (_, i) => pull(i + 1))));
      writeFileSync(join(bin, 'gh'), FAKE(root)); chmodSync(join(bin, 'gh'), 0o755);
      const calls = (): string[][] => { try { return readFileSync(join(root, 'calls.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as string[]); } catch { return []; } };
      const prs = () => JSON.parse(readFileSync(join(root, 'prs.json'), 'utf8')) as Array<Record<string, unknown> & { number: number }>;
      let now = T0 + (ctx.seed % 5) * 1000;
      const governor: GovernorDeps = { stateRoot: state, now: () => now, seat: 'OP', policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8')) };
      const policy = parseGhProxyPolicy(readFileSync(ghProxyPolicyPath(REPO), 'utf8'));
      const gh = async (...args: string[]) => {
        let out = ''; let err = '';
        const status = await runGhDoor(args, { env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, NODE_ENV: process.env.NODE_ENV ?? 'test' }, cwd: root, governor, policy, local: null, commonDir: () => '/acme.git',
          io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } } });
        return { status, out, err };
      };

      // ⓪ GraphQL answers: `gh pr view` goes out as it is and REST is left alone. Then GitHub refuses one call, and the rest goes over REST.
      const answers = join(root, 'prs.json.graphql'); writeFileSync(answers, '');
      const plain = await gh('pr', 'view', '7', '--json', 'title'); rmSync(answers);
      if (plain.out !== '{"title":"from GraphQL"}\n' || calls().some(c => c[0] === 'api')) return fail('REST was spent while GraphQL answers', JSON.stringify({ plain, calls: calls() }));
      await gh('pr', 'view', '7', '--json', 'title,url'); const refusedAt = calls().length;

      // ① reads: the same bytes gh prints, for a plain read, a program and a list longer than one page
      const view = await gh('pr', 'view', '7', '--json', 'state,headRefOid,isDraft,title,mergeable');
      const want = `{"headRefOid":"${'7'.padStart(40, 'a')}","isDraft":true,"mergeable":"MERGEABLE","state":"OPEN","title":"feat 7"}\n`;
      if (view.status !== 0 || view.out !== want) return fail('pr view did not answer as gh does', JSON.stringify(view));
      const jq = await gh('pr', 'view', '7', '--json', 'headRefName,state', '--jq', '.headRefName + " " + .state');
      if (jq.out !== 'OP/f7 OPEN\n') return fail('pr view --jq did not answer as gh does', JSON.stringify(jq));
      const list = await gh('pr', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,headRefName');
      const rows = JSON.parse(list.out || '[]') as Array<{ number: number }>;
      if (rows.length !== 230 || rows[0]!.number !== 230 || rows.at(-1)!.number !== 1) return fail('the list lost or repeated a PR', JSON.stringify({ n: rows.length, err: list.err }));
      const top = await gh('pr', 'list', '--json', 'number', '--jq', 'length');
      if (top.out !== '30\n') return fail('without --limit gh lists 30', JSON.stringify(top));

      // ② forty readers of one PR, each asking for other fields: one GitHub call
      const before = calls().length; const fields = ['title', 'body', 'state', 'baseRefName', 'headRefOid', 'url', 'number', 'createdAt'];
      const many = await Promise.all(Array.from({ length: 40 }, (_, i) => gh('pr', 'view', '9', '--json', fields[i % 8]!)));
      if (many.some(r => r.status !== 0) || calls().length - before !== 1) return fail('one PR read by forty is one GitHub call', JSON.stringify({ calls: calls().length - before, bad: many.filter(r => r.status !== 0).length }));

      // ③ writes: made once, with a body that holds «%» and quotes, and the address gh prints
      const body = join(root, 'body.md'); writeFileSync(body, 'It is 100% "done" · statuses\n');
      const made = await gh('pr', 'create', '--title', '100% real', '--body-file', body, '--head', 'OP/new', '--base', 'main', '--draft');
      const edited = await gh('pr', 'edit', '7', '--body', 'new text');
      const said = await gh('pr', 'comment', '7', '--body', 'hello');
      const closed = await gh('pr', 'close', '8');
      const after = prs(); const at = (n: number) => after.find(p => p.number === n)!;
      if (made.out !== 'https://github.com/acme/widget/pull/900\n' || at(900).body !== 'It is 100% "done" · statuses\n' || at(900).draft !== true) return fail('pr create', JSON.stringify({ made, pr: at(900) }));
      if (edited.out !== 'https://github.com/acme/widget/pull/7\n' || at(7).body !== 'new text' || at(7).title !== 'feat 7') return fail('pr edit changed more or less than asked', JSON.stringify({ edited, pr: at(7) }));
      if (said.out !== 'https://github.com/acme/widget/pull/7#issuecomment-1\n' || at(7).said !== 'hello') return fail('pr comment', JSON.stringify(said));
      if (closed.status !== 0 || closed.err !== '✓ Closed pull request acme/widget#8 (feat 8)\n' || at(8).state !== 'closed') return fail('pr close', JSON.stringify(closed));
      if (calls().slice(refusedAt).some(c => c[0] === 'pr')) return fail('a GraphQL command reached GitHub', JSON.stringify(calls().filter(c => c[0] === 'pr')));

      // ④ a write GitHub refuses is reported and never sent a second time, as REST or as `gh pr …`
      const n0 = calls().length; const lost = await gh('pr', 'close', '4040');
      if (lost.status !== 1 || !lost.err.includes('HTTP 404') || calls().length !== n0 + 1) return fail('a refused write was sent again', JSON.stringify({ lost, calls: calls().slice(n0) }));

      // ⑤ what REST cannot say stays with gh (here the call that asks again once the hold ran out)
      const n1 = calls().length; now += 60_000;
      await gh('pr', 'view', '7', '--json', 'reviewDecision'); const kept = calls().slice(n1).map(c => c.join(' '));
      if (kept.join('|') !== 'pr view 7 --json reviewDecision') return fail('a field REST does not have must stay with gh', JSON.stringify(kept));
      const kinds = readFileSync(ledgerPath(state, now), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { k: string; o: string }).filter(r => r.k === 'graphql').length;
      if (kinds !== 3) return fail('the ledger counts a GraphQL call that was not made', String(kinds));
      // ⑥ a PR closes while the pages are read: PR 130 slides onto a page already read. The list is not handed over with one missing (gh is asked instead, and GitHub refuses it here).
      const moved = join(root, 'prs.json.moving'); writeFileSync(moved, ''); const n2 = calls().length;
      now += 1_000;
      const slid = await gh('pr', 'list', '--state', 'open', '--limit', '1000', '--json', 'number'); rmSync(moved);
      const asked = calls().slice(n2).filter(c => c[0] === 'api');
      if (slid.status === 0 || slid.out !== '' || asked.length !== 4) return fail('a list that moved while it was read was handed over', JSON.stringify({ status: slid.status, n: (JSON.parse(slid.out || '[]') as unknown[]).length, asked }));
      ctx.recorder.event('smart-merge:gh-pr-verbs-rest', { calls: calls().length, graphql: kinds });
      return { ok: true };
    } finally { d.disposeAll(); }
  },
};
