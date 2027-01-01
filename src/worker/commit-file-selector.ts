import { spawnSync } from 'node:child_process';
/** A name under which a key or a sign-in lies (.env, *.pem, *.p8, id_ed25519, auth.json …). The name alone is asked; no such file is opened. Public keys, example
 *  files and the repository's own word lists of that name (packs, skills, played worlds) are not meant. */
export function keyFileName(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (/^\.env(?:\..+)?$/.test(name)) return !/\.(?:example|sample|template)$/.test(name);
  if (/\.(?:pem|p8|p12|pfx|key|keystore|jks|age|mobileprovision)$/.test(name)) return !/(?:^|[-_.])public[-_.]/.test(name);
  if (/^id_(?:rsa|dsa|ecdsa|ed25519)$|^\.(?:npmrc|netrc|pgpass)$/.test(name)) return true;
  return /^(?:\.?credentials?|secrets?|auth|tokens?|oauth[-_]creds|client[-_]secret.*|application_default_credentials|secret-leases|.*service[-_]?account.*)\.json$/.test(name)
    && !/^(?:packs|skills|src\/ux-sim\/worlds)\//.test(path);
}

/** Select by path only, without inspecting file contents. The key file of a running desktop app is `desktop-secret-<pid>.json` (src/boot/desktop-secret.ts);
 *  scene files such as desktop-secret-vault.json belong to the repository. */
export function selectCommitPaths(names: Iterable<string>): { excluded: string[]; paths: string[]; pathspecs: string[] } {
  const excluded: string[] = [], paths: string[] = [], pathspecs: string[] = [];
  for (const name of new Set(names)) {
    const reasons = [/(?:^|\/)desktop-secret-\d+\.json$/.test(name) ? 'desktop secret filename' : '',
      keyFileName(name) ? 'named like a key or a sign-in' : '',
      name.includes('\\') ? 'filename contains backslash' : '',
      name.startsWith('log/') ? 'log of the work folder' : '',
      // 2027-01-01: two light bodies took the run folder of their own scene along, 218 files beside 9 real ones.
      /^\.tmp-[^/]*\//.test(name) || /(?:^|\/)simkit-\d{14}-\d+\//.test(name) ? 'run folder of a scene or test' : ''].filter(Boolean);
    if (reasons.length) {
      excluded.push(`${JSON.stringify(name)}: ${reasons.join(', ')}`);
      paths.push(name);
      pathspecs.push(`:(top,exclude,literal)${name}`);
    }
  }
  return { excluded, paths, pathspecs };
}

/** Git output must be NUL-delimited. A failed Git read must throw. */
export function selectCommitFiles(git: (args: readonly string[]) => string): ReturnType<typeof selectCommitPaths> & { resetPaths: string[] } {
  const changed = git(['diff', '--name-only', '-z', 'HEAD', '--']).split('\0');
  const staged = git(['diff', '--cached', '--name-only', '-z', 'HEAD', '--']).split('\0');
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0');
  return { ...selectCommitPaths([...changed, ...staged, ...untracked].filter(Boolean)),
    resetPaths: selectCommitPaths(staged.filter(Boolean)).paths };
}

/** What a body left at the top of the repository and the goal did not ask for (2027-01-01: main's top held 125 «<goal>.pr.md», 14
 *  «.evidence.md» and three scratch folders, all taken in by the commit step's `git add -A`). `added` = paths the commit would add,
 *  `atTheTop` = the names the commit's parent has at the top, `goal` = the words of the task. A name is «new at the top» when it is a
 *  file there, or the first folder of a path, that the parent does not have. It ships when the goal names it (package.json, a new
 *  config the goal asks for); otherwise it stays in the folder, is left out of the commit and is named to whoever reads the answer.
 *  Without a goal nothing is left out: the step then knows no list to read against. */
export function topLeftovers(added: Iterable<string>, atTheTop: readonly string[], goal: string | undefined): { names: string[]; paths: string[] } {
  if (goal === undefined) return { names: [], paths: [] };
  const have = new Set(atTheTop), names = new Set<string>(), paths: string[] = [];
  for (const path of new Set(added)) {
    if (!path) continue;
    const top = path.includes('/') ? path.slice(0, path.indexOf('/')) : path;
    if (have.has(top) || goal.includes(top)) continue;
    names.add(path.includes('/') ? `${top}/` : top);
    paths.push(path);
  }
  return { names: [...names], paths };
}

/** The commit step of a body that hands its work over by a branch (capsule, light body, salvage): stage what belongs to the work, and nothing else. What is left out
 *  stays in the folder and is returned with its reason, one line each. `staged` = something is there to commit. Git output must come whole; a failed read throws. */
export function stageWork(git: (args: readonly string[]) => string, goal: string | undefined): { readonly leftOut: readonly string[]; readonly staged: boolean } {
  const names = (args: readonly string[]): string[] => git(args).split('\0').filter(Boolean);
  const unstage = (paths: readonly string[]): void => { if (paths.length) git(['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...paths]); };
  const before = selectCommitFiles(git);
  unstage(before.resetPaths); // also what the body had staged itself
  git(['add', '-A', '--', '.', ...before.pathspecs]);
  const after = selectCommitFiles(git); // a file that appeared meanwhile
  unstage(after.resetPaths);
  // A merge of main that is not committed yet brings new names at the top too: they are main's, not the body's.
  const tops = ['HEAD', 'MERGE_HEAD', 'refs/remotes/origin/main'].flatMap(ref => {
    if (ref !== 'HEAD') try { git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]); } catch { return []; }
    return names(['ls-tree', '--name-only', '-z', ref]);
  });
  const staged = names(['diff', '--cached', '--name-only', '-z', 'HEAD', '--']);
  const left = topLeftovers(names(['diff', '--cached', '--name-only', '--diff-filter=A', '-z', 'HEAD', '--']), tops, goal?.trim() || undefined);
  // Nothing else was done: then the file at the top may be the work, and «nothing to ship» would lose it without a word. It goes along, and the landing check says what it thinks of it.
  const only = left.paths.length === staged.length;
  if (!only) unstage(left.paths);
  return { leftOut: [...new Set([...before.excluded, ...after.excluded, ...(only ? [] : left.names.map(n => `${JSON.stringify(n)}: new at the top of the repository, and the goal does not name it`))])],
    staged: staged.length > 0 };
}

/** Key-named files that a body put into commits of its own, before the commit step ran. Nothing takes them out of a commit again, so such work is not handed on. */
export function keyFilesCommitted(git: (args: readonly string[]) => string, base: string, tip: string, main: string): string[] {
  const added = git(['log', '-z', '--no-merges', '--format=', '--name-only', '--diff-filter=A', `${base}..${tip}`, `^${main}`]);
  return [...new Set(added.split('\0').map(n => n.replace(/^\n+/, '')).filter(n => n && (keyFileName(n) || /(?:^|\/)desktop-secret-\d+\.json$/.test(n))))];
}
export const refuseKeyFiles = (files: readonly string[]): void => {
  if (files.length) throw new Error(`a commit of this body holds ${files.length} file(s) named like a key, not handed on: ${files.slice(0, 3).map(f => JSON.stringify(f)).join(', ')}`);
};

function run(args: readonly string[], cwd: string, input?: string) {
  const done = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: done.status, out: done.stdout ?? '', why: (done.stderr || String(done.error ?? '')).trim().slice(0, 200) };
}
/** The names among these that the repository's own rules leave out. Asked of the rules alone, so that it also works for a copied folder that has no index.
 *  Git's answer 1 is «none of them»; an answer that is neither 0 nor 1 throws: a commit is not made on a guess. */
export function ignoredAmong(repo: string, folder: string, names: readonly string[]): Set<string> {
  if (!names.length) return new Set();
  const dir = run(['rev-parse', '--absolute-git-dir'], repo);
  if (dir.status !== 0) throw new Error(`no git repository behind this folder: ${dir.why}`);
  const asked = run(['--git-dir', dir.out.trim(), '--work-tree', folder, 'check-ignore', '--no-index', '-z', '--stdin'], folder, names.join('\0') + '\0');
  if (asked.status !== 0 && asked.status !== 1) throw new Error(`git cannot say which files are ignored: ${asked.why}`);
  return new Set(asked.out.split('\0').filter(Boolean));
}
