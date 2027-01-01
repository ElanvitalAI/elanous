import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runGhCliWithResult, runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { gitPushTimeoutMs } from '../../git-fs/push-policy.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { opsNumber } from '../../kit/ops-values/reader.js';

const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
// A train signature sometimes names only the Bun case. Attach a path only when unambiguous.
export function qualifiedName(name: string, files: readonly string[]) {
  const tests = [...new Set(files.filter(f => /\.test\.[cm]?[jt]sx?$/.test(f)))];
  return tests.length === 1 && !name.includes('.test.') ? tests[0] + ' > ' + name : name;
}

export function repairKey(test: string) {
  // Keep the file and name-diff identity. SimKit seed and elapsed time vary across runs.
  const name = test.replace(/\s+/gu, ' ').trim().replace(/^\.\//, '').replace(/\s*\[[\d.]+m?s\]$/, '')
    .replace(/\bseed[ =:]\s*\d+\b/gi, 'seed').replace(/\s*>\s*/g, ' > ');
  return digest(name);
}

export type Repair = { number: number; branch: string; head: string; draft: boolean; body: string };
const keyOf = (p: Repair) => /^<!-- main-repair:([a-f0-9]{24}) -->\s*$/m.exec(p.body)?.[1];
const order = (a: Repair, b: Repair) => Number(a.draft) - Number(b.draft) || a.number - b.number;
export const repairCap = (root?: string) => opsNumber('main-red.yaml#open_repair_cap', root);

const OPEN_REPAIRS = ['api', '--paginate', 'repos/{owner}/{repo}/pulls?base=main&state=open&per_page=100', '--jq',
  '.[] | select(.head.repo.id == .base.repo.id and (.head.ref | startswith("fleet/main-red-"))) | {number,branch:.head.ref,head:.head.sha,draft,body:(.body // "")} | @json'] as const;
const repairRows = (raw: string): Repair[] => raw ? raw.split('\n').map(line => JSON.parse(line)) : [];

export function repairIo(cwd: string, title?: string, run = gitAt(cwd), ghRun = runGhCliWithResult) {
  const gh = (...args: string[]) => {
    const r = ghRun(args, { cwd });
    if (!r.ok) throw Error(r.stderr.toString() || 'Repair PR request failed');
    return r.stdout.toString().trim();
  };
  const git = (...args: string[]) => {
    // A push waits for the pre-push checks, which take longer than one git read may.
    const r = run(args, args[0] === 'push' ? { timeoutMs: gitPushTimeoutMs() } : {});
    if (r.status !== 0) throw Error(r.stderr || 'Repair push failed');
    return r.stdout.trim();
  };
  return {
    open(): Repair[] { return repairRows(gh(...OPEN_REPAIRS)); },
    async openAhead(): Promise<Repair[]> {
      const r = await runGhCliWithResultAsync([...OPEN_REPAIRS], { cwd });
      if (!r.ok) throw Error(r.stderr.toString() || 'Repair PR request failed');
      return repairRows(r.stdout.toString().trim());
    },
    check(p: Repair) {
      const path = 'repos/{owner}/{repo}/pulls/' + p.number;
      const live = JSON.parse(gh('api', path));
      if (live.state !== 'open' || live.head.sha !== p.head || live.head.ref !== p.branch ||
          live.base.ref !== 'main' || live.draft !== p.draft || (live.body ?? '') !== p.body)
        throw Error('Repair changed, replan #' + p.number);
    },
    close(p: Repair, reason: string) {
      this.check(p);
      gh('api', '--method', 'PATCH', 'repos/{owner}/{repo}/pulls/' + p.number, '-f', 'state=closed', '-f', 'body=' + p.body + '\n\n' + reason);
    },
    push(branch: string, prior?: Repair) {
      if (prior) {
        this.check(prior);
        git('fetch', 'origin', 'refs/heads/' + branch);
        if (git('rev-parse', 'FETCH_HEAD') !== prior.head) throw Error('Repair head moved');
        if (run(['merge-base', '--is-ancestor', prior.head, 'HEAD']).status !== 0)
          git('rebase', '--onto', prior.head, 'origin/main');
      }
      git('push', 'origin', 'HEAD:refs/heads/' + branch);
      return git('rev-parse', 'HEAD');
    },
    create(branch: string, body: string) {
      const url = gh('pr', 'create', '--draft', '--base', 'main', '--head', branch, '--label', 'elanous:keep',
        '--title', title ?? git('log', '-1', '--format=%s'), '--body', body);
      const pr = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
      if (!pr) throw Error('Missing repair PR number');
      return pr;
    },
  };
}
type Io = Omit<ReturnType<typeof repairIo>, 'openAhead'>;

export function publishRepair(key: string, body: string, io: Io) {
  if (!/^[a-f0-9]{24}$/.test(key)) throw Error('Invalid repair key');
  const open = io.open();
  const [prior, ...siblings] = open.filter(p => keyOf(p) === key).sort(order);
  const branch = prior?.branch ?? 'fleet/main-red-' + key;
  const head = io.push(branch, prior);
  if (!prior) return { pr: io.create(branch, `<!-- main-repair:${key} -->\n${body}`), head };
  for (const p of siblings) io.close(p, 'Duplicate main repair, continued in #' + prior.number + '.');
  return { pr: prior.number, head };
}

export function closeFixed(io: Io, key: string, landed: number) {
  for (const p of io.open()) if (p.number !== landed && keyOf(p) === key)
    io.close(p, 'Main failure fixed by #' + landed + '.');
}

/** Reserve slots under the conductor lock. REPAIR-CAP-COUNTS-BODIES: a slot is a repair at work. An open PR has no body, the landing line has it: on 12-24
 *  31 open PRs held the slots and 321 new repairs waited behind them, the oldest for 32 hours. A failure with an open PR is still continued in that PR. */
export function admitRepairs(open: Repair[], active: string[], cap: number) {
  const existing = new Set(open.map(keyOf));
  const busy = new Set(active);
  let slots = cap - busy.size;
  return (key: string) => {
    if (busy.has(key) || (!existing.has(key) && slots <= 0)) return false;
    busy.add(key);
    if (!existing.has(key)) slots--;
    return true;
  };
}

// Legacy drafts predate markers. Accept explicitly reviewed groups (keeper first), never guess from title or file alone.
export function cleanup(open: Repair[], groups: string[]) {
  const byKey = new Map<string, Repair[]>();
  for (const p of open.sort(order)) {
    const key = keyOf(p);
    if (key) byKey.set(key, [...byKey.get(key) ?? [], p]);
  }
  for (const group of groups) {
    const rows = group.split(',').map(n => open.find(p => p.number === Number(n)));
    if (rows.length < 2 || rows.some((p, i) => !p || keyOf(p) || (i && !p.draft))) throw Error('Review group ' + group);
    byKey.set('legacy-' + group, rows as Repair[]);
  }
  const seen = new Set<number>();
  return [...byKey.values()].flatMap(([keep, ...rest]) => {
    for (const p of [keep!, ...rest]) {
      if (seen.has(p.number)) throw Error('Overlapping groups');
      seen.add(p.number);
    }
    return rest.map(p => ({ p, keep: keep!, reason: 'Duplicate main repair, continued in #' + keep!.number + '.' }));
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const [action, ...args] = argv;
  const io = repairIo(process.cwd());
  if (action === 'publish') {
    console.log(publishRepair(args[0]!, readFileSync(args[1]!, 'utf8'), io));
  } else {
    const plan = cleanup(io.open(), argv.filter(a => !a.startsWith('--')));
    const token = '--apply=' + digest(JSON.stringify(plan));
    console.log('Close plan', plan.map(({ p, reason }) => '#' + p.number + ' ' + reason), token);
    if (argv.includes(token)) {
      for (const { p, keep, reason } of plan) {
        io.check(keep);
        io.close(p, reason);
        console.log('Closed #' + p.number);
      }
    } else if (argv.some(a => a.startsWith('--apply'))) throw Error('Plan changed, review before applying');
  }
}
