// FORGE-BRANCHES-GO-DAILY: the forge had 35,641 branches on 12-23, most of them of pull requests that ended long ago. Each branch gets one state a day:
//   open_pr · in_use · to_rescue (its work was judged useful and a cell owns it, or a comment of its pull request says that it stays: forge-branch-owners.json) · deleted · unowned (the number to bring to 0).
// Two kinds are deleted: every pull request with this exact commit as its last one ended more than `ended_days` ago (the commit stays at refs/pull/N/head);
// and a branch without a pull request whose work git proves to be in main (forge-proven.ts; its commits are saved in a pack first).
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { proveInRepo, saveInPack, type Proof, type ProveWork } from './forge-proven.js';
import type { GitHygienePolicy } from './host.js';

export interface ForgeBranchRule { delete: boolean; ended_days: number; /** the limit of a day until a day's deletions have been looked at and none was wrong */ first_run: number; max_per_run: number; batch: number; min_quota: number; min_branches: number; keep: string; /** what a comment says when the branch must stay */ keep_said: string; judge_per_run: number; sensitive: string }
type State = 'open_pr' | 'in_use' | 'to_rescue' | 'deleted' | 'unowned';
export interface ForgePorts {
  /** `git ls-remote`: every branch and every refs/pull/N/head */
  tips: () => Promise<string>;
  /** branches checked out in a worktree here */
  used: () => Promise<string[]>;
  graphql: (query: string, variables: Record<string, unknown>) => Promise<{ data?: Record<string, any> | null; errors?: unknown }>;
  /** branch → the cell that will save its work */
  owners: () => Record<string, string>;
  /** adds to that list, never takes away */
  own: (more: Record<string, string>) => void;
  /** which of these branches main already has, proved by git alone */
  prove: ProveWork;
  /** the way back for commits no pull request keeps; throws unless every object is in the file */
  save: (name: string, main: string, oids: string[]) => Promise<string>;
  now: () => number;
}
export interface ForgeRow {
  event: string;
  repo: string;
  branches: number;
  states: Record<State, number>;
  refused: number;
  incident?: string;
  no_pull?: { judged: number; proven: number; deleted: number; sensitive: number; missing: number };
  /** of the day: `first_run` until a day was right, then `max_per_run` */
  limit?: number;
  /** deleted last time, and wrong: nothing is deleted in this pass */
  wrong?: string[];
}

const DAY = 86_400_000, ZERO = '0'.repeat(40);

export async function cleanForgeBranches(slug: string, rule: ForgeBranchRule, directory: string, ports: ForgePorts): Promise<ForgeRow> {
  const [owner, name] = slug.split('/') as [string, string], keep = new RegExp(rule.keep, 'iu'), said = new RegExp(rule.keep_said, 'iu'), deleted = new Set<string>(), kept = new Set<string>();
  const row: ForgeRow = { event: 'forge-branches', repo: slug, branches: 0, states: { open_pr: 0, in_use: 0, to_rescue: 0, deleted: 0, unowned: 0 }, refused: 0 };
  const ask = async (query: string, variables: Record<string, unknown> = {}) => {
    const { data } = await ports.graphql(query, variables);
    if (!data?.repository) throw new Error('the forge did not answer'); // no answer deletes nothing
    if (Number(data.rateLimit?.remaining ?? 0) < rule.min_quota) throw new Error(`forge quota under ${rule.min_quota}`);
    return data.repository as Record<string, any>;
  };
  const pages = async (field: string, args: string, nodes: string): Promise<any[]> => {
    const out: any[] = [];
    for (let after: string | null = null; ;) {
      const page: any = (await ask(`query($o:String!,$r:String!,$c:String){rateLimit{remaining} repository(owner:$o,name:$r){${field}(${args},first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{${nodes}}}}}`, { o: owner, r: name, c: after }))[field];
      out.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return out;
      after = page.pageInfo.endCursor;
    }
  };
  const openNames = async () => new Set((await pages('pullRequests', 'states:OPEN', 'headRefName baseRefName')).flatMap(n => [n.headRefName, n.baseRefName] as string[]));
  /** When the last pull request with this commit ended · null = one is open or not known. */
  const endedAt = async (numbers: number[]): Promise<Map<number, number | null>> => {
    const out = new Map<number, number | null>();
    for (let i = 0; i < numbers.length; i += 100) {
      const some = numbers.slice(i, i + 100);
      const got = await ask(`query($o:String!,$r:String!){rateLimit{remaining} repository(owner:$o,name:$r){id ${some.map(n => `p${n}:pullRequest(number:${n}){state closedAt}`).join(' ')}}}`, { o: owner, r: name });
      for (const n of some) { const p = got[`p${n}`]; out.set(n, p && p.state !== 'OPEN' && p.closedAt ? Date.parse(p.closedAt) : null); }
    }
    return out;
  };

  /** Pull requests with a comment that says the branch stays. Comments that could not all be read count as saying so. */
  const staying = async (numbers: number[]): Promise<Map<number, 'says' | 'unread'>> => {
    const out = new Map<number, 'says' | 'unread'>();
    for (let i = 0; i < numbers.length; i += 20) {
      const some = numbers.slice(i, i + 20);
      const got = await ask(`query($o:String!,$r:String!){rateLimit{remaining} repository(owner:$o,name:$r){id ${some.map(n => `p${n}:pullRequest(number:${n}){body comments(last:100){totalCount nodes{body}}}`).join(' ')}}}`, { o: owner, r: name });
      for (const n of some) {
        const p = got[`p${n}`], texts: string[] = p?.comments?.nodes?.map((c: { body?: string } | null) => c?.body) ?? [];
        if ([p?.body, ...texts].some(text => said.test(text ?? ''))) out.set(n, 'says');
        else if (!p?.comments || p.comments.totalCount !== texts.length || texts.some(text => typeof text !== 'string')) out.set(n, 'unread');
      }
    }
    return out;
  };

  const branches = new Map<string, string>(), pulls = new Map<string, number[]>();
  for (const line of (await ports.tips()).split('\n')) {
    const [oid, ref] = line.split('\t'), pull = /^refs\/pull\/(\d+)\/head$/u.exec(ref ?? '');
    if (ref?.startsWith('refs/heads/')) branches.set(ref.slice('refs/heads/'.length), oid!);
    else if (pull) pulls.set(oid!, [...pulls.get(oid!) ?? [], Number(pull[1])]);
  }
  if (!branches.has('main') || branches.size < rule.min_branches || !pulls.size) throw new Error('the list of the forge is not whole');
  row.branches = branches.size;
  let open = await openNames();
  const used = new Set((await ports.used()).map(n => n.toLowerCase())), owners = ports.owners(), before = ports.now() - rule.ended_days * DAY;
  const worked = new Map((await pages('refs', 'refPrefix:"refs/heads/"', 'name target{oid ... on Commit{committedDate}}')).map(n => [n.name as string, n.target as { oid: string; committedDate?: string }]));
  const ended = await endedAt([...new Set([...branches.values()].flatMap(oid => pulls.get(oid) ?? []))]);
  const old = (oid: string, at: Map<number, number | null>) => { const ends = (pulls.get(oid) ?? []).map(n => at.get(n) ?? null); return ends.length > 0 && ends.every(t => t !== null && t < before); };

  const unowned: string[] = [], go: string[] = [];
  for (const [branch, oid] of branches) {
    const date = Date.parse(worked.get(branch)?.committedDate ?? '');
    if (owners[branch]) row.states.to_rescue++; // somebody judged its work useful: never deleted here, pull request or not
    else if (keep.test(branch)) row.states.in_use++;
    else if (open.has(branch) || (pulls.get(oid) ?? []).some(n => ended.get(n) === null)) row.states.open_pr++;
    else if (used.has(branch.toLowerCase())) row.states.in_use++;
    else if (old(oid, ended)) go.push(branch);
    else if (pulls.has(oid) || !(date < before)) row.states.in_use++; // the pull request ended, or somebody worked on it, in the last days
    else unowned.push(branch);
  }

  // Last time's deletions first. Wrong = the way back is gone, or somebody put the branch back at the same commit (it was needed; it stays from now on).
  // One wrong and this pass deletes nothing, and the small limit of the first day is back.
  const trustFile = join(directory, 'forge-branches-trust.json'), trust = readTrust(trustFile), at = ports.now(), today = at - trust.at < DAY / 2 ? trust.deleted : [], gone: Trust['deleted'] = [];
  const back = trust.deleted.filter(d => branches.get(d.name) === d.oid), lost = trust.deleted.filter(d => d.pack ? !existsSync(d.pack) : !pulls.has(d.oid));
  const wrong = [...new Set([...back, ...lost].map(d => d.name))], right = !wrong.length && (trust.right || (trust.deleted.length > 0 && !today.length));
  if (wrong.length) row.wrong = wrong;
  row.limit = right ? rule.max_per_run : Math.min(rule.first_run, rule.max_per_run);
  const limit = wrong.length ? 0 : Math.max(0, row.limit - today.length);
  if (back.length) ports.own(Object.fromEntries(back.map(d => [d.name, 'PUT-BACK-AFTER-DELETION'])));

  try {
    for (let i = 0; rule.delete && i < Math.min(go.length, limit); i += rule.batch) {
      const some = go.slice(i, Math.min(i + rule.batch, limit));
      // Read again right before: a pull request may have opened again, or a new one may use the name. A branch that moved is refused by its old value.
      const [fresh, id] = [await endedAt([...new Set(some.flatMap(b => pulls.get(branches.get(b)!)!))]), (await ask('query($o:String!,$r:String!){rateLimit{remaining} repository(owner:$o,name:$r){id}}', { o: owner, r: name })).id];
      open = await openNames();
      let last = some.filter(b => !open.has(b) && old(branches.get(b)!, fresh));
      const stays = await staying([...new Set(last.flatMap(b => pulls.get(branches.get(b)!)!))]), asked: Record<string, string> = {};
      last = last.filter(b => {
        const by = pulls.get(branches.get(b)!)!.filter(n => stays.has(n)), says = by.find(n => stays.get(n) === 'says');
        if (says !== undefined) asked[b] = `CLOSED-PR-${says}-SAYS-KEEP`;
        return !by.length;
      });
      if (Object.keys(asked).length) { ports.own(asked); for (const b of Object.keys(asked)) kept.add(b); }
      if (!last.length) continue;
      // The way back is written first: `git push origin <oid>:refs/heads/<name>`, the commit from refs/pull/<number>/head.
      appendFileSync(join(directory, 'forge-branches-deleted.jsonl'), last.map(b => `${JSON.stringify({ at: new Date(ports.now()).toISOString(), repo: slug, name: b, oid: branches.get(b), pulls: pulls.get(branches.get(b)!) })}\n`).join(''));
      const answer = await ports.graphql('mutation($i:UpdateRefsInput!){updateRefs(input:$i){clientMutationId}}',
        { i: { repositoryId: id, refUpdates: last.map(b => ({ name: `refs/heads/${b}`, beforeOid: branches.get(b), afterOid: ZERO, force: false })) } });
      if (answer.errors || !answer.data) row.refused += last.length; else for (const b of last) { deleted.add(b); gone.push({ name: b, oid: branches.get(b)! }); }
    }
  } catch (error) { row.incident = (error as Error).message; }

  // Without a pull request: looked at again when it has been here, unchanged, for `ended_days`. The date inside a commit can be old on a branch pushed today.
  const seenFile = join(directory, 'forge-branches-seen.json'), seen = readSeen(seenFile), now = ports.now(), next: Seen = {};
  for (const b of unowned) { const key = `${b} ${branches.get(b)}`; next[key] = seen[key] ?? [now, 0]; }
  const aged = unowned.filter(b => next[`${b} ${branches.get(b)}`]![0] < before).sort((a, b) => next[`${a} ${branches.get(a)}`]![1] - next[`${b} ${branches.get(b)}`]![1]).slice(0, rule.judge_per_run);
  try {
    if (aged.length && !row.incident) {
      const tips = aged.map(name => ({ name, oid: branches.get(name)! })), judged = new Set(aged), main = branches.get('main')!;
      const { proofs, sensitive, missing } = await ports.prove(main, tips, [...new Set([...branches].filter(([b]) => !judged.has(b) && !deleted.has(b)).map(([, oid]) => oid))]);
      const ready = tips.filter(t => proofs.has(t.oid) && !sensitive.has(t.oid)).slice(0, Math.max(0, limit - deleted.size)); // the rest is judged again another day
      row.no_pull = { judged: tips.length, proven: tips.filter(t => proofs.has(t.oid)).length, deleted: 0, sensitive: tips.filter(t => sensitive.has(t.oid)).length, missing };
      for (const t of tips) next[`${t.name} ${t.oid}`]![1] = now;
      for (let i = 0; rule.delete && i < ready.length; i += rule.batch) {
        open = await openNames(); // a pull request may have been opened from it since
        const id = (await ask('query($o:String!,$r:String!){rateLimit{remaining} repository(owner:$o,name:$r){id}}', { o: owner, r: name })).id, some = ready.slice(i, i + rule.batch).filter(t => !open.has(t.name));
        if (!some.length) continue;
        const pack = await ports.save(`${new Date(now).toISOString().slice(0, 10)}-${now}-${i / rule.batch}`, main, [...new Set(some.map(t => t.oid))]);
        appendFileSync(join(directory, 'forge-branches-deleted.jsonl'), some.map(t => `${JSON.stringify({ at: new Date(ports.now()).toISOString(), repo: slug, name: t.name, oid: t.oid, pulls: [], ...(proofs.get(t.oid) as Proof), pack })}\n`).join(''));
        const said = await ports.graphql('mutation($i:UpdateRefsInput!){updateRefs(input:$i){clientMutationId}}',
          { i: { repositoryId: id, refUpdates: some.map(t => ({ name: `refs/heads/${t.name}`, beforeOid: t.oid, afterOid: ZERO, force: false })) } });
        if (said.errors || !said.data) { row.refused += some.length; continue; }
        for (const t of some) { deleted.add(t.name); gone.push({ ...t, pack }); row.no_pull.deleted++; delete next[`${t.name} ${t.oid}`]; }
      }
    }
  } catch (error) { row.incident = (error as Error).message; }
  writeFileSync(seenFile, JSON.stringify(next));
  writeFileSync(trustFile, JSON.stringify({ at: today.length ? trust.at : at, right, deleted: wrong.length ? [] : [...today, ...gone] } satisfies Trust));
  row.states.deleted = deleted.size;
  row.states.to_rescue += kept.size;
  unowned.push(...go.filter(b => !deleted.has(b) && !kept.has(b))); // over today's limit, refused, or in use again: tomorrow's pass looks again
  const stay = [...new Set(unowned)].filter(b => !deleted.has(b));
  row.states.unowned = stay.length;
  writeFileSync(join(directory, 'forge-branches-unowned.json'), `${JSON.stringify({ at: new Date(ports.now()).toISOString(), repo: slug, names: stay.sort().map(b => ({ name: b, oid: branches.get(b) })) })}\n`);
  return row;
}

/** `name commit` → [first seen, last judged] */
type Seen = Record<string, [number, number]>;
function readSeen(file: string): Seen {
  try { const read = JSON.parse(readFileSync(file, 'utf8')) as unknown; return read && typeof read === 'object' ? read as Seen : {}; } catch { return {}; } // lost: everything waits its days again
}

/** When the last deletions were made, whether a day before them was right, and what they were. */
interface Trust { at: number; right: boolean; deleted: { name: string; oid: string; pack?: string }[] }
function readTrust(file: string): Trust {
  try { const read = JSON.parse(readFileSync(file, 'utf8')) as Trust; if (Array.isArray(read.deleted)) return read; } catch { /* no first day yet, or lost: the small limit */ }
  return { at: 0, right: false, deleted: [] };
}

/** No file = nobody owns one yet. A file that cannot be read stops the pass: its branches would be deleted. */
export function readOwners(directory: string): Record<string, string> {
  let text: string;
  try { text = readFileSync(join(directory, 'forge-branch-owners.json'), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  return JSON.parse(text) as Record<string, string>;
}

export function liveForgePorts(policy: GitHygienePolicy, repo: string, directory: string): ForgePorts {
  const run = promisify(execFile), o = { cwd: repo, timeout: policy.transport.host_timeout_ms, maxBuffer: policy.transport.max_output_bytes, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } };
  return {
    tips: async () => (await run('git', ['ls-remote', 'origin'], o)).stdout,
    used: async () => (await run('git', ['worktree', 'list', '--porcelain'], o)).stdout.split('\n').flatMap(l => l.startsWith('branch refs/heads/') ? [l.slice('branch refs/heads/'.length)] : []),
    async graphql(query, variables) {
      // `gh` leaves with 1 when the answer has errors; the answer itself says which
      const folder = mkdtempSync(join(tmpdir(), 'forge-ask-')), file = join(folder, 'ask.json');
      try {
        writeFileSync(file, JSON.stringify({ query, variables }));
        const said = await runGhCliWithResultAsync(['api', '--hostname', policy.fetch.forge_host, 'graphql', '--input', file], { cwd: repo, timeoutMs: policy.transport.host_timeout_ms, singleAttempt: true });
        return JSON.parse(said.stdout.toString('utf8'));
      } catch { return {}; } finally { rmSync(folder, { recursive: true, force: true }); }
    },
    owners: () => readOwners(directory),
    own: more => {
      const path = join(directory, 'forge-branch-owners.json'), next = { ...more, ...readOwners(directory) };
      writeFileSync(`${path}.${process.pid}`, `${JSON.stringify(next, null, 1)}\n`); renameSync(`${path}.${process.pid}`, path);
    },
    prove: proveInRepo(repo, policy.forge_branches.sensitive, policy.transport.host_timeout_ms),
    save: (name, main, oids) => saveInPack(repo, directory, name, main, oids, policy.transport.host_timeout_ms),
    now: Date.now,
  };
}
