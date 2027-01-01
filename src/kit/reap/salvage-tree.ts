// HAND-FOLDER-COMES-BACK — a hand folder with unsaved work goes only when what was saved gives the same work back.
// 12-05 (CEO): a folder nobody touched for two days goes, its changes are saved first. The save was one text file that nobody read back: a changed
// file that is not UTF-8 came out different, a repository inside the folder came out as its name only, and a second save of the same name on the
// same day wrote over the first.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { HandWtAgeDeps } from './hand-wt-age.js';

type Saved = { ok: true } | { ok: false; why: string };
const DIFF = ['diff', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];
const ODD_MAX = 500; // not-policy: file names on one command line
/** git keeps these in the folder's own git directory: a merge or rebase that is not finished has more than files */
const MIDWAY = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];

/** Save the unsaved work of one folder: <name>.patch (the files as they are, new ones too), <name>.staged.patch (what was staged, when that is
 *  something else), .status and .head. Each patch is put on HEAD again and must give the very same files. A «no» leaves the folder and no patch. */
export function salvageTree(tree: string, root: string, dest: string, maxBytes: number, deps: Pick<HandWtAgeDeps, 'git'>): Saved {
  const name = relative(root, tree).split('/').join('__');
  const no = (why: string): Saved => ({ ok: false, why: `salvage-${why}` });
  let work: string | undefined; const placed: string[] = [];
  try {
    mkdirSync(dest, { recursive: true });
    const plain = (...args: string[]) => { const r = deps.git(args, tree); if (r.status !== 0) throw new Error(`git ${args[0]}`); return r.stdout; };
    const own = plain('rev-parse', '--absolute-git-dir').trim();
    if (MIDWAY.some(file => existsSync(join(own, file)))) return no('unfinished-merge');
    const status = plain('--no-optional-locks', 'status', '--porcelain');
    const fresh = plain('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
    if (fresh.some(f => f.endsWith('/'))) return no('nested-repository');
    const head = plain('rev-parse', 'HEAD').trim(), branch = plain('rev-parse', '--abbrev-ref', 'HEAD').trim();
    // Its size first: nothing is written for work that is too large to save.
    const names = plain('--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames').split('\0').filter(Boolean).map(row => row.slice(3));
    let bytes = 0;
    for (const file of names) { const st = lstatSync(join(tree, file), { throwIfNoEntry: false }); if (st?.isDirectory()) return no('repository-inside'); bytes += st?.size ?? 0; }
    if (bytes > maxBytes) return no('too-large');
    // git's index and new objects go into a folder of their own: neither the hand folder nor the shared repository changes.
    work = mkdtempSync(join(dest, '.check-'));
    mkdirSync(join(work, 'objects'));
    const store = resolve(tree, plain('rev-parse', '--git-path', 'objects').trim());
    const env = { GIT_INDEX_FILE: join(work, 'index'), GIT_OBJECT_DIRECTORY: join(work, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: store };
    const git = (args: readonly string[], more: Record<string, string> = {}) => { const r = deps.git(args, tree, undefined, { ...env, ...more }); if (r.status !== 0) throw new Error(`git ${args[0]}`); return r.stdout; };
    const base = git(['rev-parse', 'HEAD^{tree}']).trim();
    copyFileSync(join(own, 'index'), join(work, 'staged'));
    const staged = git(['write-tree'], { GIT_INDEX_FILE: join(work, 'staged') }).trim();
    git(['read-tree', 'HEAD']);
    try { git(['-c', 'core.safecrlf=false', 'add', '--all']); } catch { return no('new-files-failed'); }
    const indexed = new Set(git(['ls-files', '-z']).split('\0'));
    if (fresh.some(f => !indexed.has(f))) return no('files-missing');
    const now = git(['write-tree']).trim();
    // What git gives back is what the folder holds, byte for byte. Every file, not only the changed ones: git reads a file whose line ends alone
    // changed as unchanged. A file stored in another form (a filter, a line-end rule) is checked out and compared.
    const odd: string[] = [];
    for (const row of git(['ls-files', '-s', '-z']).split('\0').filter(Boolean)) {
      const tab = row.indexOf('\t'), file = row.slice(tab + 1), [mode, oid] = row.slice(0, tab).split(' ') as [string, string];
      if (mode === '160000') continue; // its own changes are in `names` as a folder
      const path = join(tree, file), body = mode === '120000' ? Buffer.from(readlinkSync(path)) : readFileSync(path);
      if (createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex') !== oid) odd.push(file);
    }
    if (odd.length > ODD_MAX) return no('differs');
    if (odd.length) git(['checkout-index', `--prefix=${join(work, 'back')}/`, '--', ...odd]);
    if (odd.some(file => !readFileSync(join(work!, 'back', file)).equals(readFileSync(join(tree, file))))) return no('differs');
    const patches: Array<[string, string]> = [['patch', now], ...(staged !== base && staged !== now ? [['staged.patch', staged] as [string, string]] : [])];
    for (const [kind, want] of patches) {
      const file = join(work, kind);
      git([...DIFF, `--output=${file}`, base, want]);
      if (statSync(file).size > maxBytes) return no('too-large');
      git(['read-tree', 'HEAD']);
      if (statSync(file).size) {
        try { git(['apply', '--cached', '--check', '--binary', '--whitespace=nowarn', file]); git(['apply', '--cached', '--binary', '--whitespace=nowarn', file]); } catch { return no('patch-unproven'); }
      }
      if (git(['write-tree']).trim() !== want) return no('patch-unproven');
    }
    writeFileSync(join(work, 'status'), status);
    writeFileSync(join(work, 'head'), `${branch} ${head}\n${tree}\n`);
    const kinds = [...patches.map(([k]) => k), 'status', 'head'];
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name}.${n}`;
      const existing = ['patch', 'staged.patch', 'status', 'head'].filter(kind => existsSync(join(dest, `${candidate}.${kind}`)));
      if (existing.some(kind => !lstatSync(join(dest, `${candidate}.${kind}`)).isFile())) return no('failed');
      if (existing.length && !['patch', 'status', 'head'].every(kind => existing.includes(kind))) return no('exists');
      if (existing.length) {
        if (existing.some(kind => !lstatSync(join(dest, `${candidate}.${kind}`)).isFile())) return no('exists');
        continue;
      }
      try {
        for (const kind of kinds) {
          const target = join(dest, `${candidate}.${kind}`);
          linkSync(join(work, kind), target);
          placed.push(target);
        }
        break;
      } catch (e) {
        for (const path of placed.splice(0)) rmSync(path, { force: true });
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    return { ok: true };
  } catch {
    for (const file of placed) rmSync(file, { force: true }); // half a save would stop the next try
    return no('failed');
  } finally { if (work) rmSync(work, { recursive: true, force: true }); }
}
