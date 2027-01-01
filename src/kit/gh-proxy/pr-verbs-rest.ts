// Kit gh-proxy · GH-PR-VERBS-REST (12-23 10:15 KST, DIRECTOR): `gh pr view | list | create | edit | close | comment` spend the GraphQL
// budget, yet REST answers all six. On 12-23 at 09:57 GitHub refused GraphQL while REST had 4,700 calls left, and every seat stood still:
// in the 20 minutes before that, 842 GraphQL calls had gone out, 610 of them `pr view` and 66 `pr list`. The door turns those six into
// one REST call with the same stdout. The setting says when: REST was down to 214 of 5,000 at 11:00 that day while GraphQL had 4,432 left,
// so the six go over REST only while GraphQL rests (`when_graphql_rests`).
//
// Only the exact forms below are turned. An option, a field or a filter this file does not know keeps today's `gh` call: never a guess.
// 세 얼굴: 관측 = the governor ledger (label `api rest` where `pr view` stood) / 판단 근거 = gh-proxy.yaml `shim.pr_verbs_over_rest` /
// 수복과 인계 = a REST read whose answer cannot be used goes to `gh` as before; a write is sent once and its failure is the answer.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { graphqlRests, type GovernorDeps } from '../gh-governor/index.js';
import { WHEN_GRAPHQL_RESTS, type GhProxyPolicy } from './policy.js';

interface RestUser { login?: string; node_id?: string }
interface RestRepo { name?: string; full_name?: string; node_id?: string; owner?: RestUser }
interface RestPull {
  number?: number; node_id?: string; title?: string; body?: string | null; state?: string; draft?: boolean; merged?: boolean; merged_at?: string | null;
  closed_at?: string | null; created_at?: string; updated_at?: string; merge_commit_sha?: string | null; html_url?: string;
  mergeable?: boolean | null; mergeable_state?: string; additions?: number; deletions?: number; changed_files?: number;
  labels?: Array<{ node_id?: string; name?: string; description?: string | null; color?: string }>;
  head?: { sha?: string; ref?: string; repo?: RestRepo | null }; base?: { sha?: string; ref?: string; repo?: RestRepo };
}
type Field = (p: RestPull) => unknown;

const isMerged = (p: RestPull): boolean => p.merged === true || !!p.merged_at;
/** `--json` names one row of `GET pulls` answers. `undefined` = this pull does not say (a deleted fork): the read goes to `gh`. */
const LIST_FIELDS: Readonly<Record<string, Field>> = {
  number: p => p.number, id: p => p.node_id, title: p => p.title, body: p => p.body ?? '', url: p => p.html_url, isDraft: p => p.draft,
  state: p => isMerged(p) ? 'MERGED' : p.state?.toUpperCase(), closed: p => p.state === undefined ? undefined : p.state !== 'open',
  headRefOid: p => p.head?.sha, headRefName: p => p.head?.ref, baseRefOid: p => p.base?.sha, baseRefName: p => p.base?.ref,
  createdAt: p => p.created_at, updatedAt: p => p.updated_at, closedAt: p => p.closed_at ?? null, mergedAt: p => p.merged_at ?? null,
  mergeCommit: p => isMerged(p) ? (p.merge_commit_sha ? { oid: p.merge_commit_sha } : undefined) : null,
  labels: p => p.labels?.map(l => ({ id: l.node_id, name: l.name, description: l.description ?? '', color: l.color })),
  isCrossRepository: p => p.head?.repo?.full_name && p.base?.repo?.full_name ? p.head.repo.full_name !== p.base.repo.full_name : undefined,
  headRepository: p => p.head?.repo?.name ? { id: p.head.repo.node_id, name: p.head.repo.name, nameWithOwner: p.head.repo.full_name } : undefined,
  headRepositoryOwner: p => p.head?.repo?.owner?.login ? { id: p.head.repo.owner.node_id, login: p.head.repo.owner.login } : undefined,
};
/** Only the single-pull answer has these. */
const VIEW_FIELDS: Readonly<Record<string, Field>> = {
  ...LIST_FIELDS, additions: p => p.additions, deletions: p => p.deletions, changedFiles: p => p.changed_files,
  mergeable: p => p.mergeable === true ? 'MERGEABLE' : p.mergeable === false ? 'CONFLICTING' : 'UNKNOWN',
  mergeStateStatus: p => p.mergeable_state?.toUpperCase(),
};

export interface RestRun { readonly status: number; readonly stdout: Buffer; readonly stderr: Buffer }
export interface PrRestPlan {
  /** A write is never sent twice: its failure is the caller's answer, not a reason to try `gh pr …`. */
  readonly write: boolean;
  /** The gh argv of the next REST call after `done` answers · null = enough. */
  next(done: readonly RestRun[]): string[] | null;
  /** What `gh pr …` would have printed · null = the answers cannot say it. */
  render(done: readonly RestRun[]): { stdout: Buffer; stderr: Buffer } | null;
  /** Remove the payload file of a write. */
  cleanup(): void;
}
/** `jq -rc <program>` over one JSON text · null = no jq here, or it refused the program. */
export type Jq = (program: string, json: string) => string | null;
/** `gh` prints an empty line where `jq -r` prints «null»: a script that asks whether `.mergedAt` is set would take an open PR for a merged one.
 *  It also rounds a broken number to two digits; such an answer is left to `gh`. The line break ends a comment in the program. */
const LIKE_GH = (program: string): string => `(${program}\n) | if . == null then "" elif type == "number" and . != floor then error("gh rounds it") else . end`;
export const liveJq: Jq = (program, json) => {
  const r = spawnSync('jq', ['-rc', LIKE_GH(program)], { input: json, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30_000 });
  return r.status === 0 ? r.stdout : null;
};

interface Parsed { readonly opts: ReadonlyMap<string, string>; readonly flags: ReadonlySet<string>; readonly positional: readonly string[] }
/** Every option must be known: `valued` maps each spelling to one name · `bare` the switches. An unknown or repeated one = null. */
function parse(rest: readonly string[], valued: Readonly<Record<string, string>>, bare: Readonly<Record<string, string>> = {}): Parsed | null {
  const opts = new Map<string, string>(); const flags = new Set<string>(); const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('-') || a === '-') { positional.push(a); continue; }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (eq < 0 && Object.hasOwn(bare, flag)) { flags.add(bare[flag]!); continue; }
    if (!Object.hasOwn(valued, flag)) return null;
    const value = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (value === undefined || opts.has(valued[flag]!)) return null;
    opts.set(valued[flag]!, value);
  }
  return { opts, flags, positional };
}

const REPO = { '-R': 'repo', '--repo': 'repo' } as const;
const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF = /^[A-Za-z0-9_./-]+$/;
const lines = (s: string): Buffer => Buffer.from(`${s}\n`);
const none = Buffer.alloc(0);
/** `gh` keeps the slug placeholders for the checkout it runs in (or GH_REPO). */
const pulls = (p: Parsed): string | null => {
  const repo = p.opts.get('repo');
  return repo === undefined ? 'repos/{owner}/{repo}/pulls' : SLUG.test(repo) ? `repos/${repo}/pulls` : null;
};
const json = <T>(r: RestRun): T | null => { try { return JSON.parse(r.stdout.toString('utf8')) as T; } catch { return null; } };
const fieldsOf = (list: string | undefined, known: Readonly<Record<string, Field>>): string[] | null => {
  const f = [...new Set((list ?? '').split(',').map(s => s.trim()).filter(Boolean))].sort(); // gh prints the asked fields sorted
  return f.length && f.every(n => Object.hasOwn(known, n)) ? f : null;
};
const row = (p: RestPull, fields: readonly string[], known: Readonly<Record<string, Field>>): Record<string, unknown> | null => {
  const out: Record<string, unknown> = {};
  for (const f of fields) { const v = known[f]!(p); if (v === undefined) return null; out[f] = v; }
  return out;
};
const shown = (value: unknown, program: string | undefined, jq: Jq): Buffer | null => {
  const text = JSON.stringify(value);
  if (program === undefined) return lines(text);
  const out = jq(program, text);
  return out === null ? null : Buffer.from(out);
};

function viewPlan(rest: readonly string[], jq: Jq): PrRestPlan | null {
  const p = parse(rest, { ...REPO, '--json': 'json', '--jq': 'jq', '-q': 'jq' });
  const at = p && pulls(p); const n = p?.positional.length === 1 && /^\d+$/.test(p.positional[0]!) ? p.positional[0]! : null;
  const fields = p && fieldsOf(p.opts.get('json'), VIEW_FIELDS);
  if (!p || !at || !n || !fields) return null;
  return {
    write: false, cleanup: () => {},
    // One address per PR whatever fields are asked: the readers of one PR share one cached answer.
    next: done => done.length ? null : ['api', `${at}/${n}`],
    render: done => {
      const pull = json<RestPull>(done[0]!); const r = pull && row(pull, fields, VIEW_FIELDS);
      const stdout = r && shown(r, p.opts.get('jq'), jq);
      return stdout ? { stdout, stderr: none } : null;
    },
  };
}

const PAGE = 100;
const validListPull = (value: unknown): value is RestPull & { number: number } =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  Number.isSafeInteger((value as RestPull).number) && ((value as RestPull).number ?? 0) > 0;
function listPlan(rest: readonly string[], jq: Jq): PrRestPlan | null {
  const p = parse(rest, { ...REPO, '--json': 'json', '--jq': 'jq', '-q': 'jq', '--limit': 'limit', '-L': 'limit', '--state': 'state', '-s': 'state', '--base': 'base', '-B': 'base' });
  const at = p && pulls(p); const fields = p && fieldsOf(p.opts.get('json'), LIST_FIELDS);
  const limit = Number(p?.opts.get('limit') ?? 30); const state = p?.opts.get('state') ?? 'open'; const base = p?.opts.get('base');
  // `closed` means «not merged» to gh, and `merged` has no REST filter: both stay with gh. So does --head (gh finds forks by it too).
  if (!p || !at || !fields || p.positional.length || !Number.isInteger(limit) || limit < 1 || (state !== 'open' && state !== 'all') || (base !== undefined && !REF.test(base))) return null;
  const size = Math.min(limit, PAGE);
  const read = Math.random().toString(36).slice(2, 10);
  const since = Date.now() - 120_000; // two minutes for a clock that differs from GitHub's
  /** The pages, each PR once (one opened between two pages pushes a row onto the next) · `full` = no further page is needed. */
  const got = (done: readonly RestRun[]): { all: RestPull[]; seen: ReadonlySet<number>; pages: number; full: boolean } | null => {
    const all: RestPull[] = []; const seen = new Set<number>();
    for (const [i, d] of done.entries()) {
      const page = json<RestPull[]>(d);
      if (!Array.isArray(page) || !page.every(validListPull)) return null;
      for (const x of page) if (!seen.has(x.number)) { seen.add(x.number); all.push(x); }
      if (page.length < size || all.length >= limit) return { all, seen, pages: i + 1, full: true };
    }
    return { all, seen, pages: done.length, full: false };
  };
  // A PR that closes while the pages of open PRs are read pulls every later row forward: one slides onto a page already read and is lost.
  // So a list of several pages ends with one more call, the PRs closed last: one of them among the rows = it closed after we read it.
  // That page must also reach back to before the reading began: a hundred later changes would push the very PR off it.
  // `read` keeps that call out of the read cache. (`all` lists closed PRs too: a close moves nothing there.)
  const checked = (g: { pages: number }) => state === 'open' && g.pages > 1;
  return {
    write: false, cleanup: () => {},
    next: done => {
      const g = got(done);
      if (!g) return null;
      if (!g.full) return ['api', `${at}?state=${state}${base ? `&base=${base}` : ''}&per_page=${size}&page=${done.length + 1}`];
      return checked(g) && done.length === g.pages ? ['api', `${at}?state=closed&sort=updated&direction=desc&per_page=${PAGE}&read=${read}`] : null;
    },
    render: done => {
      const g = got(done);
      if (!g?.full) return null;
      if (checked(g)) {
        const closed = json<RestPull[]>(done[g.pages]!);
        if (!Array.isArray(closed) || !closed.every(validListPull) || closed.some(x => g.seen.has(x.number))) return null; // invalid or moved: gh reads it whole
        if (closed.length >= PAGE && !(Date.parse(closed.at(-1)!.updated_at ?? '') < since)) return null;
      }
      const rows = g.all.slice(0, limit).map(x => row(x, fields, LIST_FIELDS));
      const stdout = rows.every(r => r !== null) ? shown(rows, p.opts.get('jq'), jq) : null;
      return stdout ? { stdout, stderr: none } : null;
    },
  };
}

/** One write whose payload travels in a file: a `gh api` argument holding «%» or «statuses» is refused by the land-train guard. */
function writePlan(method: 'POST' | 'PATCH', endpoint: string, payload: Record<string, unknown>, print: (answer: RestPull) => { stdout: Buffer; stderr: Buffer }): PrRestPlan {
  let dir: string | undefined;
  return {
    write: true,
    next: done => {
      if (done.length) return null;
      dir = mkdtempSync(join(tmpdir(), 'eln-gh-pr-'));
      const file = join(dir, 'payload.json');
      writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
      return ['api', '-X', method, endpoint, '--input', file];
    },
    render: done => print(json<RestPull>(done[0]!) ?? {}),
    cleanup: () => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; },
  };
}
const url = (a: RestPull) => ({ stdout: a.html_url ? lines(a.html_url) : none, stderr: none });
const BODY = { '--body': 'body', '-b': 'body', '--body-file': 'file', '-F': 'file' } as const;
/** The text of --body or --body-file (`-` = stdin, handed over as given) · undefined = neither · null = both, or an unreadable file. */
function bodyOf(p: Parsed, read: (path: string) => string): string | undefined | null {
  const text = p.opts.get('body'); const file = p.opts.get('file');
  if (file === undefined) return text;
  if (text !== undefined || file === '-') return null;
  try { return read(file); } catch { return null; }
}
const numberOf = (p: Parsed): string | null => p.positional.length === 1 && /^\d+$/.test(p.positional[0]!) ? p.positional[0]! : null;

/** Is this the moment to send `gh pr …` over REST? (`when_graphql_rests`: both budgets are used, the second while the first is refused.) */
export const prVerbsGoRest = (setting: GhProxyPolicy['shim']['prVerbsOverRest'], governor: GovernorDeps | null): boolean =>
  setting === true || (setting === WHEN_GRAPHQL_RESTS && !!governor && graphqlRests(governor));

export interface PrRestDeps { readonly jq: Jq; readonly read?: (path: string) => string }

/** The REST form of one `gh pr …` argv · null = this form stays with gh. */
export function prRestPlan(args: readonly string[], d: PrRestDeps): PrRestPlan | null {
  if (args[0] !== 'pr') return null;
  const rest = args.slice(2); const read = d.read ?? ((path: string) => readFileSync(path, 'utf8'));
  switch (args[1]) {
    case 'view': return viewPlan(rest, d.jq);
    case 'list': case 'ls': return listPlan(rest, d.jq);
    case 'create': case 'new': {
      const p = parse(rest, { ...REPO, ...BODY, '--title': 'title', '-t': 'title', '--base': 'base', '-B': 'base', '--head': 'head', '-H': 'head' }, { '--draft': 'draft', '-d': 'draft' });
      const at = p && pulls(p); const body = p && bodyOf(p, read);
      const title = p?.opts.get('title'); const head = p?.opts.get('head'); const base = p?.opts.get('base');
      // Without --head or --base gh works them out from the checkout (and may push it): that stays with gh.
      if (!p || !at || p.positional.length || !title || !head || !base || body === undefined || body === null) return null;
      return writePlan('POST', at, { title, body, head, base, draft: p.flags.has('draft') }, url);
    }
    case 'edit': {
      const p = parse(rest, { ...REPO, ...BODY, '--title': 'title', '-t': 'title', '--base': 'base', '-B': 'base' });
      const at = p && pulls(p); const n = p && numberOf(p); const body = p && bodyOf(p, read);
      const title = p?.opts.get('title'); const base = p?.opts.get('base');
      if (!p || !at || !n || body === null || (title === undefined && base === undefined && body === undefined)) return null;
      return writePlan('PATCH', `${at}/${n}`, { ...(title !== undefined ? { title } : {}), ...(body !== undefined ? { body } : {}), ...(base !== undefined ? { base } : {}) }, url);
    }
    case 'close': {
      const p = parse(rest, REPO); const at = p && pulls(p); const n = p && numberOf(p);
      if (!p || !at || !n) return null;
      return writePlan('PATCH', `${at}/${n}`, { state: 'closed' }, a => ({ stdout: none, stderr: lines(`✓ Closed pull request ${a.base?.repo?.full_name ?? ''}#${n} (${a.title ?? ''})`) }));
    }
    case 'comment': {
      const p = parse(rest, { ...REPO, ...BODY }); const at = p && pulls(p); const n = p && numberOf(p); const body = p && bodyOf(p, read);
      if (!p || !at || !n || !body) return null;
      return writePlan('POST', `${at.replace(/pulls$/, 'issues')}/${n}/comments`, { body }, url);
    }
    default: return null;
  }
}

/** Finish one planned call from its REST answers · null = a read the answers cannot say (ask `gh pr …`). */
export function prRestAnswer(plan: PrRestPlan, done: readonly RestRun[]): RestRun | null {
  const last = done.at(-1);
  if (!last) return null;
  if (last.status !== 0) return last;
  const shownAs = plan.render(done);
  return shownAs ? { status: 0, ...shownAs } : null;
}
