import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { appendDatedLedger } from '../audit-ledger/dated.js';
import { homedir, hostname, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { hqLocalHostName } from '../../hq/hq.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { pulseProbeHosts, resourceFacts } from '../resource-facts/index.js';
import { cleanForgeBranches, liveForgePorts } from './forge-branches.js';
import { openPullArgs, type GitHygienePolicy, type HygieneRow, type OpenPull } from './host.js';

const exec = promisify(execFile);

/** A policy that does not keep these is refused: rescued work, what an audit reads, what a capsule fleet brought in, and names a person gave. */
const NEVER = ['refs/op-keep/', 'refs/op-audit/', 'refs/op-capfleet/', 'refs/salvage/', 'refs/heads/salvage/', 'refs/tags/'];

export function loadGitHygienePolicy(): GitHygienePolicy {
  const policy = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/git-hygiene.yaml'), 'utf8')) as GitHygienePolicy;
  const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
  if (!policy.fetch.base_refs.length || !policy.fetch.base_refs.every(ref => /^refs\/heads\/[\w./-]+$/u.test(ref))
    || policy.fetch.prune !== true || policy.fetch.tag_opt !== '--no-tags'
    || !policy.fetch.open_pr_prefix.startsWith('refs/elanous/') || !policy.gate_refs.prefix.startsWith('refs/elanous/')
    || !policy.cut_turn_refs?.prefix?.startsWith('refs/elanous/')
    || policy.fetch.open_pr_prefix === policy.gate_refs.prefix
    || policy.cut_turn_refs.prefix === policy.fetch.open_pr_prefix || policy.cut_turn_refs.prefix === policy.gate_refs.prefix
    || !positive(policy.gate_refs.ttl_days) || !positive(policy.cut_turn_refs.ttl_days) || typeof policy.cut_turn_refs.delete !== 'boolean'
    || !positive(policy.deletion?.min_age_days) || !positive(policy.deletion.max_per_run) || !positive(policy.deletion.first_run)
    || !positive(policy.deletion.every_hours) || !positive(policy.deletion.retry_hours) || !(policy.deletion.from_hour_kst >= 0 && policy.deletion.from_hour_kst < 24)
    || !policy.deletion.scratch_prefixes?.every(prefix => /^refs\/(?!heads\/|remotes\/|tags\/|stash|pull\/|op-keep\/|op-audit\/|op-capfleet\/|salvage\/)[\w.-]+\/(?:[\w.-]+\/)*$/u.test(prefix))
    || !NEVER.every(prefix => policy.deletion.keep_prefixes?.includes(prefix)) || !/^refs\/pull\//u.test(policy.deletion.permanent_refs) || !Object.values(policy.transport).every(positive)
    || typeof policy.forge_branches?.delete !== 'boolean' || typeof policy.forge_branches.keep !== 'string' || !policy.forge_branches.keep || typeof policy.forge_branches.keep_said !== 'string' || !policy.forge_branches.keep_said || typeof policy.forge_branches.sensitive !== 'string' || !policy.forge_branches.sensitive
    || ![policy.forge_branches.ended_days, policy.forge_branches.first_run, policy.forge_branches.max_per_run, policy.forge_branches.batch, policy.forge_branches.min_quota, policy.forge_branches.min_branches, policy.forge_branches.judge_per_run].every(positive)
    || !Object.values(policy.repos).every(spec => positive(spec.ref_budget) && typeof spec.open_prs === 'boolean'
      && (!spec.forge_repo || /^[\w.-]+\/[\w.-]+$/u.test(spec.forge_repo))
      && spec.paths.every(path => path.length > 0 && !path.startsWith('/') && !path.split('/').some(segment => segment === '..' || segment === '.')))
    || !policy.pack_refs || !positive(policy.pack_refs.loose_threshold)) {
    throw new Error('Invalid Git ref hygiene policy');
  }
  return policy;
}

/** The whole program each host runs on stdin: host.ts imports nothing of ours, and one call. A line for each repository, as soon as it is done,
 *  and `[]` when all is said: without it a host that has no repository is as silent as one whose program never ran. */
export function gitHygieneProgram(policy: GitHygienePolicy, nowMs: number, inventory: Record<string, OpenPull[]>, pullHeads: readonly string[] = [], done: readonly string[] = []): string {
  return readFileSync(join(import.meta.dir, 'host.ts'), 'utf8')
    + `\nconst began = Date.now();\nconvergeGitHost(${JSON.stringify(policy)}, ${nowMs}, undefined, ${JSON.stringify(inventory)}, false, ${JSON.stringify(pullHeads)}, { done: ${JSON.stringify(done)}, until: began + ${policy.transport.host_timeout_ms / 2}, each: row => console.log(JSON.stringify(row)) });\nconsole.log('[]');\n`;
}

/** What the host said until it ended or was cut off, and why it did not end by itself. */
export function runHost(host: string, local: boolean, source: string, policy: GitHygienePolicy): Promise<{ rows: HygieneRow[]; cut?: string }> {
  if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(host)) throw new Error('Invalid host alias');
  const args = local ? ['run', '-']
    : ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${policy.transport.connect_timeout_sec}`, '--', host, 'bun run -'];
  return new Promise(done => {
    const child = execFile(local ? process.execPath : 'ssh', args,
      { timeout: policy.transport.host_timeout_ms, maxBuffer: policy.transport.max_output_bytes }, (error, stdout) => {
        const rows: HygieneRow[] = [];
        let bad = false, ended = false;
        for (const line of stdout.split('\n').filter(Boolean)) try {
          const said = JSON.parse(line) as HygieneRow | [];
          if (Array.isArray(said)) ended = true; else rows.push(said);
        } catch { bad = true; } // the last line of a cut one
        // ssh answers our own SIGTERM with 255: «killed» says that it was the time limit, not the way there.
        if (error) done({ rows, cut: error.killed ? `Host was cut off after ${policy.transport.host_timeout_ms / 1000} s` : `Host command failed (${error.code ?? error.signal})` });
        else done({ rows, ...(bad ? { cut: 'Host returned invalid Git hygiene results' } : ended ? {} : { cut: 'Host ended without saying that it was done' }) });
      });
    child.stdin?.on('error', () => { /* Exec callback reports a failed child. */ });
    child.stdin?.end(source);
  });
}

/** One pass a day, not before the policy's hour (KST has no summer time). */
export function hygieneDue(last: number, now: number, rule: Pick<GitHygienePolicy['deletion'], 'every_hours' | 'from_hour_kst'>): boolean {
  const kstHour = new Date(now + 9 * 3_600_000).getUTCHours();
  return kstHour >= rule.from_hour_kst && !(now - last < rule.every_hours * 3_600_000 && last <= now);
}

export const hqBusy = (load: number, policy: GitHygienePolicy): boolean => load > policy.transport.hq_max_load;
/** Which repositories of a host are done, since a pass there was cut off: the next try of the same day leaves them out. */
type Finished = Record<string, { at: number; repos: string[] }>;
const finishedToday = (row: Finished[string] | undefined, now: number, everyHours: number): string[] => row && now - row.at < everyHours * 3_600_000 ? row.repos : [];

/** One pass on each host. What a host finished before it was cut off is kept in a file, and its next pass of the day leaves that out. */
export async function passEachHost(hosts: readonly string[], directory: string, at: Date, everyHours: number,
  run: (host: string, done: readonly string[]) => Promise<{ rows: HygieneRow[]; cut?: string }>, mark: (host: string, ok: boolean) => void) {
  const doneFile = join(directory, 'git-ref-hygiene.done.json');
  let finished: Finished = {};
  try { finished = JSON.parse(readFileSync(doneFile, 'utf8')) as Finished; } catch { /* nothing is half done */ }
  return Promise.all(hosts.map(async host => {
    try {
      const before = finishedToday(finished[host], at.getTime(), everyHours);
      const { rows, cut } = await run(host, before);
      const ok = !cut && rows.every(row => row.status !== 'error');
      mark(host, ok);
      const repos = [...before, ...rows.filter(row => row.status !== 'error').map(row => row.repo)];
      if (ok || !repos.length) delete finished[host]; else finished[host] = { at: before.length ? finished[host]!.at : at.getTime(), repos };
      writeFileSync(doneFile, JSON.stringify(finished));
      const said = rows.map(row => ({ ...row, at: at.toISOString(), host, event: row.incident ? 'git-ref-hygiene-incident' : 'git-ref-hygiene' }));
      return cut ? [...said, { at: at.toISOString(), host, event: 'git-ref-hygiene-incident', status: 'error', incident: cut, git_refs_over_budget: null }] : said;
    } catch (error) {
      return [{ at: at.toISOString(), host, event: 'git-ref-hygiene-incident', status: 'error',
        incident: (error as Error).message, git_refs_over_budget: null }];
    }
  }));
}

/** Ledger row: how many, not which — the names are in each repository's own way-back file. Every pass wrote thousands of names (767 MB by 12-20). */
const counted = (row: object): object => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]));

// Observe counts and timings in the ledger. Policy, current PR heads, and worktree
// state determine eligibility. Skips and failures are recorded as incidents for the
// operator, and the next heartbeat retries from newly measured repository state.
export async function liveGitHygiene() {
  const stateRoot = elanousStateRoot();
  // By real path: the HQ's ~/.elanous is a link to its state folder. Compared as text, the HQ was «isolated» and no pass ran after 12-20.
  if (!sameInstanceRoot(stateRoot, prodInstanceRoot())) return { status: 'isolated' };
  const policy = loadGitHygienePolicy();
  const at = new Date();
  const directory = join(stateRoot, 'loop-agents', 'guardian');
  const lastFile = join(directory, 'git-ref-hygiene.last');
  let last: Record<string, number> = {};
  try { const read = JSON.parse(readFileSync(lastFile, 'utf8')) as unknown; if (read && typeof read === 'object') last = read as Record<string, number>; } catch { /* first pass */ }
  const due = (key: string) => hygieneDue(Number(last[key]) || 0, at.getTime(), policy.deletion);
  // Each host has its own clock: one that failed is asked again in `retry_hours`, and does not wait for tomorrow.
  const mark = (keys: readonly string[], ok: boolean) => {
    for (const key of keys) last[key] = at.getTime() - (ok ? 0 : Math.max(0, policy.deletion.every_hours - policy.deletion.retry_hours) * 3_600_000);
    writeFileSync(lastFile, JSON.stringify(last));
  };
  const facts = resourceFacts().hosts;
  const local = hqLocalHostName() || hostname().split('.')[0]!.toLowerCase();
  // A busy HQ does no pass of its own; it stays due, and the next heartbeat asks again. The other hosts work for themselves.
  const load = loadavg()[0]!, busy = hqBusy(load, policy);
  const hosts = [...new Set([local, ...pulseProbeHosts(facts)])].filter(due).filter(host => !busy || host !== local);
  const forgeRepos = Object.values(policy.repos).flatMap(spec => spec.forge_repo && due(`forge:${spec.forge_repo}`) ? [{ slug: spec.forge_repo, repo: resolve(homedir(), spec.paths[0]!) }] : []);
  if (!hosts.length && !forgeRepos.length) return busy && due(local) ? { status: 'busy', load } : { status: 'not-due' };
  mkdirSync(directory, { recursive: true });
  mark([...hosts, ...forgeRepos.map(f => `forge:${f.slug}`)], false); // a pass that dies midway is a failed one
  // Read the canonical PR inventory once at HQ so mirror-backed workers need no forge credentials.
  const forges = [...new Set(Object.values(policy.repos).flatMap(spec => spec.forge_repo ? [spec.forge_repo] : []))];
  const inventory: Record<string, OpenPull[]> = {};
  await Promise.all(forges.map(async slug => {
    try {
      const { stdout } = await exec('gh', openPullArgs(policy.fetch.forge_host, slug), {
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
        timeout: policy.transport.command_timeout_ms,
        maxBuffer: policy.transport.max_output_bytes,
      });
      inventory[slug] = (JSON.parse(stdout) as OpenPull[][]).flat();
    } catch {
      // A host with its own forge credentials may still reconcile this repository.
      debug.log('guardian.git-hygiene', 'pr-inventory-unavailable', { slug }, { level: 'warn' });
    }
  }));
  // The commits the forge keeps for good, for the hosts that cannot ask it. No answer: there only names whose commit another name holds go.
  let pullHeads: string[] = [];
  const hq = policy.repos.repo_root;
  if (hq && hosts.length) try {
    const { stdout } = await exec('git', ['ls-remote', '--refs', 'origin', policy.deletion.permanent_refs], { cwd: resolve(homedir(), hq.paths[0]!), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: policy.transport.command_timeout_ms, maxBuffer: policy.transport.max_output_bytes });
    pullHeads = [...new Set(stdout.split('\n').flatMap(line => line ? [line.split('\t')[0]!] : []))];
  } catch { debug.log('guardian.git-hygiene', 'pull-heads-unavailable', {}, { level: 'warn' }); }
  const results = await passEachHost(hosts, directory, at, policy.deletion.every_hours,
    (host, done) => runHost(host, host === local, gitHygieneProgram(policy, at.getTime(), inventory, pullHeads, done), policy), (host, ok) => mark([host], ok));
  const forgeRows = await Promise.all(forgeRepos.map(async ({ slug, repo }) => {
    try {
      const row = await cleanForgeBranches(slug, policy.forge_branches, directory, liveForgePorts(policy, repo, directory));
      mark([`forge:${slug}`], !row.incident);
      return row;
    } catch (error) { return { event: 'forge-branches', repo: slug, incident: (error as Error).message }; }
  }));
  if (forgeRows.length) appendDatedLedger(join(directory, 'git-ref-hygiene.jsonl'), forgeRows.map(row => `${JSON.stringify({ at: at.toISOString(), ...row })}\n`).join(''));
  const rows = results.flat();
  if (rows.length) appendDatedLedger(join(directory, 'git-ref-hygiene.jsonl'), rows.map(row => JSON.stringify(counted(row)) + '\n').join(''));
  const summary = {
    hosts: hosts.length,
    forge_branches: forgeRows,
    repositories: rows.filter(row => 'repo' in row).length,
    incidents: rows.filter(row => row.event === 'git-ref-hygiene-incident').length,
    git_refs_over_budget: rows.some(row => row.git_refs_over_budget !== null)
      ? rows.reduce((sum, row) => sum + (row.git_refs_over_budget ?? 0), 0) : null,
  };
  debug.log('guardian.git-hygiene', 'tick', summary);
  return summary;
}
