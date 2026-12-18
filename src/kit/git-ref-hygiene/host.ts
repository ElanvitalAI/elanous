// Runs on the host that owns the Git common directory. Keep this module
// dependency-free so the heartbeat can send the same code to remote hosts.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface GitHygienePolicy {
  fetch: { prune: boolean; tag_opt: string; base_refs: string[]; open_pr_heads: string; open_pr_destination: string; open_pr_prefix: string; forge_host: string };
  gate_refs: { prefix: string; ttl_days: number };
  transport: { command_timeout_ms: number; host_timeout_ms: number; connect_timeout_sec: number; max_output_bytes: number };
  repos: Record<string, { paths: string[]; open_prs: boolean; allow_no_remote?: boolean; forge_repo?: string; ref_budget: number }>;
}

interface Ref { name: string; oid: string; symbolic: boolean }
interface Age { oid: string; since: number }
export interface OpenPull { number: number; head: { ref: string; repo?: { full_name: string } } }

export function openPullArgs(host: string, slug: string): string[] {
  return ['api', '--hostname', host, '--paginate', '--slurp', `repos/${slug}/pulls?state=open`];
}
export interface HygieneRow {
  role: string;
  repo: string;
  status: 'ok' | 'skipped' | 'error';
  incident?: string;
  kept?: Array<{ reason: 'kept-unpushed'; branch: string; tip: string }>;
  refs_before: number | null;
  refs_after: number | null;
  fetch_ms: number | null;
  git_refs_over_budget: number | null;
}

const lines = (out: string) => out.trim().split('\n').filter(Boolean);
const DAY_MS = 24 * 60 * 60 * 1000;

function repositorySlug(url: string, host: string): string | undefined {
  const ssh = url.match(/^[^@]+@([^:]+):(.+)$/u);
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if ((ssh?.[1] ?? parsed?.hostname) !== host) return;
  const slug = (ssh?.[2] ?? parsed!.pathname).replace(/^\//u, '').replace(/\.git\/?$/u, '').replace(/\/$/u, '');
  if (!/^[\w.-]+\/[\w.-]+$/u.test(slug)) throw new Error('Invalid forge repository name');
  return slug;
}

export function convergeGitHost(policy: GitHygienePolicy, now: number, home = homedir(), openPulls: Record<string, OpenPull[]> = {}): HygieneRow[] {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GH_PROMPT_DISABLED: '1' });
  const seen = new Set<string>();
  const pulls = new Map(Object.entries(openPulls));
  return Object.entries(policy.repos).flatMap(([role, spec]) => spec.paths.flatMap(path => {
    const repo = resolve(home, path);
    if (!existsSync(repo)) return [];
    const row: HygieneRow = { role, repo, status: 'ok', refs_before: null, refs_after: null, fetch_ms: null, git_refs_over_budget: null };
    function run(command: string, args: string[], input?: string, missing = false): string {
      const result = spawnSync(command, args, { cwd: repo, input, env, encoding: 'utf8',
        timeout: policy.transport.command_timeout_ms, maxBuffer: policy.transport.max_output_bytes });
      if (result.status === 0 || (missing && result.status === 1)) return result.stdout;
      // Git and gh error output can contain credential-bearing remote URLs.
      throw new Error(`${command} ${args[0]} failed (${(result.error as NodeJS.ErrnoException | undefined)?.code ?? result.status ?? result.signal})`);
    }
    const git = (args: string[], input?: string, missing = false) => run('git', args, input, missing);
    const refs = (): Ref[] => lines(git(['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)']))
      .map(line => { const [name, oid, symbolic] = line.split('\t'); return { name: name!, oid: oid!, symbolic: Boolean(symbolic) }; });
    function skip(reason: string): HygieneRow[] {
      row.status = 'skipped';
      row.incident = reason;
      return [row];
    }
    try {
      const common = realpathSync(git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
      const bare = git(['rev-parse', '--is-bare-repository']).trim() === 'true';
      const root = bare ? common : realpathSync(git(['rev-parse', '--show-toplevel']).trim());
      if (realpathSync(repo) !== root) throw new Error('Policy path is not a repository root');
      if (seen.has(common)) return [];
      seen.add(common);
      const before = refs();
      row.refs_before = row.refs_after = before.length;

      const remotes = lines(git(['remote']));
      if (!remotes.length && !spec.allow_no_remote) return skip('no-configured-remote');
      const upstream = new Map<string, string>();
      const fetchConfig = new Map<string, string[]>();
      const base = new Set(policy.fetch.base_refs);
      for (const remote of remotes) {
        const slug = repositorySlug(git(['config', '--get', `remote.${remote}.url`]).trim(), policy.fetch.forge_host) ?? spec.forge_repo;
        const mappings = new Map([...base].map(ref => [ref, `refs/remotes/${remote}/${ref.slice('refs/heads/'.length)}`]));
        if (spec.open_prs && slug) {
          if (!pulls.has(slug)) pulls.set(slug, JSON.parse(run('gh', openPullArgs(policy.fetch.forge_host, slug))).flat());
          for (const pr of pulls.get(slug)!) {
            if (pr.head.repo?.full_name.toLowerCase() === slug.toLowerCase()) {
              mappings.set(`refs/heads/${pr.head.ref}`, `refs/remotes/${remote}/${pr.head.ref}`);
            } else {
              // A fork's head is available in the base repository by pull number.
              mappings.set(policy.fetch.open_pr_heads.replace('{number}', String(pr.number)),
                `${policy.fetch.open_pr_prefix}${remote}/${policy.fetch.open_pr_destination.replace('{number}', String(pr.number))}`);
            }
          }
        }
        const advertised = lines(git(['ls-remote', '--refs', '--', remote, ...mappings.keys()]))
          .map(line => line.split('\t') as [string, string])
          .filter(([, source]) => mappings.has(source));
        if (!advertised.some(([, source]) => base.has(source))) throw new Error('Remote is missing its configured base ref');
        fetchConfig.set(remote, advertised.map(([, source]) => `+${source}:${mappings.get(source)!}`).sort());
        const started = performance.now();
        // Fetch objects for the reachability check without touching refs, the worktree, or FETCH_HEAD.
        try {
          git(['-c', 'fetch.writeCommitGraph=false', 'fetch', '--no-tags', '--no-prune', '--no-prune-tags',
            '--no-write-fetch-head', '--no-auto-maintenance', '--refmap=', '--', remote, ...new Set(advertised.map(([oid]) => oid))]);
        } finally {
          row.fetch_ms = (row.fetch_ms ?? 0) + Math.round(performance.now() - started);
        }
        for (const [oid, source] of advertised) upstream.set(mappings.get(source)!, oid);
      }

      const published = remotes.length ? [...new Set(upstream.values())]
        : before.filter(ref => base.has(ref.name)).map(ref => ref.oid);
      const mergedHeads = new Set(published.length
        ? lines(git(['for-each-ref', '--format=%(refname)%09%(objectname)',
          ...published.map(oid => `--merged=${oid}`), 'refs/heads/']))
        : []);

      const ageFile = join(common, 'elanous-git-hygiene-ages.json');
      const ages: Record<string, Age> = existsSync(ageFile) ? JSON.parse(readFileSync(ageFile, 'utf8')) : {};
      const nextAges: Record<string, Age> = {};
      const protectedHeads = new Set<string>();
      const deletions: Ref[] = [];
      const updates: string[] = [];
      const old = new Map(before.map(ref => [ref.name, ref]));
      for (const ref of before) {
        if (ref.name.startsWith('refs/heads/') && !mergedHeads.has(`${ref.name}\t${ref.oid}`)) {
          // A merged packed alias can share this loose file even when no worktree checks it out.
          protectedHeads.add(ref.name.toLowerCase());
          (row.kept ??= []).push({ reason: 'kept-unpushed', branch: ref.name.slice('refs/heads/'.length), tip: ref.oid });
          continue;
        }
        if (base.has(ref.name)) continue;
        if (ref.symbolic) continue; // Keep remote HEAD aliases and never dereference a symbolic ref during deletion.
        if (ref.name.startsWith(policy.gate_refs.prefix)) {
          const loose = join(common, ref.name);
          const observed = ages[ref.name];
          const since = existsSync(loose) ? statSync(loose).mtimeMs : observed?.oid === ref.oid ? observed.since : now;
          if (now - since <= policy.gate_refs.ttl_days * DAY_MS) {
            nextAges[ref.name] = { oid: ref.oid, since };
            continue;
          }
        } else if (upstream.has(ref.name) || !(ref.name.startsWith(policy.fetch.open_pr_prefix) || /^refs\/(?:heads|remotes|tags)\//u.test(ref.name))) continue;
        deletions.push(ref);
      }
      for (const [name, oid] of upstream) {
        const previous = old.get(name);
        if (previous?.symbolic) throw new Error('Configured fetch destination is a symbolic ref');
        if (!previous) updates.push(`create ${name} ${oid}`);
        else if (previous.oid !== oid) updates.push(`update ${name} ${oid} ${previous.oid}`);
      }

      const set = (key: string, values: string[]) => {
        const current = git(['config', '--local', '--null', '--get-all', key], undefined, true).split('\0').slice(0, -1);
        if (JSON.stringify(current) === JSON.stringify(values)) return;
        git(['config', '--local', '--replace-all', key, values[0]!]);
        for (const value of values.slice(1)) git(['config', '--local', '--add', key, value]);
      };
      set('fetch.prune', [String(policy.fetch.prune)]);
      set('fetch.pruneTags', ['false']);
      for (const [remote, refspecs] of fetchConfig) {
        set(`remote.${remote}.tagOpt`, [policy.fetch.tag_opt]);
        set(`remote.${remote}.prune`, [String(policy.fetch.prune)]);
        set(`remote.${remote}.pruneTags`, ['false']);
        set(`remote.${remote}.fetch`, refspecs);
      }
      if (deletions.some(ref => ref.name.startsWith('refs/heads/'))) {
        // Take the checkout snapshot just before applying the ref transaction.
        const worktreeFields = git(['worktree', 'list', '--porcelain', '-z']).split('\0');
        // WORKTREE-REF-DELETE-GUARD (12-15 KST): compared case-folded. On a case-insensitive filesystem (APFS · NTFS default) a branch
        // `OP/x` written into an existing `op/` directory is packed as `refs/heads/op/x`; deleting that name unlinks the checkout's own
        // loose file and reflog too (mshq 23 · msb1 134 · minim5 24 · minih 4 worktrees went unborn). Folding only keeps more refs.
        for (const field of worktreeFields) {
          if (field.startsWith('branch ')) protectedHeads.add(field.slice('branch '.length).toLowerCase());
        }
        // Preserve the default HEAD of a bare repository as well.
        if (bare) protectedHeads.add(git(['symbolic-ref', '-q', 'HEAD'], undefined, true).trim().toLowerCase());
      }
      for (const ref of deletions) {
        if (!protectedHeads.has(ref.name.toLowerCase())) updates.push(`delete ${ref.name} ${ref.oid}`);
      }
      if (updates.length) git(['update-ref', '--no-deref', '--stdin'], updates.join('\n') + '\n');
      row.refs_after = refs().length;
      if (JSON.stringify(ages) !== JSON.stringify(nextAges)) {
        const tmp = `${ageFile}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(nextAges));
        renameSync(tmp, ageFile);
      }
    } catch (error) {
      row.status = 'error';
      row.incident = (error as Error).message;
      try { row.refs_after = refs().length; } catch { row.refs_after = null; }
    } finally {
      if (row.refs_after !== null) row.git_refs_over_budget = Math.max(0, row.refs_after - spec.ref_budget);
    }
    return [row];
  }));
}
