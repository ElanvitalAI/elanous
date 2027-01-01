// HQ-FETCHES-WHAT-IT-LACKS: HQ's own pull of saved work goes to servers with a batch only, and git reads every name of the store twice on the way (12-31:
// 49,200 names, 43 s for nine commits against a limit of 20 s). Three servers without a batch held 60 saved commits for up to eight days that HQ never had.
// Here HQ asks a server for its saved names, looks which commits it lacks, and fetches just those by their ids, so many and so much a round. The fetch runs
// from an empty repository that writes into the store, so its names cost nothing. Only a commit read back whole gets a name, and no name is ever replaced.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SshPort } from '../host-readiness/live.js';
import { fetchMark, packsStepAside } from '../fleet-conductor/checkpoint-roll-up.js';
import { withoutGitRepositoryOverrides } from '../../self-implement/gate-remote.js';

const ID = /^[0-9a-f]{40}$/u, NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const LOOK_MS = 60_000; // not-policy: one question to the local store
const ASIDE_MS = 100, ASIDE_TRIES = 100; // not-policy: the packs of the store step aside for a moment, ten seconds at most

export interface BringLimits { /** commits a round */ commits: number; /** MB a round, measured on the server before anything travels */ mb: number; /** how long the one fetch may take */ ms: number }
export interface BringFrom { host: string; ssh: SshPort; askMs: number; store: string; /** the fleet checkout, from the server's home */ repo: string; /** <prefix><host>/<name> in the store */ prefix: string;
  /** the names a server gives its saved work */ from: string; gitSsh: string; url?: string; limits: BringLimits }
export interface Saved { id: string; name: string; /** epoch seconds */ at: number }
/** `brought` = read back at HQ with everything in it. `tooBig` = alone larger than a round, or its size could not be measured: named, never fetched blindly. */
export interface Brought { brought: string[]; tooBig: string[]; error?: string }
export interface SavedTurn { at: string; saved?: number; /** saved commits HQ still does not hold after this round */ lacking?: number; oldest?: string; oldestAt?: string; brought?: number; tooBig?: string[]; error?: string }

const git = (args: readonly string[], ms: number, input = '', env: Record<string, string> = {}) => new Promise<{ ok: boolean; out: string; err: string }>(done => {
  const child = execFile('git', [...args], { encoding: 'utf8', timeout: ms, maxBuffer: 64 * 1024 * 1024, env: { ...withoutGitRepositoryOverrides(process.env), GIT_NO_LAZY_FETCH: '1', ...env } },
    (error, stdout, stderr) => done({ ok: !error, out: stdout, err: error && 'killed' in error && error.killed ? 'git took too long' : stderr }));
  child.stdin?.on('error', () => { /* git ended before it read all of it: its exit says so */ });
  child.stdin?.end(input);
});
const lines = (text: string): string[] => text.split('\n').map(l => l.trim()).filter(Boolean);
const short = (text: string): string => lines(text).slice(-2).join(' ').slice(0, 200);
const inRepo = (o: BringFrom, script: string) => o.ssh(o.host, `cd "$HOME/${o.repo}" && export GIT_NO_LAZY_FETCH=1 && ${script}`, o.askMs).catch(() => ({ status: null, stdout: '' }));

/** What of `ids` the store does not have. One process for all of them, and it reads no name. */
async function lacked(store: string, ids: readonly string[]): Promise<Set<string> | null> {
  if (!ids.length) return new Set();
  const r = await git(['--git-dir', store, 'cat-file', '--batch-check'], LOOK_MS, `${ids.join('\n')}\n`), said = lines(r.out);
  return r.ok && said.length === ids.length ? new Set(ids.filter((_, i) => !said[i]!.startsWith(`${ids[i]} commit `))) : null;
}

/** Fetches the wanted commits, oldest first, within the limits of one round. */
export async function bringSaved(o: BringFrom, wanted: readonly Saved[]): Promise<Brought> {
  const r: Brought = { brought: [], tooBig: [] };
  const want = [...new Map(wanted.filter(w => ID.test(w.id) && NAME.test(w.name)).map(w => [w.id, w])).values()].sort((a, b) => a.at - b.at);
  if (!want.length || !NAME.test(o.host)) return r;
  // The size is asked for a few more than fit, so that a commit too large for a round does not stand in the way of the ones behind it.
  const ask = want.slice(0, o.limits.commits * 2);
  const said = await inRepo(o, `for c in ${ask.map(w => w.id).join(' ')}; do echo "$c $(git rev-list --objects --disk-usage $c --not refs/remotes/origin/main 2>/dev/null)"; done`);
  if (said.status !== 0) return { ...r, error: said.status === null ? 'no answer in time' : `no sizes, exit ${said.status}` };
  const size = new Map(lines(said.stdout).map(l => l.split(' ')).filter(x => /^\d+$/u.test(x[1] ?? '')).map(x => [x[0]!, Number(x[1])]));
  const max = o.limits.mb * 1024 * 1024, take: Saved[] = [];
  let bytes = 0;
  for (const w of ask) {
    const own = size.get(w.id);
    if (own === undefined || own > max) { r.tooBig.push(w.name); continue; }
    if (take.length >= o.limits.commits || bytes + own > max) break;
    bytes += own; take.push(w);
  }
  if (!take.length) return r;
  const beside = await mkdtemp(join(tmpdir(), 'bring-saved-'));
  const end = fetchMark(o.store); // the mark first: a swap of packs that starts now sees it and waits
  try {
    for (let i = 0; i < ASIDE_TRIES && packsStepAside(o.store); i++) await new Promise(go => setTimeout(go, ASIDE_MS)); // wait-reason: packs step aside for a moment
    const made = await git(['init', '-q', '--bare', beside], LOOK_MS);
    if (!made.ok) return { ...r, error: `init: ${short(made.err)}` };
    const got = await git(['--git-dir', beside, '-c', 'core.alternateRefsPrefixes=refs/remotes/origin/main refs/heads/main', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
      'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack', o.url ?? `${o.host}:${o.repo}`, ...take.map(w => w.id)],
      o.limits.ms, '', { GIT_OBJECT_DIRECTORY: join(o.store, 'objects'), GIT_SSH_COMMAND: o.gitSsh });
    if (!got.ok) r.error = `fetch: ${short(got.err) || 'git ended without a word'}`; // what came all the same is still looked at
    const mains = lines((await git(['--git-dir', o.store, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main', 'refs/heads/main'], LOOK_MS)).out);
    const lent = await lender(o.store);
    if (lent) mains.push(...lines((await git(['--git-dir', lent, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main', 'refs/heads/main'], LOOK_MS)).out));
    // Read back: every commit, folder and file that main does not bring. All at once, and one by one only when something is not whole.
    const whole = async (ids: readonly string[]) => (await git(['--git-dir', o.store, 'rev-list', '--objects', '--quiet', ...ids, '--not', ...mains], LOOK_MS)).ok;
    const all = got.ok && await whole(take.map(w => w.id));
    for (const w of take) {
      if (!all && !await whole([w.id])) continue;
      // `create` fails where the name stands for another commit: that one keeps it, and this one gets the name of its own id.
      for (const name of [w.name, `left-${w.id.slice(0, 12)}`]) {
        const ref = `${o.prefix}${o.host}/${name}`;
        await git(['--git-dir', o.store, 'update-ref', '--stdin'], LOOK_MS, `create ${ref} ${w.id}\n`);
        if ((await git(['--git-dir', o.store, 'rev-parse', '--verify', '-q', `${ref}^{commit}`], LOOK_MS)).out.trim() === w.id) { r.brought.push(w.id); break; }
      }
    }
    return r;
  } finally { end(); await rm(beside, { recursive: true, force: true }); }
}
/** The repository the store borrows from: its main is the history that no server sends again. */
async function lender(store: string): Promise<string | null> {
  const list = join(store, 'objects', 'info', 'alternates');
  if (!existsSync(list)) return null;
  const dir = lines(await Bun.file(list).text())[0]?.replace(/\/objects\/?$/u, '');
  return dir && existsSync(join(dir, 'HEAD')) ? dir : null;
}

/** One round with one server: which saved work does HQ lack, bring it, and say how old the oldest is that it still lacks. */
export async function savedWorkTurn(o: BringFrom & { at: Date }): Promise<SavedTurn> {
  const at = o.at.toISOString();
  if (!existsSync(join(o.store, 'HEAD'))) return { at, error: 'HQ has no store of saved work yet' };
  const said = await inRepo(o, `git for-each-ref --format='%(objectname) %(creatordate:unix) %(refname)' ${o.from}`);
  if (said.status !== 0) return { at, error: said.status === null ? 'no answer in time' : `no list of saved work, exit ${said.status}` };
  const saved = lines(said.stdout).map(l => l.split(' ')).filter(x => ID.test(x[0] ?? '') && x[2]?.startsWith(o.from)).map(x => ({ id: x[0]!, at: Number(x[1]) || 0, name: x[2]!.slice(o.from.length) }));
  const ids = [...new Set(saved.map(s => s.id))], lacks = await lacked(o.store, ids);
  if (!lacks) return { at, saved: ids.length, error: 'HQ could not read its store' };
  const b = lacks.size ? await bringSaved(o, saved.filter(s => lacks.has(s.id))) : { brought: [], tooBig: [] } as Brought;
  const still = saved.filter(s => lacks.has(s.id) && !b.brought.includes(s.id)).sort((x, y) => x.at - y.at);
  return { at, saved: ids.length, lacking: new Set(still.map(s => s.id)).size, ...(still[0] ? { oldest: still[0].name, oldestAt: new Date(still[0].at * 1000).toISOString() } : {}),
    ...(b.brought.length ? { brought: b.brought.length } : {}), ...(b.tooBig.length ? { tooBig: b.tooBig } : {}), ...(b.error ? { error: b.error } : {}) };
}

/** The one line for the hourly figures. A server that did not answer is named: it is not «nothing». */
export function savedWorkLine(turns: Readonly<Record<string, SavedTurn>>, now: Date): string {
  const all = Object.entries(turns), old = all.filter(([, t]) => t.oldestAt).sort((a, b) => a[1].oldestAt!.localeCompare(b[1].oldestAt!))[0];
  const silent = all.filter(([, t]) => t.lacking === undefined).map(([h]) => h);
  const head = !all.length ? 'not measured yet' : old ? `${Math.max(0, Math.round((+now - Date.parse(old[1].oldestAt!)) / 60_000))} minutes, ${old[0]} (${all.reduce((n, [, t]) => n + (t.lacking ?? 0), 0)} commits on ${all.filter(([, t]) => t.lacking).length} servers)` : `none on ${all.length - silent.length} servers`;
  return `oldest saved work HQ does not hold: ${head}${silent.length ? ` · not read: ${silent.join(', ')}` : ''}`;
}
