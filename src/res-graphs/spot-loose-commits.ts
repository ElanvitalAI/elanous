/** LOOSE-COMMITS-LEAVE-WITH-A-NAME: what no branch, tag, stash or work folder of a leaving server names dies with its disk, and nobody reads of it
 *  (01-01: 1,581 commits on one server, 38 MB). The questions before a deletion (./spot-retire-guard.ts) read only what has a name.
 *  So, once these are answered, the commits HQ lacks travel under ONE name for the server. A commit with a key-like file, and every one that stands on it,
 *  is left out and counted. This never keeps a server: an error or a spent limit is written down with what was lost.
 *  Observe = events `loose-commits` and `loose-commits-lost` · judge = HQ's own answer to «which of these do you lack» · heal = the one name at HQ. */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadGitHygienePolicy } from '../kit/git-ref-hygiene/index.js';
import type { SshPort } from '../kit/host-readiness/live.js';
import { checkpointTokenPatterns, loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../worker/spot-checkpoint.js';
import type { KeepDoors } from './spot-retire-guard.js';

const LIMIT_MS = 180_000; // not-policy: main's word of 01-01, a server never waits longer than three minutes for this
const MAX_MB = 128; // not-policy: more than three times the largest seen (38 MB); what is larger would not arrive inside the limit

/** `list`: the loose commits. `take`: those HQ lacks come in, one bundle with one name goes out. Only a temporary repository beside the real one is written. */
export const LOOSE_COMMITS = String.raw`import base64, hashlib, json, os, re, subprocess, sys, tempfile
ask = json.loads(sys.stdin.read())
repo = os.path.expanduser(ask['repo'])
os.environ.update(GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0', **{'GIT_%s_%s' % (a, b): 'guardian' if b == 'NAME' else 'guardian@localhost' for a in ('AUTHOR', 'COMMITTER') for b in ('NAME', 'EMAIL')})
os.nice(10)
def git(*args, data=None, at=repo, ok=(0,)):
    r = subprocess.run(['git', '--git-dir=' + at, *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if r.returncode not in ok: raise SystemExit('git ' + args[0] + ' failed')
    return r.stdout
lines = lambda out: out.decode('utf8', 'surrogateescape').split('\n')[:-1]
feed = lambda ids: ('\n'.join(ids) + '\n').encode()
if not os.path.isdir(repo):
    print('none'); raise SystemExit(0)
if ask['step'] == 'list':
    heads = [l[5:] for l in lines(git('worktree', 'list', '--porcelain')) if l.startswith('HEAD ') and l[5:].strip('0')]
    kinds = dict(l.split() for l in lines(git('cat-file', '--batch-all-objects', '--unordered', '--batch-check=%(objectname) %(objecttype)')))
    named = set(lines(git('rev-list', '--all', '--stdin', data=feed([h for h in heads if h in kinds]))))
    for sha, kind in kinds.items():
        if kind == 'commit' and sha not in named: print('loose ' + sha)
    print('listed'); raise SystemExit(0)
main, tmp = 'refs/remotes/origin/main', tempfile.TemporaryDirectory()
base = lines(git('rev-parse', '--verify', main))[0]
box = tmp.name + '/box'
subprocess.run(['git', 'init', '-q', '--bare', box], check=True)
with open(box + '/objects/info/alternates', 'w') as f: f.write(os.path.join(repo, 'objects') + '\n')
span = lines(git('rev-list', '--topo-order', '--parents', '--stdin', data=feed(ask['ids'] + ['^' + base])))
parents = {l.split()[0]: l.split()[1:] for l in span}
def key_like(tips):
    paths = {}
    for l in lines(git('rev-list', '--objects', '--stdin', data=feed(tips + ['^' + base]), at=box)):
        sha, _, path = l.partition(' ')
        if path: paths.setdefault(sha, set()).add(path)
    never = re.compile('|'.join(ask['never'])); token = re.compile('|'.join('(' + t + ')' for t in ask['tokens']).encode())
    bad = {s: p for s, p in paths.items() if any(never.fullmatch(x) for x in p)}
    ids = [l.split()[0] for l in lines(git('cat-file', '--batch-check', data=feed(paths), at=box)) if ' blob ' in l]
    raw = git('cat-file', '--batch', data=feed(ids), at=box); at = 0
    while at < len(raw):
        end = raw.index(b'\n', at); sha, _, size = raw[at:end].decode().split(); body = raw[end + 1:end + 1 + int(size)]; at = end + 2 + int(size)
        hits = [l.strip() for l in body.split(b'\n') if token.search(l)]
        # A line main holds in that same file is no news.
        if hits and sha not in bad:
            known = set()
            for path in paths[sha]: known.update(l.strip() for l in git('cat-file', 'blob', base + ':' + path, ok=(0, 128)).split(b'\n'))
            if any(l not in known or b'PRIVATE KEY' in l or b'private_key' in l for l in hits): bad[sha] = paths[sha]
    blobs = set(ids)
    return {s: p for s, p in bad.items() if s in blobs}
bad = key_like(ask['ids']); out = set()
if bad:
    where = [':(literal)' + p for ps in bad.values() for p in ps]
    now = ''
    for l in lines(git('log', '--format=commit %H', '--raw', '--no-abbrev', '--no-renames', '--diff-merges=first-parent', '--stdin', data=feed(ask['ids'] + ['^' + base, '--'] + where))):
        if l.startswith('commit '): now = l[7:]
        elif l.startswith(':') and l.split()[3] in bad: out.add(now)
    for sha in reversed(list(parents)):
        if out.intersection(parents[sha]): out.add(sha)
clean = [s for s in parents if s not in out]; below = {p for s in clean for p in parents[s]}
want = set(ask['ids']); tips = [s for s in clean if s not in below]
left = sorted(want & out)
if not tips:
    print('left ' + str(len(left))); print('taken 0'); raise SystemExit(0)
if key_like(tips): raise SystemExit('a key-like file would have travelled')
tree = lines(git('mktree', data=b'', at=box))[0]
one = lines(git('hash-object', '-w', '-t', 'commit', '--stdin', at=box, data=('tree %s\n%sauthor guardian <guardian@localhost> 0 +0000\ncommitter guardian <guardian@localhost> 0 +0000\n\nloose commits of %s\n' % (tree, ''.join('parent %s\n' % t for t in tips), ask['host'])).encode()))[0]
git('update-ref', ask['name'], one, at=box)
git('bundle', 'create', '-q', tmp.name + '/b', ask['name'], '^' + base, at=box)
size = os.path.getsize(tmp.name + '/b')
if size > ask['max']: raise SystemExit('too large: %d bytes' % size)
body = open(tmp.name + '/b', 'rb').read()
print('left ' + str(len(left))); print('taken ' + str(len(want & set(clean))))
print('bundle %s %s %s' % (one, hashlib.sha256(body).hexdigest(), base64.b64encode(body).decode()))
`;

/** The policy's globs as whole-path expressions, the same in both languages. */
const asRegex = (glob: string): string => glob.split(/(\*\*\/|\/\*\*$|\*)/u).map(p =>
  p === '**/' ? '(?:.*/)?' : p === '/**' ? '/.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('');

/** Before the machine goes. It never throws and never says «stay». */
export async function takeLooseCommits(d: { ssh: SshPort; dir: string; doors?: KeepDoors; event(row: Record<string, unknown>): void; limitMs?: number }, host: string): Promise<void> {
  const ends = performance.now() + (d.limitMs ?? LIMIT_MS);
  let lack: string[] | null = null;
  try {
    const { doors } = d;
    if (!doors?.absent) return;   // a world without HQ's repository
    const ask = async (step: 'list' | 'take', more: object): Promise<string[]> => {
      const ms = Math.floor(ends - performance.now());
      if (ms <= 0) throw Error('no time left');
      const r = await d.ssh(host, `python3 -c "$(echo ${Buffer.from(LOOSE_COMMITS).toString('base64')} | base64 -d)"`, ms, JSON.stringify({ step, repo: `~/${loadGitHygienePolicy().repos.repo_root!.paths[0]}`, host, ...more }));
      if (r.status !== 0) throw Error(`${step}: ${r.stderr.trim().split('\n').at(-1)?.slice(0, 160) || `exit ${r.status ?? 'timeout'}`}`);
      return r.stdout.split('\n');
    };
    const listed = await ask('list', {});
    if (listed.includes('none')) return;
    if (!listed.includes('listed')) throw Error('list: no answer');
    lack = doors.absent(listed.flatMap(l => /^loose ([0-9a-f]{40})$/u.exec(l)?.[1] ?? []));
    if (!lack.length) return d.event({ kind: 'loose-commits', host, commits: 0 });
    const never = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '..', '..'))).capsule.neverCopy.map(asRegex), name = 'refs/elanous/checkpoint/loose';
    const got = await ask('take', { ids: lack, never, tokens: checkpointTokenPatterns().map(t => t.replaceAll('[[:space:]]', '\\s')), name, max: MAX_MB * 1024 * 1024 });
    const count = (kind: string) => Number(got.find(l => l.startsWith(`${kind} `))?.slice(kind.length + 1) ?? NaN), taken = count('taken'), left = count('left');
    if (!Number.isInteger(taken) || !Number.isInteger(left)) throw Error('take: no answer');
    const [, commit, sha, body] = got.find(l => l.startsWith('bundle '))?.split(' ') ?? [];
    if (taken) {
      const bytes = Buffer.from(body ?? '', 'base64');
      if (!commit || createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('take: the bundle arrived damaged');
      mkdirSync(d.dir, { recursive: true });
      const file = join(d.dir, `${sha!.slice(0, 16)}.bundle`);
      writeFileSync(file, bytes, { mode: 0o600 });
      const why = doors.store(host, [file], [commit]);
      if (why) throw Error(`HQ did not take it: ${why}`);
    }
    d.event({ kind: 'loose-commits', host, commits: taken, ...(commit ? { under: commit } : {}), leftOutForKeys: left });
  } catch (e) {
    d.event({ kind: 'loose-commits-lost', host, commits: lack?.length ?? 'not counted', first: lack?.slice(0, 20) ?? [], why: String(e).slice(0, 300) }); // not-policy: what one event carries
  }
}
