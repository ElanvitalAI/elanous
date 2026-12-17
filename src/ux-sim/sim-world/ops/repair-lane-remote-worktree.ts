// Fake SSH endpoints, each backed by a real Git clone. Only the origin is shared.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { inParallel, loadRepairPolicy, repairPlacement, repairPr } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LANE-REMOTE-WORKTREE',
  title: 'Remote repair slots retry lost hosts and preserve head-bound receipts',
  async run(ctx) {
    const root = ctx.universeRoot;
    const git = (cwd: string, ...args: string[]) => {
      const r = gitAt(cwd)(args);
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const origin = join(root, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'main');
    function commit(file: string) {
      writeFileSync(join(origin, file), file);
      git(origin, 'add', file);
      git(origin, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', file);
      return git(origin, 'rev-parse', 'HEAD');
    }
    commit('base');
    const targets = Array.from({ length: 12 }, (_, i) => {
      const branch = 'topic-' + (i + 1);
      git(origin, 'checkout', '-qb', branch, 'main');
      return { pr: i + 1, branch, head: commit(branch) };
    });
    git(origin, 'checkout', '-q', 'main');
    const main = commit('upstream');
    const hosts = ['spot1', 'spot2', 'spot3', 'spot4', 'spot5', 'spot6'];
    for (const host of ['hq', ...hosts]) git(root, 'clone', '-q', origin, host);
    const count = (host: string) => git(join(root, host), 'worktree', 'list', '--porcelain').split(/^worktree /m).length - 1;
    const hq = [count('hq')];
    const policy = loadRepairPolicy()!;
    const busy = new Set<string>();
    const attempts: string[] = [];
    let peak = 0, overlap = 0, checkouts = 0, pushes = 0;
    const pool = repairPlacement(hosts, { capacity: () => 1, dir: 'repo', seat: 'OP', run: async argv => {
      const host = argv[5]!;
      const args = argv[6]!.replaceAll("'\\''", "'").split("' '");
      const pr = Number(args[3]);
      const head = args[5]!, branch = args[7]!;
      if (argv[0] !== 'ssh' || !hosts.includes(host) || !argv[6]!.includes('--here')) throw new Error('wrong dispatch');
      if (busy.has(host)) overlap++;
      busy.add(host);
      peak = Math.max(peak, busy.size);
      if (pr === 1) attempts.push(host);
      try {
        await Promise.resolve(); // let every available SSH slot start
        if (host === 'spot1') return { status: 255, stdout: '' };
        const repo = join(root, host);
        const result = repairPr({ repo, pr, branch, head, lockDir: join(repo, 'locks'),
          gitFor: cwd => (cmd, opts) => {
            const r = gitAt(cwd)(cmd, opts);
            if (cmd[0] === 'worktree' && cmd[1] === 'add' && count(host) === 2) {
              checkouts++;
              hq.push(count('hq'));
            }
            if (cmd[0] === 'push' && r.status === 0) pushes++;
            return r;
          },
        }, { ...policy, generators: [], fix: [] }, { exec: () => ({ ok: false, out: '' }), focused: () => ({ ok: false, why: 'unexpected' }) });
        return { status: 0, stdout: JSON.stringify(result) };
      } finally { busy.delete(host); }
    } });
    const rows = await inParallel(targets, pool.parallel, t => pool.repair(t));
    hq.push(count('hq'));
    const kept = rows.filter((r, i) => {
      const t = targets[i]!;
      return r.pr === t.pr && r.head === t.head && r.result === 'repaired' && r.receipt?.kept &&
        git(origin, 'rev-parse', t.branch) === r.newHead && git(origin, 'rev-parse', t.branch + '^1') === t.head &&
        git(origin, 'rev-parse', t.branch + '^2') === main;
    }).length;
    const actual = { peak, overlap, attempts, checkouts, pushes, kept, hqMin: Math.min(...hq), hqMax: Math.max(...hq) };
    ctx.recorder.event('repair.remote', actual);
    ctx.recorder.event('simkit.metric', { tasks: 12, completed: kept });
    return policy.mergeOn === 'remote' && pool.parallel === 6 && peak === 6 && overlap === 0 &&
      attempts.length === 2 && attempts[0] === 'spot1' && attempts[1] !== 'spot1' && checkouts === 12 &&
      pushes === 12 && kept === 12 && actual.hqMin === 1 && actual.hqMax === 1
      ? { ok: true } : { ok: false, reason: 'remote repair invariant failed', diff: JSON.stringify({ ...actual, first: rows[0] }) };
  },
}];
