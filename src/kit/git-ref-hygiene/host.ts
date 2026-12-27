// Runs on the host that owns the Git common directory. Keep this module
// dependency-free so the heartbeat can send the same code to remote hosts.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface GitHygienePolicy {
  fetch: { prune: boolean; tag_opt: string; base_refs: string[]; open_pr_heads: string; open_pr_destination: string; open_pr_prefix: string; forge_host: string };
  gate_refs: { prefix: string; ttl_days: number };
  cut_turn_refs: { prefix: string; ttl_days: number; delete: boolean };
  /** A name goes only when it is this old, its commit is in a place the forge never deletes, and the pass is under its limit. */
  deletion: { min_age_days: number; first_run: number; max_per_run: number; every_hours: number; retry_hours: number; from_hour_kst: number; keep_prefixes: string[]; scratch_prefixes: string[]; permanent_refs: string };
  forge_branches: import('./forge-branches.js').ForgeBranchRule;
  transport: { command_timeout_ms: number; host_timeout_ms: number; connect_timeout_sec: number; max_output_bytes: number; hq_max_load: number };
  pack_refs?: { loose_threshold: number };
  repos: Record<string, { paths: string[]; open_prs: boolean; allow_no_remote?: boolean; forge_repo?: string; ref_budget: number }>;
}

interface Ref { name: string; oid: string; symbolic: boolean }
interface Age { oid: string; since: number }
export interface OpenPull { number: number; head: { ref: string; repo?: { full_name: string } } }

export function openPullArgs(host: string, slug: string): string[] {
  return ['api', '--hostname', host, '--paginate', '--slurp', `repos/${slug}/pulls?state=open`];
}
export interface ExpiredCutTurnRef {
  name: string;
  oid: string;
  unmerged: boolean | 'unknown';
  error?: string;
}
export interface HygieneRow {
  role: string;
  repo: string;
  status: 'ok' | 'skipped' | 'error';
  incident?: string;
  kept?: Array<{ reason: 'kept-unpushed'; branch: string; tip: string }>;
  expired_cut_turn?: ExpiredCutTurnRef[];
  refs_before: number | null;
  refs_after: number | null;
  loose_refs_before?: number | null;
  loose_refs_after?: number | null;
  packed_refs?: boolean;
  fetch_ms: number | null;
  git_refs_over_budget: number | null;
  /** names this pass deleted (or, when only looking, would delete) · names left because the forge does not hold their commit */
  deleted?: string[];
  unconfirmed?: number;
  /** how many names a day may go now · commits of earlier deletions that the forge does not hold any more: this pass deletes nothing */
  limit?: number;
  wrong?: string[];
}

const lines = (out: string) => out.trim().split('\n').filter(Boolean);
const DAY_MS = 24 * 60 * 60 * 1000;

function countLooseRefs(commonGitDir: string): number {
  const refsDir = join(commonGitDir, 'refs');
  if (!existsSync(refsDir)) return 0;
  let count = 0;
  const stack = [refsDir];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
      else if (entry.isFile() && !entry.name.endsWith('.lock')) count++;
    }
  }
  return count;
}

function repositorySlug(url: string, host: string): string | undefined {
  const ssh = url.match(/^[^@]+@([^:]+):(.+)$/u);
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if ((ssh?.[1] ?? parsed?.hostname) !== host) return;
  const slug = (ssh?.[2] ?? parsed!.pathname).replace(/^\//u, '').replace(/\.git\/?$/u, '').replace(/\/$/u, '');
  if (!/^[\w.-]+\/[\w.-]+$/u.test(slug)) throw new Error('Invalid forge repository name');
  return slug;
}

/** Where a pass picks up: repositories an earlier try finished today, when to begin no other one, and each row as soon as it is there. */
export interface PickUp { done?: readonly string[]; until?: number; each?: (row: HygieneRow) => void }

export function convergeGitHost(policy: GitHygienePolicy, now: number, home = homedir(), openPulls: Record<string, OpenPull[]> = {}, look = false,
  /** the forge's refs/pull/N/head commits, read once at the HQ: a gate's mirror has no forge remote to ask */ pullHeads: readonly string[] = [], pickUp: PickUp = {}): HygieneRow[] {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GH_PROMPT_DISABLED: '1' });
  const seen = new Set<string>();
  const pulls = new Map(Object.entries(openPulls));
  const converge = (role: string, spec: GitHygienePolicy['repos'][string], repo: string): HygieneRow[] => {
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
      // The HQ's shared repo.git says bare=false and still has no checkout of its own: every pass there ended in «rev-parse failed (128)».
      const bare = git(['rev-parse', '--is-inside-work-tree']).trim() !== 'true';
      const root = bare ? common : realpathSync(git(['rev-parse', '--show-toplevel']).trim());
      if (realpathSync(repo) !== root) throw new Error('Policy path is not a repository root');
      if (seen.has(common)) return [];
      seen.add(common);
      const before = refs();
      row.refs_before = row.refs_after = before.length;
      row.loose_refs_before = row.loose_refs_after = countLooseRefs(common);
      row.packed_refs = false;

      const remotes = lines(git(['remote'])).filter(remote => git(['config', '--get', `remote.${remote}.url`], undefined, true).trim()); // a section without an address (msb1, 12-24) is none
      if (!remotes.length && !spec.allow_no_remote) return skip('no-configured-remote');
      // Before anything slow: a repository whose main line is gone gets it back even when the rest is cut off.
      /** One value, one write: git puts the whole file in place at once, so a pass that is cut off leaves the old value or the new one. */
      const set = (key: string, value: string) => {
        if (look || git(['config', '--local', '--null', '--get-all', key], undefined, true) === `${value}\0`) return;
        git(['config', '--local', '--replace-all', key, value]);
      };
      set('fetch.prune', String(policy.fetch.prune));
      set('fetch.pruneTags', 'false');
      for (const remote of remotes) {
        set(`remote.${remote}.tagOpt`, policy.fetch.tag_opt);
        set(`remote.${remote}.prune`, String(policy.fetch.prune));
        set(`remote.${remote}.pruneTags`, 'false');
        // Main alone, as hq/seats.ts gives the HQ. It was one line and one write for each open pull request: on 12-24 the HQ pass was cut off
        // at line 452 of 1,019, in the order of the alphabet, and main's line was not there yet. This pass brings the open ones itself.
        const base = policy.fetch.base_refs[0]!;
        set(`remote.${remote}.fetch`, `+${base}:refs/remotes/${remote}/${base.slice('refs/heads/'.length)}`);
      }
      const upstream = new Map<string, string>();
      const base = new Set(policy.fetch.base_refs);
      const forge: string[] = []; // the remotes that really are the forge: only what they hold counts as kept
      for (const remote of remotes) {
        const onForge = repositorySlug(git(['config', '--get', `remote.${remote}.url`]).trim(), policy.fetch.forge_host);
        if (onForge) forge.push(remote);
        const slug = onForge ?? spec.forge_repo;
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
        // By family, then picked here: git compares every name with every pattern, and 400 open pull requests against 60,000 names took 34 seconds (12-24).
        const families = ['refs/heads/*', ...[...mappings.keys()].some(source => !source.startsWith('refs/heads/')) ? [policy.fetch.open_pr_heads.replace('{number}', '*')] : []];
        const advertised = lines(git(['ls-remote', '--refs', '--', remote, ...families]))
          .map(line => line.split('\t') as [string, string])
          .filter(([, source]) => mappings.has(source));
        if (!advertised.some(([, source]) => base.has(source))) throw new Error('Remote is missing its configured base ref');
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
      const expiredCutTurn: ExpiredCutTurnRef[] = [];
      let deletions: Ref[] = [];
      /** how long this name has pointed at this commit: its loose file's last write, or since a pass first saw it packed */
      const since = (ref: Ref): number => {
        const loose = join(common, ref.name); const observed = ages[ref.name];
        return existsSync(loose) ? statSync(loose).mtimeMs : observed?.oid === ref.oid ? observed.since : now;
      };
      const updates: string[] = [];
      const wayBack: Array<{ name: string; oid: string }> = [];
      /** the branch a remote tracking name follows, by its name on the remote */
      const tracked = (name: string): string => {
        const remote = remotes.find(r => name.startsWith(`refs/remotes/${r}/`));
        return remote ? `refs/heads/${name.slice(`refs/remotes/${remote}/`.length)}` : name;
      };
      let permanent: Set<string> | undefined;
      const pullTips = (): Set<string> => permanent ??= new Set(forge.flatMap(remote =>
        lines(git(['ls-remote', '--refs', '--', remote, policy.deletion.permanent_refs])).map(line => line.split('\t')[0]!)));
      /** «Merged into an open pull request» is not enough: that branch can be deleted tomorrow. The forge's main history and its own
       *  pull-request refs stay for good, so the commit can always be fetched again. No forge remote = nothing is confirmed. */
      const forgeTips = (): ReadonlySet<string> => forge.length ? pullTips() : new Set(pullHeads);
      const mainTips = (): string[] => forge.flatMap(remote => [...base].flatMap(ref => upstream.get(`refs/remotes/${remote}/${ref.slice('refs/heads/'.length)}`) ?? []));
      const forgeKeeps = (refs: readonly Ref[]): Set<string> => {
        if (!forge.length || !refs.length) return new Set();
        const bases = mainTips();
        const inMain = new Set(bases.length ? lines(git(['for-each-ref', '--format=%(refname)', ...bases.map(oid => `--merged=${oid}`)])) : []);
        return new Set(refs.filter(ref => inMain.has(ref.name) || pullTips().has(ref.oid)).map(ref => ref.name));
      };
      const ownLifetime = (ref: { name: string }) => ref.name.startsWith(policy.gate_refs.prefix); // the gate's scratch names
      const temporary = (ref: Ref) => [policy.gate_refs.prefix, policy.cut_turn_refs.prefix, policy.fetch.open_pr_prefix, ...policy.deletion.scratch_prefixes].some(prefix => ref.name.startsWith(prefix));
      /** Scratch names whose commit stays without them: in a pull request of the forge, or in the history of a name here that lasts. */
      const staysWithout = (refs: readonly Ref[], going: ReadonlySet<string>): Set<string> => {
        const tips = refs.length ? forgeTips() : new Set<string>(), rest = refs.filter(ref => !tips.has(ref.oid));
        const lasting = rest.length ? [...before.filter(ref => tips.has(ref.oid) || (!going.has(ref.name) && !temporary(ref))).map(ref => ref.oid), ...upstream.values()] : [];
        const alone = new Set(rest.length ? lines(git(['rev-list', '--stdin'], [...new Set([...rest.map(ref => ref.oid), ...lasting.map(oid => `^${oid}`)])].join('\n') + '\n')) : []);
        return new Set(refs.filter(ref => !alone.has(ref.oid)).map(ref => ref.name));
      };
      /** Commits of names deleted before that the forge does not hold any more: in no pull request and not in main. */
      const lostFromForge = (oids: readonly string[]): string[] => {
        const rest = oids.length ? new Set(oids.filter(oid => !forgeTips().has(oid))) : new Set<string>();
        if (!rest.size) return [];
        try { return lines(git(['rev-list', '--stdin'], [...rest, ...mainTips().map(oid => `^${oid}`)].join('\n') + '\n')).filter(oid => rest.has(oid)); } catch { return [...rest]; } // not even here
      };
      const old = new Map(before.map(ref => [ref.name, ref]));
      // On a disk that does not tell OP/x from op/x (Mac, Windows) git lists the one it finds. Created again it «already exists», and the whole
      // pass failed: every one on the three Macs on 12-20. There the listed name stands for the branch, and one of two such names is enough.
      const folds = existsSync(join(common, 'head'));
      if (folds) {
        // Two listed names, one file: git reads that file for both, whatever its list says (minih 12-24: «is at f7b75ef but expected bb58166»).
        const names = new Map<string, Ref[]>();
        for (const ref of before) names.set(ref.name.toLowerCase(), [...names.get(ref.name.toLowerCase()) ?? [], ref]);
        for (const group of names.values()) if (group.length > 1 && existsSync(join(common, group[0]!.name))) {
          const oid = readFileSync(join(common, group[0]!.name), 'utf8').trim();
          if (group.some(ref => ref.oid !== oid)) protectedHeads.add(group[0]!.name.toLowerCase()); // the other commit has no line back: neither name goes
          if (/^[0-9a-f]{40,64}$/u.test(oid)) for (const ref of group) ref.oid = oid;
        }
        const listed = new Map(before.filter(ref => !upstream.has(ref.name)).map(ref => [ref.name.toLowerCase(), ref.name]));
        const held = new Set([...upstream.keys()].filter(name => old.has(name)).map(name => name.toLowerCase()));
        const once = new Set<string>(); // both listed and both open: one of them moves, the other one is left as it is
        for (const [name, oid] of [...upstream]) {
          const low = name.toLowerCase();
          if (old.has(name)) { listed.delete(low); if (once.has(low)) upstream.delete(name); once.add(low); continue; }
          if (held.has(low)) { upstream.delete(name); continue; }
          held.add(low);
          const there = listed.get(low);
          if (there) { upstream.delete(name); upstream.set(there, oid); }
        }
        for (const ref of before) if (held.has(ref.name.toLowerCase())) protectedHeads.add(ref.name.toLowerCase()); // deleting its twin would take its file
      }
      const keepBranch = new RegExp(policy.forge_branches.keep, 'iu'); // what stays at the forge stays here too: salvage, rescue, release, canary
      for (const ref of before) {
        // A branch whose very tip is a pull request's tip is pushed: the forge keeps that commit after the branch is gone.
        if (ref.name.startsWith('refs/heads/') && !mergedHeads.has(`${ref.name}\t${ref.oid}`) && !pullTips().has(ref.oid)) {
          // A merged packed alias can share this loose file even when no worktree checks it out.
          protectedHeads.add(ref.name.toLowerCase());
          (row.kept ??= []).push({ reason: 'kept-unpushed', branch: ref.name.slice('refs/heads/'.length), tip: ref.oid });
          continue;
        }
        if (base.has(ref.name)) continue;
        if (ref.symbolic) continue; // Keep remote HEAD aliases and never dereference a symbolic ref during deletion.
        if (ref.name.startsWith(policy.gate_refs.prefix)) {
          const from = since(ref);
          nextAges[ref.name] = { oid: ref.oid, since: from };
          if (now - from <= policy.gate_refs.ttl_days * DAY_MS) continue;
        } else if (ref.name.startsWith(policy.cut_turn_refs.prefix)) {
          try {
            const from = since(ref);
            if (now - from <= policy.cut_turn_refs.ttl_days * DAY_MS) {
              nextAges[ref.name] = { oid: ref.oid, since: from };
              continue;
            }
            const branches = lines(git(['for-each-ref', '--format=%(refname)', `--contains=${ref.oid}`, 'refs/heads/', 'refs/remotes/']));
            expiredCutTurn.push({ name: ref.name, oid: ref.oid, unmerged: branches.length === 0 });
            nextAges[ref.name] = { oid: ref.oid, since: from };
            if (!policy.cut_turn_refs.delete) continue;
          } catch (error) {
            expiredCutTurn.push({ name: ref.name, oid: ref.oid, unmerged: 'unknown', error: `could not read: ${(error as Error).message}` });
            const observed = ages[ref.name];
            nextAges[ref.name] = { oid: ref.oid, since: observed?.oid === ref.oid ? observed.since : now };
            continue;
          }
        } else if (upstream.has(ref.name) || !(ref.name.startsWith(policy.fetch.open_pr_prefix) || /^refs\/(?:heads|remotes)\//u.test(ref.name)
            || policy.deletion.scratch_prefixes.some(prefix => ref.name.startsWith(prefix)))
          || policy.deletion.keep_prefixes.some(prefix => ref.name.startsWith(prefix) || tracked(ref.name).startsWith(prefix))
          || keepBranch.test(tracked(ref.name).replace(/^refs\/heads\//u, ''))) continue; // a tag is a name somebody gave: never here
        else {
          const from = since(ref);
          nextAges[ref.name] = { oid: ref.oid, since: from }; // kept until it is gone: a pass that stops at its limit starts the next one here
          if (now - from <= policy.deletion.min_age_days * DAY_MS) continue;
        }
        deletions.push(ref);
      }
      const moved: Array<{ ref: Ref; oid: string }> = [];
      let unconfirmed = 0;
      for (const [name, oid] of upstream) {
        const previous = old.get(name);
        if (previous?.symbolic) throw new Error('Configured fetch destination is a symbolic ref');
        if (!previous) updates.push(`create ${name} ${oid}`);
        else if (previous.oid !== oid) moved.push({ ref: previous, oid });
      }
      // Moving a name forward keeps its old commit in the history. A rewritten branch drops it, so that needs the same wait, the forge's copy and a line back.
      const dropped = moved.filter(({ ref, oid }) => !git(['for-each-ref', '--format=%(refname)', `--merged=${oid}`, ref.name]).trim());
      const droppedKept = forgeKeeps(dropped.map(({ ref }) => ref));
      // The first day is small. The large limit comes when a day's deletions have been looked at again and the forge still has every commit.
      const trustFile = join(common, 'elanous-git-hygiene-trust.json'), half = DAY_MS / 2;
      const trust: { at: number; right: boolean; count: number; oids: string[] } = existsSync(trustFile) ? JSON.parse(readFileSync(trustFile, 'utf8')) : { at: 0, right: false, count: 0, oids: [] };
      const today = now - trust.at < half ? trust.count : 0;
      const checked = !trust.oids.length || forgeTips().size > 0; // the forge did not say: nothing is called wrong, and nothing is called right
      const lost = checked ? lostFromForge(trust.oids) : [];
      const right = !lost.length && (trust.right || (checked && trust.count > 0 && !today));
      if (lost.length) row.wrong = lost;
      row.limit = right ? policy.deletion.max_per_run : Math.min(policy.deletion.first_run, policy.deletion.max_per_run);
      let droppedBudget = lost.length ? 0 : Math.max(0, row.limit - today);
      for (const { ref, oid } of moved) {
        if (dropped.some(d => d.ref === ref)) {
          const from = since(ref);
          const waited = now - from > policy.deletion.min_age_days * DAY_MS;
          if (!droppedKept.has(ref.name)) unconfirmed++;
          if (!waited || !droppedKept.has(ref.name) || droppedBudget <= 0) { nextAges[ref.name] = { oid: ref.oid, since: from }; continue; }
          droppedBudget--;
          wayBack.push(ref);
        }
        updates.push(`update ${ref.name} ${oid} ${ref.oid}`);
      }

      // Written before the slow part: a pass that is cut off there has started the clocks, and the next one goes on from them.
      const saveAges = () => {
        if (look || JSON.stringify(ages) === JSON.stringify(nextAges)) return;
        const tmp = `${ageFile}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(nextAges));
        renameSync(tmp, ageFile);
      };
      saveAges();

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
      deletions = deletions.filter(ref => !protectedHeads.has(ref.name.toLowerCase()));
      if (expiredCutTurn.length) row.expired_cut_turn = expiredCutTurn;
      // No name goes unasked: its commit stays somewhere else, or the name stays and is written down.
      const stays = new Set([...forgeKeeps(deletions.filter(ref => !ownLifetime(ref))), ...staysWithout(deletions.filter(ownLifetime), new Set(deletions.map(ref => ref.name)))]);
      const onlyHere = deletions.filter(ref => !stays.has(ref.name));
      deletions = deletions.filter(ref => stays.has(ref.name));
      unconfirmed += onlyHere.length;
      if (unconfirmed) row.unconfirmed = unconfirmed;
      const files = new Set<string>(); // one of two names with one file today, the other tomorrow
      if (folds) deletions = deletions.filter(({ name }) => !files.has(name.toLowerCase()) && files.add(name.toLowerCase()));
      deletions = deletions.slice(0, droppedBudget);
      row.deleted = deletions.map(ref => ref.name);
      if (look) return [row];
      writeFileSync(join(common, 'elanous-git-hygiene-only-here.json'), JSON.stringify(onlyHere.map(({ name, oid }) => ({ name, oid }))));
      // The way back, written before anything goes: git update-ref <name> <oid> (after a fetch of the oid when it was pruned).
      wayBack.push(...deletions);
      if (wayBack.length) appendFileSync(join(common, 'elanous-git-hygiene-deleted.jsonl'),
        wayBack.map(ref => JSON.stringify({ at: new Date(now).toISOString(), name: ref.name, oid: ref.oid }) + '\n').join(''));
      for (const ref of deletions) { updates.push(`delete ${ref.name} ${ref.oid}`); delete nextAges[ref.name]; }
      if (updates.length) git(['update-ref', '--no-deref', '--stdin'], updates.join('\n') + '\n');
      const checkable = wayBack.filter(ref => !ownLifetime(ref) || forgeTips().has(ref.oid)).map(ref => ref.oid);
      writeFileSync(trustFile, JSON.stringify({ at: today ? trust.at : now, right, count: lost.length ? 0 : today + wayBack.length, oids: lost.length ? [] : [...new Set([...today ? trust.oids : [], ...checkable])] }));
      if (!look && policy.pack_refs && Number.isSafeInteger(policy.pack_refs.loose_threshold) && policy.pack_refs.loose_threshold > 0) {
        const looseNow = countLooseRefs(common);
        if (looseNow > policy.pack_refs.loose_threshold && git(['config', '--get', 'gc.auto'], undefined, true).trim() === '0') {
          const beforePack = refs();
          git(['pack-refs', '--all']);
          const afterPack = refs();
          const beforeMap = new Map(beforePack.map(ref => [ref.name, ref.oid]));
          if (afterPack.length !== beforeMap.size || afterPack.some(ref => beforeMap.get(ref.name) !== ref.oid)) {
            throw new Error('pack-refs changed reference names or commits');
          }
          row.packed_refs = true;
          row.loose_refs_after = countLooseRefs(common);
        } else {
          row.loose_refs_after = looseNow;
        }
      }
      row.refs_after = refs().length;
      saveAges();
    } catch (error) {
      row.status = 'error';
      row.incident = (error as Error).message;
      try { row.refs_after = refs().length; } catch { row.refs_after = null; }
    } finally {
      if (row.refs_after !== null) row.git_refs_over_budget = Math.max(0, row.refs_after - spec.ref_budget);
    }
    return [row];
  };
  return Object.entries(policy.repos).flatMap(([role, spec]) => spec.paths.flatMap(path => {
    const repo = resolve(home, path);
    if (!existsSync(repo) || pickUp.done?.includes(repo)) return [];
    const rows = pickUp.until && Date.now() >= pickUp.until
      ? [{ role, repo, status: 'error' as const, incident: 'no time left: the next try begins here', refs_before: null, refs_after: null, fetch_ms: null, git_refs_over_budget: null }]
      : converge(role, spec, repo);
    for (const row of rows) pickUp.each?.(row);
    return rows;
  }));
}
